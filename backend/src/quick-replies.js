// Quick replies of one WhatsApp number: saved messages an agent inserts by typing
// "/" and a shortcut in the chat, as in the WhatsApp Business app.
//
// WAHA (WEBJS engine) cannot read the quick replies saved in the WhatsApp Business
// app, so Whatix keeps its own list per number. Admin roles who may open the number
// manage it; everyone who may open the number (regular users included) uses it.
//
// Stored in app_records, one row per reply, in the number's namespace
// (`quick:<hash of the session>`, server.js), which is erased with the number:
// deleted, paired to another phone, or moved to another realm (number isolation).
// Value: JSON {shortcut, message, by, updatedAt}; key: a random ID.
import crypto from 'node:crypto';

export const QUICK_MAX=100;
export const SHORTCUT_MAX=25;
export const MESSAGE_MAX=2000;
const fail=(status,message)=>Object.assign(Error(message),{status});
// Letters (any script), digits, _ and -; no spaces, so "/" + shortcut is one word.
const SHORTCUT=new RegExp('^[\\p{L}\\p{N}_-]{1,'+SHORTCUT_MAX+'}$','u');
export const validId=id=>typeof id==='string' && /^[a-f0-9]{16}$/.test(id);

function fields(body){
  const shortcut=typeof body?.shortcut==='string'?body.shortcut.trim().replace(/^\//,''):'';
  if(!SHORTCUT.test(shortcut))throw fail(400,'The shortcut is 1 to '+SHORTCUT_MAX+' letters, digits, _ or -, with no spaces.');
  const message=typeof body?.message==='string'?body.message.trim():'';
  if(!message)throw fail(400,'Write the message this shortcut inserts.');
  if(message.length>MESSAGE_MAX)throw fail(400,'The message can be up to '+MESSAGE_MAX+' characters.');
  return {shortcut,message};
}
function parse(key,value){
  try{
    const row=JSON.parse(value);
    if(typeof row?.shortcut!=='string' || typeof row?.message!=='string')return null;
    return {id:key,shortcut:row.shortcut,message:row.message,by:typeof row.by==='string'?row.by:null,updatedAt:typeof row.updatedAt==='string'?row.updatedAt:null};
  }catch{return null;}
}
const byShortcut=(a,b)=>a.shortcut.localeCompare(b.shortcut,undefined,{sensitivity:'base'});

// store: records(db, namespace) with entries(). clock: for tests.
export function quickReplies(store,{max=QUICK_MAX,clock=Date.now}={}){
  // Changes run one after another, so two admins never save the same shortcut twice.
  let pending=Promise.resolve();
  const serial=fn=>{const next=pending.catch(()=>{}).then(fn);pending=next;return next;};
  async function list(){
    return (await store.entries()).map(row=>parse(row.key,row.value)).filter(Boolean).sort(byShortcut);
  }
  const taken=(rows,shortcut,except)=>rows.some(row=>row.id!==except && row.shortcut.toLowerCase()===shortcut.toLowerCase());
  return {
    list,
    add:(body,by)=>serial(async()=>{
      const {shortcut,message}=fields(body),rows=await list();
      if(rows.length>=max)throw fail(409,'This number has '+max+' quick replies, the most it can hold. Delete one first.');
      if(taken(rows,shortcut))throw fail(409,'/'+shortcut+' is already used on this number.');
      const id=crypto.randomBytes(8).toString('hex'),updatedAt=new Date(clock()).toISOString();
      await store.put(id,JSON.stringify({shortcut,message,by,updatedAt}));
      return {id,shortcut,message,by,updatedAt};
    }),
    update:(id,body,by)=>serial(async()=>{
      if(!validId(id))throw fail(404,'This quick reply no longer exists.');
      const {shortcut,message}=fields(body),rows=await list();
      if(!rows.some(row=>row.id===id))throw fail(404,'This quick reply no longer exists.');
      if(taken(rows,shortcut,id))throw fail(409,'/'+shortcut+' is already used on this number.');
      const updatedAt=new Date(clock()).toISOString();
      await store.put(id,JSON.stringify({shortcut,message,by,updatedAt}));
      return {id,shortcut,message,by,updatedAt};
    }),
    remove:id=>serial(async()=>{
      if(!validId(id) || !(await store.get(id)))throw fail(404,'This quick reply no longer exists.');
      await store.drop(id);
    })
  };
}
