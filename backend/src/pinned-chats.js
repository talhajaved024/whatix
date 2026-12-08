// Chats a person pinned to the top of their own chat list, in one WhatsApp number.
// Private to that person: nobody else's list changes, and nothing is sent to
// WhatsApp (its own pins, on the phone, are untouched).
//
// Stored per account ID in app_records, in a namespace of the number (the caller
// passes the store), as a JSON list of chat keys, newest pin first. A chat key is
// what the browser's chat list calls the chat: the customer's phone digits, a
// linked ID (digits@lid) while the phone is not known, or a group ID.
// The namespace is erased with the number (number isolation), and a deleted
// account's row is dropped by the caller.
const fail=(status,message)=>Object.assign(Error(message),{status});
export const PIN_MAX=20;
export const validPin=id=>typeof id==='string' && (/^[1-9]\d{5,19}$/.test(id) || /^\d{1,20}@lid$/.test(id) || /^\d{1,24}(?:-\d{1,24})?@g\.us$/.test(id));

export function pinnedChats(store,{max=PIN_MAX}={}){
  const pending=new Map();   // account ID -> its last change, so two changes never overwrite each other
  async function read(userId){
    try{
      const saved=JSON.parse(await store.get(String(userId)) ?? '[]');
      return Array.isArray(saved)?[...new Set(saved.filter(validPin))].slice(0,max):[];
    }catch{return [];}
  }
  return {
    list:read,
    // pinned: true puts the chat first among this person's pins, false takes it out.
    set(userId,id,pinned){
      if(!validPin(id))return Promise.reject(fail(400,'Choose a chat to pin.'));
      if(typeof pinned!=='boolean')return Promise.reject(fail(400,'Say whether the chat is pinned.'));
      const previous=pending.get(userId) || Promise.resolve();
      const next=previous.catch(()=>{}).then(async()=>{
        const current=await read(userId);
        const has=current.includes(id);
        if(has===pinned)return current;
        if(pinned && current.length>=max)throw fail(409,'You can pin up to '+max+' chats. Unpin one first.');
        const list=pinned?[id,...current]:current.filter(item=>item!==id);
        await (list.length?store.put(String(userId),JSON.stringify(list)):store.drop(String(userId)));
        return list;
      });
      pending.set(userId,next);
      return next.finally(()=>{if(pending.get(userId)===next)pending.delete(userId);});
    }
  };
}
