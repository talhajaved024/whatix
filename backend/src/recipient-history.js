import {isSystemRow} from './chat-list.js';

// Before a bulk send: which recipients have never written to this WhatsApp
// number. Messaging people who never contacted the number is the main reason
// WhatsApp restricts or bans numbers, so the browser warns about them.
//
// Only chats that already exist are read. Asking WAHA (WEBJS) for the messages
// of a chat it does not have makes it create an empty one, so a recipient with
// no chat at all is reported straight away as never having written.
const idOf=chat=>typeof chat?.id==='string'?chat.id:chat?.id?._serialized || '';
const KNOWN_LIMIT=5000;
// A real message the customer sent (not a system notice WhatsApp keeps in the chat).
const fromCustomer=msg=>msg && msg.fromMe===false && !isSystemRow(msg);

// "923001234567", "923001234567@c.us" or "123456@lid" -> the lookup key, else null.
export function recipientKey(value){
  if(typeof value!=='string')return null;
  const m=/^\+?([1-9]\d{0,19})(?:@(lid|c\.us|s\.whatsapp\.net))?$/.exec(value.trim());
  if(!m)return null;
  return m[2]==='lid'?m[1]+'@lid':m[1];
}

export function recipientHistory({base,session,headers,chats,request=(...args)=>fetch(...args),workers=6}){
  const root=base+'/api/'+encodeURIComponent(session);
  // Chats known to hold a message from the customer. That never stops being true.
  const known=new Set();
  function remember(id){
    if(known.size>=KNOWN_LIMIT)known.delete(known.values().next().value);
    known.add(id);
  }
  async function wrote(chat){
    const id=idOf(chat);
    if(known.has(id))return true;
    if(fromCustomer(chat.lastMessage)){remember(id);return true;}
    const query=new URLSearchParams({limit:'20',offset:'0',downloadMedia:'false','filter.fromMe':'false'});
    const response=await request(root+'/chats/'+encodeURIComponent(id)+'/messages?'+query,
      {headers:headers(),redirect:'error',signal:AbortSignal.timeout(8000)});
    if(!response.ok){await response.body?.cancel();throw Error('WAHA answered HTTP '+response.status);}
    const rows=await response.json();
    // The filter is checked here as well, in case WAHA ignores it.
    const found=Array.isArray(rows) && rows.some(fromCustomer);
    if(found)remember(id);
    return found;
  }
  // `account`: the phone the session is paired to now (the chat list is per account).
  async function check(recipients,account){
    const {chats:rows,phones={}}=await chats.get({phones:true,account});
    const byKey=new Map();
    const add=(key,chat)=>{if(key)byKey.set(key,[...(byKey.get(key)||[]),chat]);};
    for(const chat of rows){
      const id=idOf(chat);
      let m=/^(\d+)@(?:c\.us|s\.whatsapp\.net)$/.exec(id);
      if(m){add(m[1],chat);continue;}
      m=/^(\d+)@lid$/.exec(id);
      if(m){add(m[1]+'@lid',chat);if(phones[m[1]])add(String(phones[m[1]]),chat);}
    }
    const neverMessaged=[],unknown=[];
    const queue=[...recipients];
    await Promise.all(Array.from({length:Math.min(workers,queue.length)},async()=>{
      while(queue.length){
        const recipient=queue.shift();
        const candidates=byKey.get(recipientKey(recipient))||[];
        if(!candidates.length){neverMessaged.push(recipient);continue;}
        try{
          let found=false;
          for(const chat of candidates)if(await wrote(chat)){found=true;break;}
          if(!found)neverMessaged.push(recipient);
        }catch{unknown.push(recipient);}
      }
    }));
    const order=new Map(recipients.map((r,i)=>[r,i]));
    const sorted=list=>list.sort((a,b)=>order.get(a)-order.get(b));
    return {checked:recipients.length,neverMessaged:sorted(neverMessaged),unknown:sorted(unknown)};
  }
  return {check,reset(){known.clear();}};
}
