import {senderPhone} from './offline-requirements.js';

// The chat list of one inbox, for admins: one shared copy per WhatsApp number,
// kept in memory and kept current, so WAHA is read about once per number instead
// of once per admin, tab, sign-in, scroll and incoming message.
//
// What a request gets:
// - `chats`:  the chat rows, newest first (slim copies: only the fields the
//             browser reads, see slimChat).
// - `recent`: for each chat whose latest row is a system notice, its newest 10
//             rows (media not downloaded), so the browser can tell a real
//             conversation from a notice-only one. A chat missing here could
//             not be read and is kept by the browser.
// - `phones`: only when asked: linked ID digits -> phone digits.
// - `next`:   paged answers only: where the next page starts, or null.
//
// How the copy stays current (5 December 2026):
// - Built once from WAHA, in the background, on the first request. The build is
//   the only reader (7 December 2026): it reads the list newest first, a batch
//   at a time, with each batch's notice rows and linked-ID phones, and a page
//   asked for meanwhile is answered from what it has read so far, waiting only
//   for the batches it needs. So a cold number is read once, however many
//   admins and tabs open it at the same moment.
// - Linked-ID phones are looked up by the build and the checks, never by a
//   request: answers carry what is already known.
// - Incoming messages, read receipts and the app's own sends (observe, sent)
//   update it in place: the chat moves to the top with its new last message.
//   A message for a chat it does not know yet (a new customer) asks for a check.
// - A check (refresh) reads WAHA's newest chats, page by page, until a page has
//   nothing new, and merges them in: usually one or two reads. It runs after the
//   live WAHA connection (re)opens, at most every `checkMs` while people use the
//   list (messages sent from the phone or by broadcasts are not seen live), and
//   before answering if nobody was listening for a while (`blind`).
// - Rebuilt in full every `fullMs`, quietly behind the current copy, which also
//   drops chats deleted on the phone.
// - Never shared across phones: a session name paired to another phone, or a
//   removed number (reset), starts from nothing (number isolation).
const listed=/^\d+@(?:c\.us|lid|s\.whatsapp\.net)$|^\d+(?:-\d+)?@g\.us$/;
const group=/^\d+(?:-\d+)?@g\.us$/;
// Same list as the browser's waha-history.js: rows WhatsApp keeps in a chat
// that were never sent or received.
const systemRows=new Set(['e2e_notification','notification_template','notification','gp2','protocol',
  'broadcast_notification','pinned_message','keep_in_chat','reaction','debug','newsletter_notification']);
export const isSystemRow=msg=>systemRows.has(msg?._data?.type || msg?.type || '');
const idOf=chat=>typeof chat?.id==='string'?chat.id:chat?.id?._serialized || '';
const messageKey=msg=>typeof msg?.id==='string'?msg.id:msg?.id?._serialized || '';
// As many linked IDs as chats, so a full number never pushes its own out.
const MAX_CHATS=10000,LID_CACHE=MAX_CHATS,LID_MISS_MS=600000;
// Paged answers while the copy is being built: at most this many rows looked at
// for one page, so a stretch of notice-only chats cannot make one request wait
// for the whole number. The browser asks for the next page if needed.
const PAGE_SCAN=200;
// Paged answers from memory: rows looked at for one page. Rows the browser
// would not show are not sent, so this only bounds the work.
const MEMORY_SCAN=2000;
// Chats pinned on the phone sent with the first page (WhatsApp itself allows 3).
const PHONE_PINS=10;
// Whether the browser lists this chat (same rule as waha-history.js): a direct
// chat or group whose latest row is a real message, or whose newest rows hold
// one, or that could not be read (kept, as before).
const shown=(chat,rows)=>listed.test(idOf(chat)) &&
  (!isSystemRow(chat.lastMessage) || !Array.isArray(rows) || rows.some(row=>!isSystemRow(row)));
// When the chat was pinned in WhatsApp itself (seconds), or 0: not pinned there.
export const phonePin=chat=>{const inner=chat?._chat;return Number(inner?.pin)>0?Number(inner.pin):inner?.pinned===true?1:0;};
// Whether WhatsApp keeps the chat under Archived.
export const isArchived=chat=>chat?._chat?.archived===true;
// When a chat was last active, in seconds.
const activity=chat=>Math.max(Number(chat?._chat?.t)||0,Number(chat?.lastMessage?.timestamp)||0);

// Only what the browser reads of a message (waha-history.js historicalMessage,
// media.js, receipts.js, group-mentions.js, group-members.js). WhatsApp's raw
// `_data` can hold a base64 thumbnail and the whole message record, several KB
// per chat, which neither the browser nor this copy needs.
const DATA_FIELDS=['type','t','mediaKeyTimestamp','mimetype','filename','reactions','quotedStanzaID',
  'mentionedJidList','mentionedIds','author','notifyName','pushName'];
const pick=(value,fields)=>{
  if(!value || typeof value!=='object')return undefined;
  const out={};
  for(const field of fields)if(value[field]!==undefined)out[field]=value[field];
  return out;
};
// The message a reply quotes: its ID, author and text only. WhatsApp's raw record of it
// can hold a base64 thumbnail in place of text, which is dropped.
export function slimReplyTo(replyTo){
  if(!replyTo || typeof replyTo!=='object')return undefined;
  const id=typeof replyTo.id==='string'?replyTo.id:replyTo.id?._serialized;
  if(typeof id!=='string')return undefined;
  const out={id};
  if(typeof replyTo.participant==='string')out.participant=replyTo.participant;
  const body=typeof replyTo.body==='string'?replyTo.body:'';
  if(body && !(body.length>200 && /^[A-Za-z0-9+/=]+$/.test(body)))out.body=body.slice(0,500);
  return out;
}
export function slimMessage(msg){
  if(!msg || typeof msg!=='object')return msg;
  if(msg.replyTo)msg={...msg,replyTo:slimReplyTo(msg.replyTo)};
  if(!msg._data || typeof msg._data!=='object')return msg;
  const {_data,...rest}=msg;
  const data=pick(_data,DATA_FIELDS);
  const key=pick(_data.key,['id','fromMe','remoteJid','participant','participantAlt']);
  if(key)data.key=key;
  const info=pick(_data.Info,['Sender','SenderAlt','PushName']);
  if(info)data.Info=info;
  // Mentions in a raw message record: only their contextInfo.mentionedJid.
  for(const name of ['message','Message']){
    const content=_data[name];
    if(!content || typeof content!=='object')continue;
    const kept={};
    for(const [part,value] of Object.entries(content)){
      const ids=value?.contextInfo?.mentionedJid;
      if(Array.isArray(ids))kept[part]={contextInfo:{mentionedJid:ids}};
    }
    if(Object.keys(kept).length)data[name]=kept;
  }
  return {...rest,_data:data};
}
// The chat row the browser reads: its ID, names, time and last message.
export function slimChat(chat){
  const row={id:chat.id};
  if(chat.name!==undefined)row.name=chat.name;
  if(chat.lastMessage!==undefined)row.lastMessage=slimMessage(chat.lastMessage);
  // pin / pinned: whether the chat is pinned in WhatsApp itself (on the phone), as the
  // engine reports it (WEBJS: pin, the time it was pinned; others: pinned). Read only:
  // WAHA has no way to pin a chat. The browser lists these chats first (10 December 2026).
  // archived: the chat is in WhatsApp's Archived chats (WEBJS; the Chat tab's Archive filter).
  const inner=pick(chat._chat,['t','name','pin','pinned','archived']);
  if(inner)row._chat=inner;
  return row;
}

export function chatList({base,session,headers,ttlMs=15000,checkMs=60000,fullMs=3*60*60*1000,settleMs=2000,
  pageSize=50,firstSize=Math.min(20,pageSize),workers=6,now=Date.now,request=(...args)=>fetch(...args),
  lidPhone=id=>senderPhone(id,base,session,headers),scanLimit=PAGE_SCAN,checkScan=500,
  later=(fn,ms)=>{const timer=setTimeout(fn,ms);timer.unref?.();return ()=>clearTimeout(timer);}}){
  const root=base+'/api/'+encodeURIComponent(session);
  async function json(path,timeoutMs){
    const response=await request(root+path,{headers:headers(),redirect:'error',signal:AbortSignal.timeout(timeoutMs)});
    if(!response.ok){await response.body?.cancel();throw Error('WAHA answered HTTP '+response.status);}
    return response.json();
  }
  async function overview(limit,offset){
    const rows=await json('/chats/overview?limit='+limit+'&offset='+offset,20000);
    if(!Array.isArray(rows))throw Error('WAHA returned an invalid chat list');
    return rows;
  }
  // A few at a time: WAHA answers from one browser page.
  async function each(items,work){
    const queue=[...items];
    await Promise.all(Array.from({length:Math.min(workers,queue.length)},async()=>{
      while(queue.length)await work(queue.shift());
    }));
  }
  // The newest rows of a chat whose latest row is a system notice, remembered
  // while that latest row stays the same: no message has arrived since, so the
  // answer still holds (on TEST_BULK, 238 of 255 chats).
  const noticeRows=new Map();
  async function recentFor(chat){
    const id=idOf(chat),last=messageKey(chat.lastMessage);
    const known=noticeRows.get(id);
    if(known && last && known.last===last)return known.rows;
    try{
      const read=await json('/chats/'+encodeURIComponent(id)+'/messages?limit=10&offset=0&downloadMedia=false',8000);
      if(!Array.isArray(read))return null;
      const rows=read.map(slimMessage);
      if(last){
        noticeRows.delete(id);
        if(noticeRows.size>=MAX_CHATS)noticeRows.delete(noticeRows.keys().next().value);
        noticeRows.set(id,{last,rows});
      }
      return rows;
    }catch{return null;}   // unreadable: the browser keeps the chat
  }
  async function recentOf(chats){
    const recent={};
    await each(chats.filter(chat=>listed.test(idOf(chat)) && isSystemRow(chat.lastMessage)),async chat=>{
      const rows=await recentFor(chat);
      if(rows)recent[idOf(chat)]=rows;
    });
    return recent;
  }
  // What is known of a notice-last chat's newest rows, if still current.
  function noticeFor(chat){
    const known=noticeRows.get(idOf(chat));
    return known && known.last===messageKey(chat.lastMessage)?known.rows:null;
  }

  // ---- The shared copy ----
  // list: {account, rows (newest first), index (id -> row), builtAt, checkedAt}
  // building: {account, rows (read so far), waiters, done, dropped, failed, promise}
  let list=null,building=null,topping=null,again=false,cancelSettle=null,checkStarted=0;
  // gen: bumped by reset(), so work started before it is dropped.
  // version: bumped by every message, so a build knows it missed one.
  let gen=0,version=0,owner;

  // A linked ID's phone never changes. The build and the checks look them up
  // (resolveLids); requests only read what is known (phonesOf), so opening a
  // list never asks WAHA. One WAHA cannot resolve is not asked again for 10
  // minutes; a lookup under way is shared.
  const lidPhones=new Map(),lidMisses=new Map(),lidAsking=new Map();
  const lidsOf=chats=>new Set(chats.map(chat=>/^(\d+)@lid$/.exec(idOf(chat))?.[1]).filter(Boolean));
  function askLid(lid){
    let asking=lidAsking.get(lid);
    if(asking)return asking;
    const startedGen=gen;
    asking=(async()=>{
      let phone;
      try{phone=await lidPhone(lid+'@lid');}catch{phone=null;}
      // Reset meanwhile (another phone on this session): the answer is not kept.
      if(startedGen!==gen)return;
      if(lidAsking.get(lid)===asking)lidAsking.delete(lid);
      if(!phone){
        lidMisses.delete(lid);
        if(lidMisses.size>=LID_CACHE)lidMisses.delete(lidMisses.keys().next().value);
        lidMisses.set(lid,now());
        return;
      }
      lidMisses.delete(lid);
      if(lidPhones.size>=LID_CACHE)lidPhones.delete(lidPhones.keys().next().value);
      lidPhones.set(lid,String(phone));
    })();
    lidAsking.set(lid,asking);
    return asking;
  }
  async function resolveLids(chats){
    await each([...lidsOf(chats)].filter(lid=>{
      if(lidPhones.has(lid))return false;
      const missed=lidMisses.get(lid);
      return missed===undefined || now()-missed>=LID_MISS_MS;
    }),askLid);
  }
  function phonesOf(chats){
    const found={};
    for(const lid of lidsOf(chats)){
      const phone=lidPhones.get(lid);
      if(phone)found[lid]=phone;
    }
    return found;
  }
  // watching: the live WAHA connection is open, so messages are seen as they come.
  // blind: it was closed since the last check, so messages may have been missed.
  // epoch: bumped each time it closes, so a check that spanned a gap does not clear `blind`.
  // closedAt: when it last closed; only a check started after that covers the gap.
  let watching=false,blind=true,epoch=0,closedAt=0;
  // A different phone on this session name: nothing kept for the old one is used.
  function own(account){
    if(owner!==undefined && owner!==account)reset();
    owner=account;
  }
  const indexOf=rows=>new Map(rows.map(row=>[idOf(row),row]));
  // Requests waiting for the build to read further (whileBuilding).
  function wake(build){for(const resolve of build.waiters.splice(0))resolve();}
  // Reads the whole list, newest first, a batch at a time: a small first batch,
  // so the first page of a cold number is answered quickly, then `pageSize`.
  // Each batch is complete before it is shown to waiting requests: its notice
  // rows read and its linked IDs looked up. Returns the build; its `promise`
  // settles with the finished copy (null if it was dropped).
  function startBuild(account){
    if(building && building.account===account)return building;
    const startedGen=gen,startedVersion=version,startedEpoch=epoch,wasWatching=watching,at=now();
    // index: the rows read so far by ID. WAHA answers newest first, so while the list is
    // being built it already knows the most recent chats (lastActiveChat, rowsOf).
    const current={account,rows:[],index:new Map(),waiters:[],done:false,dropped:false,failed:null};
    current.promise=(async()=>{
      // WAHA's order shifts while it is read (a chat with a new message moves
      // up), so a chat can come twice: it is kept once.
      const seen=new Set();
      for(let offset=0,size=firstSize;offset<MAX_CHATS;size=pageSize){
        const read=await overview(size,offset);
        await recentOf(read);
        await resolveLids(read);
        // Reset meanwhile (another phone, the number removed): answered to no one.
        if(startedGen!==gen || building!==current){current.dropped=true;return null;}
        for(const chat of read){
          const id=idOf(chat);
          if(id && seen.has(id))continue;
          seen.add(id);
          const row=slimChat(chat);
          current.rows.push(row);
          if(id)current.index.set(id,row);
        }
        offset+=read.length;
        if(read.length<size)break;
        wake(current);
      }
      list={account,rows:current.rows,index:indexOf(current.rows),builtAt:at,checkedAt:at};
      current.done=true;
      if(wasWatching && watching && epoch===startedEpoch)blind=false;
      // Messages that came while WAHA was being read: catch up on them.
      if(version!==startedVersion)refresh().catch(()=>{});
      return list;
    })().catch(error=>{current.failed=error;throw error;})
      .finally(()=>{if(building===current)building=null;wake(current);});
    current.promise.catch(()=>{});
    building=current;
    return current;
  }
  // Reads WAHA's newest chats until a page holds nothing new, and merges them in.
  async function check(){
    const current=list;
    if(!current)return;
    const startedGen=gen,startedEpoch=epoch,wasWatching=watching,at=now();
    checkStarted=at;
    const fresh=[];
    let offset=0,end=false,changed=true;
    while(changed && offset<checkScan){
      const rows=await overview(pageSize,offset);
      changed=false;
      for(const chat of rows){
        const known=current.index.get(idOf(chat));
        if(!known || messageKey(known.lastMessage)!==messageKey(chat.lastMessage) || (known.name??null)!==(chat.name??null) || phonePin(known)!==phonePin(chat) || isArchived(known)!==isArchived(chat))changed=true;
        fresh.push(chat);
      }
      offset+=rows.length;
      if(rows.length<pageSize){end=true;break;}
    }
    await recentOf(fresh);
    // New chats known only by a linked ID, and ones WAHA could not resolve earlier.
    await resolveLids(fresh);
    if(startedGen!==gen || list!==current)return;
    // An empty answer for a number that had chats (WAHA restarting the session)
    // is not believed: the copy stays until a full rebuild says otherwise.
    if(!fresh.length && current.rows.length)return;
    const ids=new Set(),moved=[],top=[];
    for(const chat of fresh){
      const id=idOf(chat);
      if(ids.has(id))continue;
      ids.add(id);
      const row=slimChat(chat),known=current.index.get(id);
      // A live message placed while this was read is newer than what WAHA said.
      if(known && activity(known)>activity(row))moved.push({...row,lastMessage:known.lastMessage,_chat:{...known._chat,pin:row._chat?.pin,pinned:row._chat?.pinned,archived:row._chat?.archived}});
      else top.push(row);
    }
    // WAHA's whole list fitted in what was read: that is the list (deleted chats go).
    const rows=end?[...moved,...top]:[...moved,...top,...current.rows.filter(row=>!ids.has(idOf(row)))];
    current.rows=rows;
    current.index=indexOf(rows);
    current.checkedAt=at;
    if(wasWatching && watching && epoch===startedEpoch)blind=false;
    // More changed than a check reads (a long time unwatched): rebuild behind it.
    if(!end && changed)startBuild(current.account);
  }
  // One check at a time; asked again while one runs, it runs once more after.
  function refresh(){
    if(topping){again=true;return topping;}
    const run=(async()=>{do{again=false;await check();}while(again);})();
    topping=run;
    run.finally(()=>{if(topping===run)topping=null;}).catch(()=>{});
    return run;
  }
  // A check soon, shared by everything that asks for one meanwhile.
  function settle(){
    if(cancelSettle || !list)return;
    cancelSettle=later(()=>{cancelSettle=null;refresh().catch(()=>{});},settleMs);
  }
  // Puts a message at the top of its chat, if the chat is known.
  function place(chatId,msg){
    const current=list;
    if(!current || typeof chatId!=='string' || !listed.test(chatId))return;
    const known=current.index.get(chatId);
    // A new chat, or a notice (whose chat may be notice-only): WAHA says how to list it.
    if(!known || !messageKey(msg) || isSystemRow(msg)){settle();return;}
    const seconds=Number(msg.timestamp)||Math.floor(now()/1000);
    // A customer wrote into an archived chat: WhatsApp takes it out of Archived (unless the
    // phone keeps chats archived), so the list is checked again in a moment.
    if(isArchived(known) && !msg.fromMe)settle();
    const row={...known,lastMessage:slimMessage(msg),_chat:{...known._chat,t:Math.max(seconds,Number(known._chat?.t)||0)}};
    current.rows=[row,...current.rows.filter(item=>item!==known)];
    current.index.set(chatId,row);
  }
  // A chat was archived or taken out of the archive: its row says so at once (the next check
  // of the list reads it from WhatsApp anyway).
  function setArchived(chatId,flag){
    const current=list,known=current?.index.get(chatId);
    if(!known || isArchived(known)===!!flag)return;
    const row={...known,_chat:{...known._chat,archived:!!flag}};
    const at=current.rows.indexOf(known);
    if(at>=0)current.rows[at]=row;
    current.index.set(chatId,row);
    version++;
  }
  // A WAHA event of this number (server.js upstream hub).
  function observe(event){
    const msg=event?.payload;
    if(!msg || typeof msg!=='object')return;
    const chatId=msg.fromMe?msg.to:msg.from;
    // WhatsApp moved a chat into or out of Archived (payload {id, archived}).
    if(event.event==='chat.archive'){if(typeof msg.id==='string' && typeof msg.archived==='boolean')setArchived(msg.id,msg.archived);return;}
    if(event.event==='message'){version++;place(chatId,msg);return;}
    if(event.event!=='message.ack' || !list)return;
    // A receipt for a chat's last message: its ticks in the preview.
    const known=list.index.get(chatId);
    if(!known || !messageKey(msg) || messageKey(known.lastMessage)!==messageKey(msg))return;
    const lastMessage={...known.lastMessage};
    if(msg.ack!==undefined)lastMessage.ack=msg.ack;
    if(msg.ackName!==undefined)lastMessage.ackName=msg.ackName;
    const row={...known,lastMessage},rows=list.rows.slice(),at=rows.indexOf(known);
    if(at>=0)rows[at]=row;
    list.rows=rows;
    list.index.set(chatId,row);
  }
  // A message this app sent (the send routes): the chat moves up for everyone.
  function sent(chatId,msg){
    if(!msg || typeof msg!=='object')return;
    version++;
    place(chatId,{...msg,fromMe:true});
  }
  // The live WAHA connection opened or closed (upstream-hub.js).
  function watch(open){
    if(open===watching)return;
    watching=open;
    if(!open){epoch++;blind=true;closedAt=now();return;}
    if(list)refresh().catch(()=>{});   // catch up on what came while it was closed
  }
  // WAHA reported a session status change: check before trusting the copy again.
  function recheck(){blind=true;settle();}
  // The copy for `account`, brought up to date as needed; null while it is first built.
  async function ready(account,{wait=true}={}){
    own(account);
    if(list && list.account!==account)reset();
    if(!list){startBuild(account);return null;}
    if(now()-list.builtAt>=fullMs)startBuild(account);
    const age=now()-list.checkedAt;
    if(watching && !blind){
      if(age>=checkMs)refresh().catch(()=>{});
      return list;
    }
    // Messages may have been missed: check first, unless a check made since the
    // connection closed is still recent (several requests while nobody listens).
    if(age<ttlMs && list.checkedAt>=closedAt)return list;
    if(!wait){refresh().catch(()=>{});return list;}
    // A check already on its way that started after the gap covers it: share it.
    try{await (topping && checkStarted>=closedAt?topping:refresh());}catch{ /* WAHA unreachable: answer what is known */ }
    return list?.account===account?list:null;
  }
  // One page out of `rows`: up to `limit` chats the browser will show, looking at
  // no more than `scan` rows. `complete`: the rows are the whole list. If they
  // are not and they run out first, null: the build has to read further.
  function pageOf(rows,offset,limit,scan,complete){
    const chats=[],recent={};
    let position=offset;
    while(position<rows.length && chats.length<limit && position-offset<scan){
      const chat=rows[position++];
      // A chat WhatsApp keeps under Archived is not in the chat list's pages (18 December
      // 2026): it is listed only under the Archive filter (/api/archived-chats, rowsOf).
      if(isArchived(chat))continue;
      const notice=isSystemRow(chat.lastMessage)?noticeFor(chat):null;
      if(!shown(chat,notice))continue;
      chats.push(chat);
      if(notice)recent[idOf(chat)]=notice;
    }
    if(!complete && position>=rows.length && chats.length<limit && position-offset<scan)return null;
    return {chats,recent,next:!complete || position<rows.length?position:null};
  }
  // A page while the copy is first built: from what the build has read so far,
  // waiting for it to read further when that is not enough.
  async function whileBuilding(account,offset,limit){
    const build=startBuild(account);
    for(;;){
      if(build.failed)throw build.failed;
      if(build.dropped)throw Error('The WhatsApp number changed while its chats were read');
      const data=pageOf(build.rows,offset,limit,build.done?MEMORY_SCAN:scanLimit,build.done);
      if(data)return data;
      await new Promise(resolve=>build.waiters.push(resolve));
    }
  }
  // One page of the list, newest first, from position `offset` (the `next` of
  // the previous page).
  async function page({offset=0,limit=20,phones=false,account}={}){
    const current=await ready(account);
    const data=current?pageOf(current.rows,offset,limit,MEMORY_SCAN,true):await whileBuilding(account,offset,limit);
    const answer={chats:data.chats,recent:data.recent,next:data.next};
    // The first page also carries the chats pinned in WhatsApp itself (WhatsApp allows
    // three; at most PHONE_PINS), however far down the list they are, so the browser
    // can list them first before it pages that far. One pass over the copy in memory.
    if(offset===0){
      const on=new Set(data.chats.map(idOf)),pinned=[];
      for(const chat of current?current.rows:[]){
        if(pinned.length>=PHONE_PINS)break;
        if(!phonePin(chat) || on.has(idOf(chat)) || isArchived(chat))continue;
        const notice=isSystemRow(chat.lastMessage)?noticeFor(chat):null;
        if(!shown(chat,notice))continue;
        pinned.push(chat);
        if(notice)answer.recent[idOf(chat)]=notice;
      }
      if(pinned.length)answer.pinnedChats=pinned;
    }
    if(phones)answer.phones=phonesOf(answer.pinnedChats?[...data.chats,...answer.pinnedChats]:data.chats);
    return answer;
  }
  // The whole list (the Assign Contacts and Unassigned contacts lists). `stale`:
  // who the contacts are matters, not the last minute: never waits for a check.
  async function get({stale=false,phones=false,account}={}){
    let current=await ready(account,{wait:!stale});
    if(!current)current=await startBuild(account).promise;
    if(!current)throw Error('The WhatsApp number changed while its chats were read');
    const chats=current.rows,recent={};
    for(const chat of chats)if(isSystemRow(chat.lastMessage)){
      const rows=noticeFor(chat);
      if(rows)recent[idOf(chat)]=rows;
    }
    const answer={chats,recent};
    if(phones)answer.phones=phonesOf(chats);
    return answer;
  }
  // The number's groups, newest first, as the chat list would show them (not the
  // notice-only ones): [{id, name}]. The Forward dialog offers them whatever part of
  // the list the browser has paged in or filtered to (10 December 2026).
  async function groups({account}={}){
    const {chats,recent}=await get({stale:true,account});
    const out=[];
    for(const chat of chats){
      const id=idOf(chat);
      if(!group.test(id) || !shown(chat,recent[id]))continue;
      const name=typeof chat.name==='string' && chat.name.trim()?chat.name.trim().slice(0,200):typeof chat._chat?.name==='string'?chat._chat.name.trim().slice(0,200):'';
      out.push({id,name});
    }
    return out;
  }
  // The session itself changed (re-paired, removed): forget everything.
  function reset(){
    gen++;version++;
    // Requests waiting on a build for the old phone are let go now, not when
    // its current WAHA read returns.
    if(building){building.dropped=true;wake(building);}
    list=null;building=null;topping=null;again=false;blind=true;
    cancelSettle?.();cancelSettle=null;
    lidPhones.clear();lidMisses.clear();lidAsking.clear();noticeRows.clear();
  }
  // What is already known about one customer, read from memory (never a WAHA
  // request): the phone behind a linked ID, and every chat ID this phone's
  // messages may be under (its own, and the linked IDs known to be this phone).
  const phoneOfLid=lid=>lidPhones.get(String(lid)) || null;
  function idsFor(phone){
    const ids=[phone+'@c.us'];
    for(const [lid,known] of lidPhones)if(known===phone)ids.push(lid+'@lid');
    return ids;
  }
  // When a chat was last active (seconds), from the list in memory; null when the
  // list is not built or does not hold the chat. Never a WAHA request.
  const timeOf=row=>row?(Number(row._chat?.t) || Number(row.lastMessage?.timestamp) || null):null;
  // Before the first list is complete: from the rows its build has read so far (the newest chats).
  const rowOf=chatId=>list?list.index.get(chatId):building?.index.get(chatId);
  const lastActiveChat=chatId=>timeOf(rowOf(chatId));
  // A customer: the newest of their phone chat and the linked-ID chats known to be them.
  function lastActive(phone){
    let newest=null;
    for(const id of idsFor(String(phone))){const at=lastActiveChat(id);if(at && (!newest || at>newest))newest=at;}
    return newest;
  }
  // Whether the list of this phone is in memory (lastActive can answer); never starts a read.
  const has=account=>!!list && list.account===account;
  // The rows of these chats, as a page answers them ({chats, recent, phones}), from the list
  // in memory (never a WAHA request): the Chat tab's campaign filter (server.js
  // /api/label-chats). A chat the list does not hold or does not show is left out.
  function rowsOf(ids,account){
    const chats=[],recent={};
    const reading=!list && building?.account===account;
    if(has(account) || reading)for(const id of ids){
      const chat=rowOf(id);
      if(!chat)continue;
      const notice=isSystemRow(chat.lastMessage)?noticeFor(chat):null;
      if(!shown(chat,notice))continue;
      chats.push(chat);
      if(notice)recent[idOf(chat)]=notice;
    }
    return {chats,recent,phones:phonesOf(chats)};
  }
  // The customers' chats WhatsApp keeps under Archived, from the list in memory (never a WAHA
  // request): [{id, at}], direct chats the browser would list, newest activity first.
  function archived(account){
    if(!has(account))return [];
    const out=[];
    for(const chat of list.rows){
      if(!isArchived(chat))continue;
      const id=idOf(chat);
      if(!/^\d+@(?:c\.us|lid)$/.test(id))continue;
      if(!shown(chat,isSystemRow(chat.lastMessage)?noticeFor(chat):null))continue;
      out.push({id,at:timeOf(chat)||0});
    }
    return out.sort((a,b)=>b.at-a.at);
  }
  // What the list in memory says of one chat: true, false, or undefined when it does not hold it.
  const archivedNow=chatId=>{const row=list?.index.get(chatId);return row?isArchived(row):undefined;};
  return {get,groups,page,observe,sent,watch,recheck,reset,phoneOfLid,idsFor,lastActive,lastActiveChat,has,rowsOf,archived,setArchived,archivedNow,version:()=>version};
}
