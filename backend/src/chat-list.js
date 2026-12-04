import {senderPhone} from './offline-requirements.js';

// The whole chat list of one inbox in a single answer, for admins.
//
// The browser used to build this itself: the chat overview 50 rows at a time,
// then one request per chat whose latest row is a system notice (to tell a real
// conversation from a notice-only one), then one per linked ID. On a number with
// ~230 chats that was over 100 requests, each paying the trip from the browser
// to the server, and the list took about 11 s to settle. Here the same calls are
// made next to WAHA and the result is shared:
//
// - `chats`:  WAHA's overview rows, unchanged.
// - `recent`: for each chat whose latest row is a system notice, its newest 10
//             rows (media not downloaded). A chat missing here could not be
//             read and is kept by the browser, as before.
// - `phones`: only when asked: linked ID digits -> phone digits, for the direct
//             chats that are known by linked ID.
//
// A build is reused for `ttlMs`. After a message arrived (invalidate()), a build
// younger than `ttlMs` is still answered while a fresh one is made behind it;
// concurrent requests share one build. Callers that only need who the
// contacts are (the Assign Contacts list) pass {stale:true} and accept a build
// up to `staleMs` old.
const listed=/^\d+@(?:c\.us|lid|s\.whatsapp\.net)$|^\d+(?:-\d+)?@g\.us$/;
// Same list as the browser's waha-history.js: rows WhatsApp keeps in a chat
// that were never sent or received.
const systemRows=new Set(['e2e_notification','notification_template','notification','gp2','protocol',
  'broadcast_notification','pinned_message','keep_in_chat','reaction','debug','newsletter_notification']);
export const isSystemRow=msg=>systemRows.has(msg?._data?.type || msg?.type || '');
const idOf=chat=>typeof chat?.id==='string'?chat.id:chat?.id?._serialized || '';
const LID_CACHE=5000,NOTICE_CACHE=5000,PAGE_CACHE=100,MAX_CHATS=10000;
// Paged answers (the chat tab): at most this many overview rows are read for one
// page, so a stretch of notice-only chats cannot make one request read the whole
// number. The browser asks for the next page if it still needs more.
const PAGE_SCAN=200;
// Whether the browser lists this chat (same rule as waha-history.js): a direct
// chat or group whose latest row is a real message, or whose newest rows hold
// one, or that could not be read (kept, as before).
const shown=(chat,rows)=>listed.test(idOf(chat)) &&
  (!isSystemRow(chat.lastMessage) || !Array.isArray(rows) || rows.some(row=>!isSystemRow(row)));

export function chatList({base,session,headers,ttlMs=15000,staleMs=600000,pageSize=50,workers=6,now=Date.now,
  request=(...args)=>fetch(...args),lidPhone=id=>senderPhone(id,base,session,headers),scanLimit=PAGE_SCAN}){
  const root=base+'/api/'+encodeURIComponent(session);
  async function json(path,timeoutMs){
    const response=await request(root+path,{headers:headers(),redirect:'error',signal:AbortSignal.timeout(timeoutMs)});
    if(!response.ok){await response.body?.cancel();throw Error('WAHA answered HTTP '+response.status);}
    return response.json();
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
  // answer still holds. Every page and rebuild used to read each such chat again
  // (on TEST_BULK, 238 of 255 chats), which kept WAHA busy for every number.
  const noticeRows=new Map();
  const messageKey=msg=>typeof msg?.id==='string'?msg.id:msg?.id?._serialized || '';
  async function recentFor(chat){
    const id=idOf(chat),last=messageKey(chat.lastMessage);
    const known=noticeRows.get(id);
    if(known && last && known.last===last)return known.rows;
    try{
      const rows=await json('/chats/'+encodeURIComponent(id)+'/messages?limit=10&offset=0&downloadMedia=false',8000);
      if(!Array.isArray(rows))return null;
      if(last){
        noticeRows.delete(id);
        if(noticeRows.size>=NOTICE_CACHE)noticeRows.delete(noticeRows.keys().next().value);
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
  async function build(){
    const chats=[];
    for(let offset=0;offset<MAX_CHATS;offset+=pageSize){
      const page=await json('/chats/overview?limit='+pageSize+'&offset='+offset,20000);
      if(!Array.isArray(page))throw Error('WAHA returned an invalid chat list');
      chats.push(...page);
      if(page.length<pageSize)break;
    }
    return {chats,recent:await recentOf(chats)};
  }
  // One page of the list, newest first, starting at WAHA's position `offset`.
  // Overview rows are read `limit` at a time until `limit` chats the browser
  // will show are found, so notice-only chats do not leave a page short. `next`
  // is the position to continue from, or null at the end of the list.
  async function readPage(offset,limit){
    const chats=[],recent={};
    let position=offset,found=0;
    while(found<limit && position-offset<scanLimit && position<MAX_CHATS){
      const rows=await json('/chats/overview?limit='+limit+'&offset='+position,20000);
      if(!Array.isArray(rows))throw Error('WAHA returned an invalid chat list');
      const looked=await recentOf(rows);
      let used=0;
      for(const chat of rows){
        if(found>=limit)break;
        used++;
        chats.push(chat);
        const id=idOf(chat);
        if(looked[id])recent[id]=looked[id];
        if(shown(chat,looked[id]))found++;
      }
      position+=used;
      if(used===rows.length && rows.length<limit)return {chats,recent,next:null};
    }
    return {chats,recent,next:position<MAX_CHATS?position:null};
  }
  // A linked ID's phone never changes; unknown ones are asked again next time.
  const lidPhones=new Map();
  async function phonesFor(chats){
    const found={};
    const lids=new Set(chats.map(chat=>/^(\d+)@lid$/.exec(idOf(chat))?.[1]).filter(Boolean));
    await each(lids,async lid=>{
      let phone=lidPhones.get(lid);
      if(!phone){
        try{phone=await lidPhone(lid+'@lid');}catch{phone=null;}
        if(!phone)return;
        phone=String(phone);
        if(lidPhones.size>=LID_CACHE)lidPhones.delete(lidPhones.keys().next().value);
        lidPhones.set(lid,phone);
      }
      found[lid]=phone;
    });
    return found;
  }
  let cached=null,pending=null,version=0,owner;
  // A different phone on this session name: nothing kept for the old one is used.
  function own(account){
    if(owner!==undefined && owner!==account)reset();
    owner=account;
  }
  // Pages are shared while no message has arrived and for at most `ttlMs`, so
  // several tabs or admins opening the number cost WAHA one read.
  const pages=new Map();
  async function page({offset=0,limit=20,phones=false,account}={}){
    own(account);
    const key=offset+':'+limit;
    let entry=pages.get(key);
    if(!entry || entry.version!==version || now()-entry.at>=ttlMs){
      entry={version,at:now(),build:readPage(offset,limit)};
      pages.delete(key);
      if(pages.size>=PAGE_CACHE)pages.delete(pages.keys().next().value);
      pages.set(key,entry);
      entry.build.catch(()=>{if(pages.get(key)===entry)pages.delete(key);});
    }
    const data=await entry.build;
    const answer={chats:data.chats,recent:data.recent,next:data.next};
    if(phones)answer.phones=await phonesFor(data.chats);
    return answer;
  }
  function load(account){
    if(pending && pending.account===account)return pending.build;
    const started=version;
    const current={account};
    current.build=build().then(data=>{
      const entry={...data,account,at:now(),dirty:version!==started};
      // A build for an account that has since been replaced is answered, never kept.
      if(pending===current)cached=entry;
      return entry;
    }).finally(()=>{if(pending===current)pending=null;});
    pending=current;
    return current.build;
  }
  // `account` says whose chats these are (the phone the session is paired to).
  // Nothing built for one account is ever answered for another: a session name
  // re-paired to a different phone starts from nothing.
  async function get({stale=false,phones=false,account}={}){
    own(account);
    if(cached && cached.account!==account)reset();
    const age=cached?now()-cached.at:Infinity;
    let entry;
    if(cached && (stale?age<staleMs:!cached.dirty && age<ttlMs))entry=cached;
    // A message arrived since a build that is still recent: answer that build now
    // and build afresh behind it (shared), instead of making every admin wait for
    // a whole rebuild. On a busy number a message arrives every few seconds, so a
    // dirty list used to mean a full rebuild on almost every request (the load
    // test, load/run.mjs). New messages reach the browser live meanwhile.
    else if(cached && !stale && age<ttlMs){entry=cached;load(account).catch(()=>{});}
    else entry=await load(account);
    const answer={chats:entry.chats,recent:entry.recent};
    if(phones)answer.phones=await (entry.phones??=phonesFor(entry.chats));
    return answer;
  }
  // A message arrived: the next list is built afresh (the contact list may still use this one).
  function invalidate(){version++;if(cached)cached.dirty=true;}
  // The session itself changed (disconnected, re-paired): forget everything.
  function reset(){version++;cached=null;pending=null;lidPhones.clear();noticeRows.clear();pages.clear();}
  return {get,page,invalidate,reset};
}
