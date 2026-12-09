// Whatix's own copy of what WAHA tells it about one WhatsApp number, kept in the
// database (tables wa_contacts and wa_messages, sqlite.js schema version 18):
// - contacts: the phone behind each WhatsApp linked ID. A linked ID's phone never
//   changes, so it is looked up once and then known for good, across restarts.
// - messages: every message seen for this number (received on the live
//   connection, or sent through Whatix), with its receipt.
//
// Stage 1 (now): messages are collected only. Every screen still reads from WAHA
// exactly as before, so nothing a user sees depends on this copy yet.
//
// Rules that keep live sending and receiving unaffected:
// - Nothing here is awaited by a request or by the live event stream. observe()
//   and saw() only put a row in a queue in memory and return.
// - The queue is written in the background: one transaction per batch (at most
//   `batch` rows, every `flushMs`), on a database connection of its own when the
//   database is a file, so a large batch never waits in front of a sign-in or a
//   send, and those never wait behind it.
// - The queue is bounded (`maxQueue`): if the database cannot keep up the oldest
//   rows are dropped and counted (status().dropped), never held without limit.
// - A failed write is counted and the batch is dropped; it is never retried in a
//   loop. Messages are a copy: WAHA still has them.
// - Never shared across phones: every row carries the session and the phone it was
//   paired to (`account`). Rows are written only while the number is connected and
//   its phone is known, read only for the phone paired now, and erase() removes
//   everything of the session (the number was removed or re-paired).
// - Size per message is bounded: text up to BODY_MAX characters, details up to
//   DATA_MAX. Media is never stored, only what WAHA says about it (type, name).
import {slimMessage} from './chat-list.js';

const BODY_MAX=65536,DATA_MAX=16384,CONTACT_CACHE=100000;
const CHAT=/^\d{1,30}(?:-\d{1,20})?@(c\.us|s\.whatsapp\.net|lid|g\.us)$/;
const idOf=msg=>typeof msg?.id==='string'?msg.id:typeof msg?.id?._serialized==='string'?msg.id._serialized:null;
const chatOf=msg=>{
  const id=msg?.fromMe?msg.to:msg?.from;
  const text=typeof id==='string'?id:id?._serialized;
  return typeof text==='string' && CHAT.test(text)?text.replace(/@s\.whatsapp\.net$/,'@c.us'):null;
};

// One stored row from a WAHA message, or null when it cannot be filed (no ID, no
// direct or group chat, no time).
export function messageRow(msg,chatId=chatOf(msg)){
  const id=idOf(msg),ts=Number(msg?.timestamp);
  if(!id || id.length>200 || !chatId || !CHAT.test(chatId) || !Number.isSafeInteger(ts) || ts<=0)return null;
  let data;
  try{
    const {media,...rest}=slimMessage(msg)??{};
    // What WAHA says about an attachment, never the file or a link to it.
    const kept=media && typeof media==='object'?{...rest,media:{mimetype:media.mimetype,filename:media.filename}}:rest;
    data=JSON.stringify(kept);
    if(data.length>DATA_MAX){const {_data,...plain}=kept;data=JSON.stringify(plain);}
    if(data.length>DATA_MAX)data=JSON.stringify({id,timestamp:ts,fromMe:!!msg.fromMe,hasMedia:!!msg.hasMedia});
  }catch{return null;}
  const ack=Number.isInteger(msg.ack)?msg.ack:null;
  return {chatId,id,ts,fromMe:msg.fromMe?1:0,ack,kind:(type=>typeof type==='string'?type.slice(0,40):null)(msg.type||msg._data?.type),
    body:typeof msg.body==='string'?msg.body.slice(0,BODY_MAX):null,hasMedia:msg.hasMedia?1:0,data};
}

// db: the connection to write on. account(): the phone this session is paired to
// now, or null (not connected). enabled: false makes every call a no-op.
export function messageStore({db,session,account,enabled=true,flushMs=400,batch=200,maxQueue=5000,now=Date.now,setTimer=setTimeout}){
  let queue=[],timer=null,writing=null,closed=false;
  const stats={written:0,receipts:0,dropped:0,failed:0,lastWriteAt:null,lastError:null};
  // account -> Map(lid -> phone), read from the database the first time it is needed.
  const contacts=new Map(),loading=new Map();
  function schedule(){
    if(timer || closed || !queue.length)return;
    timer=setTimer(()=>{timer=null;flush().catch(()=>{});},flushMs);
    timer.unref?.();
  }
  function push(item){
    if(!enabled || closed)return;
    if(queue.length>=maxQueue){queue.shift();stats.dropped++;}
    queue.push(item);
    schedule();
  }
  async function write(items,phone){
    await db.transaction(async s=>{
      for(const item of items){
        // Read from WAHA for a phone (catch-up): never filed under another one.
        if(item.expect && item.expect!==phone){stats.dropped++;continue;}
        if(item.receipt){
          const {changes}=await s.run('UPDATE wa_messages SET ack=? WHERE session=? AND account=? AND message_id=? AND (ack IS NULL OR ack<?)',[item.ack,session,phone,item.id,item.ack]);
          stats.receipts+=changes;
          continue;
        }
        const row=item.row;
        // Seen again (a receipt, an edit, the same message from two sources): the
        // newer details win, and a receipt never goes backwards.
        await s.run(`INSERT INTO wa_messages(session,account,message_id,chat_id,ts,from_me,ack,kind,body,has_media,data) VALUES(?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(session,account,message_id) DO UPDATE SET body=excluded.body,kind=excluded.kind,has_media=excluded.has_media,data=excluded.data,
          ack=CASE WHEN excluded.ack IS NOT NULL AND (ack IS NULL OR excluded.ack>ack) THEN excluded.ack ELSE ack END`,
          [session,phone,row.id,row.chatId,row.ts,row.fromMe,row.ack,row.kind,row.body,row.hasMedia,row.data]);
        stats.written++;
      }
    });
    stats.lastWriteAt=now();
  }
  // Writes what is queued, a batch at a time. Calls made while one is running share it.
  function flush(){
    if(writing)return writing;
    writing=(async()=>{
      while(queue.length && !closed){
        const items=queue.splice(0,batch);
        try{
          const phone=await account();
          // Not connected, so whose messages these are is not known: not kept.
          if(!phone){stats.dropped+=items.length;continue;}
          await write(items,String(phone));
        }catch(error){
          stats.failed+=items.length;stats.lastError=String(error?.message||error).slice(0,200);
        }
      }
    })().finally(()=>{writing=null;if(queue.length)schedule();});
    return writing;
  }
  async function contactsOf(phone){
    const known=contacts.get(phone);
    if(known)return known;
    let wait=loading.get(phone);
    if(!wait){
      wait=db.use(s=>s.all('SELECT lid,phone FROM wa_contacts WHERE session=? AND account=? LIMIT ?',[session,phone,CONTACT_CACHE]))
        .then(rows=>{const map=new Map(rows.map(row=>[row.lid,row.phone]));contacts.clear();contacts.set(phone,map);return map;})
        .finally(()=>loading.delete(phone));
      loading.set(phone,wait);
    }
    return wait;
  }
  return {
    // A live WAHA event: a message, or a receipt for one.
    observe(event){
      const msg=event?.payload;
      if(!enabled || !msg || typeof msg!=='object')return;
      if(event.event==='message' || event.event==='message.any'){const row=messageRow(msg);if(row)push({row});return;}
      if(event.event==='message.ack'){const id=idOf(msg);if(id && Number.isInteger(msg.ack))push({receipt:true,id,ack:msg.ack});}
    },
    // A message known some other way (one Whatix sent: WAHA's answer to the send).
    saw(chatId,msg){
      if(!enabled || !msg || typeof msg!=='object')return;
      const row=messageRow({...msg,fromMe:msg.fromMe??true,timestamp:msg.timestamp??Math.floor(now()/1000)},typeof chatId==='string'?chatId.replace(/@s\.whatsapp\.net$/,'@c.us'):undefined);
      if(row)push({row});
    },
    // Messages read back from WAHA after a gap in listening (message-catchup.js),
    // for the phone they were read for: if the session is paired to another phone
    // by the time they are written, they are dropped.
    backfill(chatId,messages,phone){
      if(!enabled || closed || !Array.isArray(messages) || !phone)return 0;
      const chat=typeof chatId==='string'?chatId.replace(/@s\.whatsapp\.net$/,'@c.us'):null;
      let queued=0;
      for(const msg of messages){const row=messageRow(msg,chat);if(row){push({row,expect:String(phone)});queued++;}}
      return queued;
    },
    // The time (seconds) of the newest customer message kept for this phone before
    // `before` (seconds), or null: where listening last left off. One step of the
    // partial index wa_messages_incoming.
    async latest(phone,before=Number.MAX_SAFE_INTEGER){
      if(!enabled || !phone)return null;
      const row=await db.use(s=>s.get('SELECT MAX(ts) AS ts FROM wa_messages WHERE session=? AND account=? AND from_me=0 AND ts<?',[session,String(phone),before]));
      return Number.isSafeInteger(row?.ts)?row.ts:null;
    },
    get queued(){return queue.length;},
    flush,
    // Newest first, older than `before` ({ts,id} of the last row of the page before).
    async page(chatId,{before=null,limit=30}={}){
      const phone=await account();
      if(!phone)return [];
      const size=Math.max(1,Math.min(200,Number(limit)||30));
      const rows=await db.use(s=>before
        ?s.all(`SELECT message_id AS id,ts,from_me AS fromMe,ack,kind,body,has_media AS hasMedia,data FROM wa_messages
           WHERE session=? AND account=? AND chat_id=? AND (ts<? OR (ts=? AND message_id<?)) ORDER BY ts DESC,message_id DESC LIMIT ?`,
           [session,String(phone),chatId,before.ts,before.ts,before.id,size])
        :s.all(`SELECT message_id AS id,ts,from_me AS fromMe,ack,kind,body,has_media AS hasMedia,data FROM wa_messages
           WHERE session=? AND account=? AND chat_id=? ORDER BY ts DESC,message_id DESC LIMIT ?`,[session,String(phone),chatId,size]));
      return rows;
    },
    // The phone behind a linked ID, if it was ever learnt for the phone paired now.
    async phoneOfLid(lid){
      if(!enabled)return null;
      const phone=await account();
      if(!phone)return null;
      return (await contactsOf(String(phone))).get(String(lid))??null;
    },
    // Known without asking the database (after the first read): for callers that cannot wait.
    peekLid(lid){for(const map of contacts.values()){const phone=map.get(String(lid));if(phone)return phone;}return null;},
    // Learnt just now: remembered at once, written in the background.
    async learnLid(lid,customer){
      if(!enabled || closed || !/^\d{1,20}$/.test(String(lid)) || !/^[1-9]\d{5,14}$/.test(String(customer)))return;
      const phone=await account();
      if(!phone)return;
      const map=await contactsOf(String(phone));
      if(map.get(String(lid))===String(customer))return;
      if(map.size<CONTACT_CACHE)map.set(String(lid),String(customer));
      await db.use(s=>s.run(`INSERT INTO wa_contacts(session,account,lid,phone,learnt_at) VALUES(?,?,?,?,?)
        ON CONFLICT(session,account,lid) DO UPDATE SET phone=excluded.phone,learnt_at=excluded.learnt_at`,
        [session,String(phone),String(lid),String(customer),new Date(now()).toISOString()]));
    },
    async status(){
      const phone=await account().catch(()=>null);
      const counts=phone?await db.use(async s=>({
        messages:(await s.get('SELECT COUNT(*) AS n FROM wa_messages WHERE session=? AND account=?',[session,String(phone)])).n,
        contacts:(await s.get('SELECT COUNT(*) AS n FROM wa_contacts WHERE session=? AND account=?',[session,String(phone)])).n})):{messages:0,contacts:0};
      return {enabled,queued:queue.length,...counts,...stats};
    },
    // The number left this session: everything kept for it goes, whatever phone it was.
    async erase(){
      queue=[];contacts.clear();
      await writing?.catch(()=>{});
      await db.transaction(async s=>{
        await s.run('DELETE FROM wa_messages WHERE session=?',[session]);
        await s.run('DELETE FROM wa_contacts WHERE session=?',[session]);
        // Each person's read state of its chats (chat-reads.js).
        await s.run('DELETE FROM chat_reads WHERE session=?',[session]);
      });
    },
    // Shutting down: what is queued is written first.
    async close(){
      if(timer){clearTimeout(timer);timer=null;}
      await flush().catch(()=>{});
      closed=true;
    }
  };
}
