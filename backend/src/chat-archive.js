// Moves a customer's chat to WhatsApp's Archived chats (the "Needy" label, business-labels.js).
//
// 18 December 2026, later: the first version posted WAHA's archive call for the chat ID the label
// went on and believed the answer. On the live number the chat stayed where it was. WAHA
// (WEBJS) answers `true` as soon as the command is handed to WhatsApp Web, without looking,
// and when the ID is not the one WhatsApp keeps the chat under (a customer addressed by
// phone whose chat is under a linked ID, or the reverse) the command acts on no real chat.
// So now:
// 1. The customer's chat is looked up first: every ID it may be under (the one given, the
//    ones idsFor knows, and WhatsApp's own phone-to-linked-ID answer) is asked for in one
//    read of the chat list (`chats/overview?ids=`, which only filters chats that exist: it
//    never creates one). The chats found are the ones archived. None found: the given ID.
// 2. The result is read back (`_chat.archived`) after a moment, and the call repeated once.
// 3. The answer is true only when WhatsApp shows the chat archived, or when it could not be
//    read back and WAHA accepted the call. Every outcome that is not a confirmed archive is
//    logged with what was tried, so a failure on the server can be told apart.
// marked(id, flag): told for each chat confirmed or accepted (the chat list's own copy).
//
// The same in reverse (archive(chatId, false)): the label that archived the chat was taken off,
// or the customer was given another label, so the chat comes back out of Archived. Only chats
// WhatsApp shows archived are sent the call; one that is not archived counts as done.
const direct=/^\d{1,20}@(?:c\.us|lid)$/;
const idOf=chat=>typeof chat?.id==='string'?chat.id:chat?.id?._serialized || '';

export function chatArchiver({base,session,headers,idsFor,marked,waits=[400,1200,2500],log=console.warn}){
  const root=base+'/api/'+encodeURIComponent(session);
  async function call(path,method='GET'){
    const response=await fetch(root+path,{method,headers:headers(),redirect:'error',signal:AbortSignal.timeout(10000)});
    if(!response.ok){await response.body?.cancel();return {status:response.status};}
    return {status:response.status,body:await response.json().catch(()=>null)};
  }
  // Which of these IDs are chats, and whether each is archived: Map id -> true|false, or
  // null when WhatsApp could not be read.
  async function read(ids){
    try{
      const {body}=await call('/chats/overview?limit='+ids.length+'&offset=0&ids='+ids.map(encodeURIComponent).join(','));
      if(!Array.isArray(body))return null;
      const found=new Map();
      for(const chat of body){
        const id=idOf(chat);
        if(ids.includes(id))found.set(id,chat?._chat?.archived===true || chat?.archived===true);
      }
      return found;
    }catch{return null;}
  }
  async function linkedId(phone){
    try{
      const {body}=await call('/lids/pn/'+phone);
      const lid=typeof body?.lid==='string'?body.lid.replace(/@.*$/,''):'';
      return /^\d{1,20}$/.test(lid)?lid+'@lid':null;
    }catch{return null;}
  }
  return async function archive(chatId,want=true){
    if(typeof chatId!=='string' || !direct.test(chatId))return false;
    const is=id=>seen?.get(id)===want;
    const ids=[chatId];
    if(chatId.endsWith('@c.us')){
      const phone=chatId.split('@')[0];
      for(const id of [...(idsFor?.(phone)??[]),await linkedId(phone)])if(typeof id==='string' && direct.test(id) && !ids.includes(id))ids.push(id);
    }
    const candidates=ids.slice(0,5);
    const before=await read(candidates);
    // Out of Archived: only a chat WhatsApp shows archived is touched. Not readable, no chat, or
    // none archived: nothing to do (null), so an ordinary label change says and costs nothing.
    if(!want && !(before && [...before.values()].some(Boolean)))return null;
    const targets=before?.size?[...before.keys()]:[chatId];
    let accepted=false,seen=before,statuses=[];
    // Out of Archived: every chat of the customer must be out. Into it: one is enough.
    const reached=()=>!!seen && (want?targets.some(is):targets.every(id=>!seen.has(id) || is(id)) && targets.some(id=>seen.has(id)));
    for(let round=0;round<2;round++){
      const open=targets.filter(id=>!is(id));
      if(!open.length)break;
      for(const id of open){
        try{
          const {status}=await call('/chats/'+encodeURIComponent(id)+'/'+(want?'archive':'unarchive'),'POST');
          statuses.push(status);
          if(status>=200 && status<300)accepted=true;
        }catch{statuses.push(0);}
      }
      if(!accepted)break;
      for(const wait of waits){
        await new Promise(resolve=>setTimeout(resolve,wait));
        seen=await read(targets);
        if(!seen || !seen.size || reached())break;
      }
      // Not readable: nothing more can be learnt by asking again.
      if(!seen || !seen.size || reached())break;
    }
    const confirmed=reached();
    const unknown=!seen || !targets.some(id=>seen.has(id));
    const done=confirmed || (accepted && unknown);
    if(done)for(const id of targets)if(confirmed?is(id):true)try{marked?.(id,want);}catch{ /* the list reads it again anyway */ }
    if(!confirmed)log((want?'Archiving':'Unarchiving')+' a labelled chat: '+(done?'accepted, not confirmed':'NOT '+(want?'archived':'unarchived'))+
      ' (chat IDs tried '+targets.length+' of '+candidates.length+' known, chat found '+(before?before.size>0:'unreadable')+
      ', WAHA HTTP '+(statuses.join(',')||'none')+', read back '+(seen?JSON.stringify([...seen.values()]):'unreadable')+')');
    return done;
  };
}
