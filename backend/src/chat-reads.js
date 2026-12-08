// Each person's own unread messages in one WhatsApp number (table chat_reads, schema 21).
// WhatsApp itself has one read state per chat: whoever opens it clears it for all.
// Whatix keeps one per person instead, so a chat one admin has read still shows its
// unread count to every other person who may open it, until they open it themselves.
// - The count is the incoming messages of the chat newer than what this person has
//   read, from Whatix's own copy of the number's messages (message-store.js). So it
//   covers messages that came while the person was away, as long as Whatix was
//   receiving (a message that came while the server or WAHA was down is not counted).
// - A person starts from the first time their counts are asked for in a number: what
//   came before is never counted (no pile of old "unread" after this was introduced,
//   or for someone given the number later). At most WINDOW_DAYS back are counted.
// - "Mark as unread" is the person's own too: the chat shows as unread for them until
//   they open it again.
// - Reading here never tells the customer anything: blue ticks are sent only by the
//   chat's own "Allow messages to be read" setting, as before.
// - Linked-ID chats whose phone is known are counted under the phone, so the same
//   customer is one chat whichever ID WhatsApp used.
// Load: one query per person per refresh on the store's own connection, over the
// number's incoming messages of the window (partial index wa_messages_incoming),
// answered from a short cache (TTL_MS) so many tabs or bursts cost one query.
const WINDOW_DAYS=14,TTL_MS=4000,MAX_CHATS=5000,CACHE_USERS=2000;
// WhatsApp rows that are not messages from the customer (waha-history.js isSystemRow).
const SYSTEM=['e2e_notification','notification_template','notification','gp2','protocol','broadcast_notification',
  'pinned_message','keep_in_chat','reaction','debug','newsletter_notification','call_log','revoked','ciphertext'];
const fail=(status,message)=>Object.assign(Error(message),{status});
// The chat as stored: phone digits become digits@c.us; linked IDs and groups as they are.
export function chatKey(id){
  if(typeof id!=='string' || id.length>80)return null;
  const text=id.replace(/@s\.whatsapp\.net$/,'@c.us');
  if(/^[1-9]\d{5,19}$/.test(text))return text+'@c.us';
  return /^(?:[1-9]\d{5,19}@c\.us|\d{1,20}@lid|\d{1,30}(?:-\d{1,20})?@g\.us)$/.test(text)?text:null;
}
// What the browser calls the chat: digits for a phone, the ID otherwise.
const shownKey=chat=>chat.endsWith('@c.us')?chat.slice(0,-5):chat;

// db: the store's connection. account(): the phone paired to this session now, or null.
export function chatReads({db,session,account,enabled=true,windowDays=WINDOW_DAYS,ttlMs=TTL_MS,clock=Date.now}){
  const cache=new Map();   // userId -> {at, phone, answer}
  const seconds=()=>Math.floor(clock()/1000);
  const forget=userId=>cache.delete(userId);
  // A linked ID whose phone is known counts as that phone.
  async function canonical(s,phone,chat){
    const lid=/^(\d+)@lid$/.exec(chat)?.[1];
    if(!lid)return chat;
    const row=await s.get('SELECT phone FROM wa_contacts WHERE session=? AND account=? AND lid=?',[session,phone,lid]);
    return row?.phone?row.phone+'@c.us':chat;
  }
  async function compute(userId,phone){
    const now=seconds();
    return db.use(async s=>{
      // The starting point: set the first time, never moved.
      await s.run("INSERT OR IGNORE INTO chat_reads(session,account,user_id,chat_id,read_ts,marked) VALUES(?,?,?,'*',?,0)",[session,phone,userId,now]);
      const start=(await s.get("SELECT read_ts FROM chat_reads WHERE session=? AND account=? AND user_id=? AND chat_id='*'",[session,phone,userId])).read_ts;
      const since=Math.max(start,now-windowDays*86400);
      const rows=await s.all(`SELECT k.chat AS chat,COUNT(*) AS n,MAX(k.ts) AS last FROM (
          SELECT CASE WHEN m.chat_id LIKE '%@lid' THEN COALESCE((SELECT c.phone||'@c.us' FROM wa_contacts c
            WHERE c.session=m.session AND c.account=m.account AND c.lid=substr(m.chat_id,1,length(m.chat_id)-4)),m.chat_id) ELSE m.chat_id END AS chat,m.ts AS ts
          FROM wa_messages m WHERE m.session=? AND m.account=? AND m.from_me=0 AND m.ts>?
            AND (m.kind IS NULL OR m.kind NOT IN (${SYSTEM.map(()=>'?').join(',')}))
        ) k LEFT JOIN chat_reads r ON r.session=? AND r.account=? AND r.user_id=? AND r.chat_id=k.chat
        WHERE r.read_ts IS NULL OR k.ts>r.read_ts
        GROUP BY k.chat ORDER BY last DESC LIMIT ?`,[session,phone,since,...SYSTEM,session,phone,userId,MAX_CHATS]);
      const marked=await s.all("SELECT chat_id AS chat FROM chat_reads WHERE session=? AND account=? AND user_id=? AND marked=1",[session,phone,userId]);
      const chats={};
      for(const row of rows)chats[shownKey(row.chat)]={count:row.n,last:row.last*1000};
      for(const row of marked){const key=shownKey(row.chat);chats[key]={...(chats[key]??{count:0,last:null}),marked:true};}
      return chats;
    });
  }
  return {
    enabled,
    // {chats: {key: {count, last (ms), marked?}}}: only chats with something unread for this person.
    async unread(userId){
      if(!enabled)return {enabled:false,chats:{}};
      const phone=await account();
      if(!phone)return {enabled:true,chats:{}};
      const known=cache.get(userId),now=clock();
      if(known && known.phone===String(phone) && now-known.at<ttlMs)return {enabled:true,chats:await known.answer};
      const answer=compute(userId,String(phone));
      cache.delete(userId);
      if(cache.size>=CACHE_USERS)cache.delete(cache.keys().next().value);
      cache.set(userId,{at:now,phone:String(phone),answer});
      try{return {enabled:true,chats:await answer};}
      catch(error){if(cache.get(userId)?.answer===answer)cache.delete(userId);throw error;}
    },
    // Read up to `upTo` (ms; at most now): what came later stays unread. Clears "marked unread".
    async read(userId,chatId,upTo){
      const chat=chatKey(chatId);
      if(!chat)throw fail(400,'Choose a chat.');
      if(!enabled)return;
      const phone=await account();
      if(!phone)return;
      const now=seconds(),at=Number.isFinite(upTo) && upTo>0?Math.min(now,Math.floor(upTo/1000)):now;
      await db.use(async s=>s.run(`INSERT INTO chat_reads(session,account,user_id,chat_id,read_ts,marked) VALUES(?,?,?,?,?,0)
        ON CONFLICT(session,account,user_id,chat_id) DO UPDATE SET read_ts=MAX(read_ts,excluded.read_ts),marked=0`,
        [session,String(phone),userId,await canonical(s,String(phone),chat),at]));
      forget(userId);
    },
    // Shown as unread for this person again, until they open it.
    async markUnread(userId,chatId){
      const chat=chatKey(chatId);
      if(!chat)throw fail(400,'Choose a chat.');
      if(!enabled)return;
      const phone=await account();
      if(!phone)throw fail(409,'This WhatsApp number is not connected.');
      await db.use(async s=>s.run(`INSERT INTO chat_reads(session,account,user_id,chat_id,read_ts,marked) VALUES(?,?,?,?,?,1)
        ON CONFLICT(session,account,user_id,chat_id) DO UPDATE SET marked=1`,
        [session,String(phone),userId,await canonical(s,String(phone),chat),seconds()]));
      forget(userId);
    },
    // The number left (removed, re-paired): every person's read state of it goes.
    async erase(){cache.clear();await db.use(s=>s.run('DELETE FROM chat_reads WHERE session=?',[session]));},
    forget,
    forgetAll:()=>cache.clear()
  };
}
