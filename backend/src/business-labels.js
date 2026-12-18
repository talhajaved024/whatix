import express from 'express';
import {setTimeout as delay} from 'node:timers/promises';
import {previewLabelWorkbook} from './label-import.js';
import {chatArchiver} from './chat-archive.js';

function contactId(value){
  if(typeof value!=='string')return null;
  const input=value.trim();
  if(/^\d{1,20}@(lid|c\.us|s\.whatsapp\.net)$/.test(input))return input.replace(/@s\.whatsapp\.net$/,'@c.us');
  const digits=input.replace(/[ ()-]/g,'').replace(/^\+/,'');
  return /^[1-9]\d{6,14}$/.test(digits)?digits+'@c.us':null;
}

// WAHA's labels API also returns WhatsApp's built-in chat filters (Unread,
// Favourites, Groups: types 1-3). Only these types are business labels.
export const isBusinessLabel=label=>label?.id!=null && label.isActive!==false && [0,4,5,16].includes(Number(label.type??0));

// A chat given one of these labels is also moved to WhatsApp's Archived chats (the owner,
// 18 December 2026: "Needy"). Matched by the label's name, any letter case.
// The word itself, also with something after it ("Needy", "NEEDY 🙏", "Needy clients"); never
// inside another word or after one ("Not needy").
// "Waste" too (18 December 2026, later). Taking the last such label off a customer, or giving
// them any other label, brings the chat back out of Archived (the routes below).
export const archivesChat=label=>/^(?:needy|waste)(?![a-z0-9])/i.test(String(label?.name??'').trim());

// idsFor(phone): every chat ID that customer's labels may be under (the phone's own and
// linked IDs known to be the same customer), read from memory; the phone's own when not given.
// changed(contactId, add, remove): a customer's labels were changed and WhatsApp confirmed it
// (the CRM board shows it at once, label-board.js applied). confirmWaits: how long to wait
// for that confirmation (ms between reads; tests shorten it).
// archived(id, flag): a chat WhatsApp now shows archived (the chat list's copy). archiveWaits: as
// confirmWaits, for reading the archive back (chat-archive.js).
// archivedNow(chatId): what the chat list in memory says (true, false, or undefined when it does not
// know), so a label given to a chat that is not archived asks WhatsApp nothing more.
export function businessLabelRoutes(base,session,headers,adminAccess,{idsFor,changed,archived,archivedNow,archiveWaits,confirmWaits=[0,300,700,1500]}={}){
  const router=express.Router();
  const endpoint=base+'/api/'+encodeURIComponent(session)+'/labels';
  const pending=new Map();
  async function request(url=endpoint,method='GET',body){
    const response=await fetch(url,{
      method,headers:{...headers(),...(body?{'Content-Type':'application/json'}:{})},
      body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(15000)
    });
    if(!response.ok){
      const detail=await response.json().catch(()=>null);
      const status=[400,404,409,422,429].includes(response.status)?response.status:502;
      // Name WAHA's status so an import's failures can be told apart.
      const message=typeof detail?.message==='string' && status!==502?detail.message.slice(0,220):'WAHA could not complete the label request (HTTP '+response.status+')';
      throw Object.assign(new Error(message),{status});
    }
    if(method==='PUT'){await response.body?.cancel();return;}
    return response.json();
  }
  // Archive on WhatsApp the chat that was just given an archiving label (chat-archive.js: the
  // customer's real chat is found first and the result read back). The label is already on by
  // now, so a failure here never fails the label change: the answer says archived:false.
  const archiver=chatArchiver({base,session,headers,idsFor,marked:archived,...(archiveWaits?{waits:archiveWaits}:{})});
  const archive=chatId=>archiver(chatId).catch(()=>false);
  // Out of Archived again (null: nothing to do). The chat list in memory is asked first:
  // - sure (an archiving label was taken off): WhatsApp is asked unless the list knows that none
  //   of the customer's chats is archived.
  // - not sure (some other label was given, which happens all the time, also in imports):
  //   WhatsApp is asked only when the list shows one of them archived, so an ordinary label
  //   change never costs a gateway request.
  async function unarchive(chatId,ids=[chatId],sure=false){
    const known=ids.map(id=>{try{return archivedNow?.(id);}catch{return undefined;}});
    const yes=known.some(state=>state===true),no=known.some(state=>state===false);
    if(sure?(archivedNow && no && !yes):(!!archivedNow && !yes))return null;
    return archiver(chatId,false).catch(()=>false);   // null: WhatsApp shows no archived chat of theirs
  }
  function failure(res,error){
    res.status(error.status||502).json({error:error.status?error.message:'WAHA label service unavailable'});
  }
  router.post('/import-preview',express.raw({type:'application/octet-stream',limit:'10mb'}),async(req,res)=>{
    if(!Buffer.isBuffer(req.body)||!req.body.length)return res.status(400).json({error:'Upload an Excel .xlsx workbook.'});
    try{
      const country=typeof req.query.country==='string'?req.query.country:'';
      const preview=await previewLabelWorkbook(req.body,{country});
      res.set('Cache-Control','no-store').json(preview);
    }catch(error){failure(res,error);}
  });
  router.post('/',adminAccess,async(req,res)=>{
    const {name,color=0}=req.body||{};
    if(typeof name!=='string'||!name.trim()||!Number.isInteger(color)||color<0||color>19)
      return res.status(400).json({error:'Enter a campaign name and a color number from 0 to 19'});
    try{
      const label=await request(endpoint,'POST',{name:name.trim(),color});
      if(label?.id==null)throw new Error('Missing label ID');
      res.status(201).json({...label,id:String(label.id)});
    }catch(error){failure(res,error);}
  });
  router.post('/:id/contacts',async(req,res)=>{
    const id=req.params.id;
    let chatId=contactId(req.body?.contactId);
    if(!/^[A-Za-z0-9_-]+$/.test(id)||!chatId)return res.status(400).json({error:'Enter an international phone number or direct chat ID'});
    if(chatId.endsWith('@c.us')){
      try{
        const query=new URLSearchParams({phone:chatId.split('@')[0],session});
        const contact=await request(base+'/api/contacts/check-exists?'+query);
        if(contact?.numberExists===false)return res.status(422).json({error:'This number is not registered on WhatsApp'});
        const resolved=contactId(contact?.chatId);
        if(contact?.numberExists!==true||!resolved)throw new Error('Invalid WhatsApp contact lookup');
        chatId=resolved;
      }catch(error){return failure(res,error);}
    }
    // WAHA replaces the entire set. Serialize local additions to the same chat.
    let archiving=false,other=false;
    const prior=pending.get(chatId)??Promise.resolve();
    const update=prior.catch(()=>{}).then(async()=>{
      const labels=await request();
      const target=labels.find(label=>String(label.id)===id);
      if(!target)throw Object.assign(new Error('Label no longer exists'),{status:404});
      if(!isBusinessLabel(target))
        throw Object.assign(new Error('Choose an active business label'),{status:422});
      const path=endpoint+'/chats/'+encodeURIComponent(chatId);
      const readIds=async()=>{
        const list=await request(path);
        if(!Array.isArray(list)||list.some(label=>label?.id==null))throw new Error('Invalid chat labels');
        return list.map(label=>String(label.id));
      };
      const ids=await readIds();
      if(ids.includes(id))return 'already_added';
      await request(path,'PUT',{labels:[...new Set([...ids,id])].map(id=>({id}))});
      archiving=archivesChat(target);
      other=!archiving;
      for(const wait of [0,250,750]){
        if(wait)await delay(wait);
        if((await readIds()).includes(id))return 'added';
      }
      const members=await request(endpoint+'/'+encodeURIComponent(id)+'/chats');
      if(Array.isArray(members)&&members.some(chat=>{
        const jid=typeof chat==='string'?chat:chat?.id??chat?.jid??chat?.JID;
        const value=typeof jid==='string'?jid:jid?._serialized||(jid?.user && jid.server?jid.user+'@'+jid.server:null);
        return contactId(value)===chatId;
      }))return 'added';
      throw Object.assign(new Error('WhatsApp has not confirmed this chat under the label. Refresh its members and retry if it is missing.'),{status:409});
    });
    pending.set(chatId,update);
    try{
      const status=await update;
      const archived=status==='added' && archiving?{archived:await archive(chatId)}:{};
      // Another label: the chat comes out of Archived.
      const back=status==='added' && other?await unarchive(chatId):null;
      res.json({labelId:id,chatId,status,...archived,...(back===null?{}:{unarchived:back})});
    }
    catch(error){failure(res,error);}
    finally{if(pending.get(chatId)===update)pending.delete(chatId);}
  });
  // The CRM board: move a customer between labels, or give them one more.
  // Body {contactId, add:[label IDs], remove:[label IDs]}. WAHA replaces a chat's
  // whole label set, so the set is read first and only the named labels change:
  // every other label the chat carries stays, including ones the caller cannot see.
  // - Added labels go on the customer's own chat (checked to exist on WhatsApp
  //   first, as above). Removed labels are taken off every chat ID known to be
  //   this customer (idsFor), since a label can sit on the linked-ID chat.
  // - Changes to one customer run one after another.
  // - Added labels go on the chat that carried a label being removed (a move), so the
  //   customer is moved within the same chat WhatsApp shows them under: today that is
  //   often their linked-ID (@lid) chat, and a label put on the phone's chat instead
  //   could be ignored by WhatsApp. With nothing removed, on the customer's own chat.
  // - Confirmed before answering: WhatsApp applies a label change a moment after it is
  //   accepted, so each changed chat's labels are read back (confirmWaits) until they
  //   show it. Unconfirmed: 409, and the board puts the card back and says so, instead
  //   of answering "done" and letting the card jump back on the next read.
  const readChat=async id=>{
    const list=await request(endpoint+'/chats/'+encodeURIComponent(id));
    if(!Array.isArray(list) || list.some(label=>label?.id==null))throw new Error('Invalid chat labels');
    return list.map(label=>String(label.id));
  };
  const labelList=value=>Array.isArray(value) && value.length<=20 && value.every(id=>typeof id==='string' && /^[A-Za-z0-9_-]{1,100}$/.test(id))?[...new Set(value)]:null;
  router.post('/chat-labels',async(req,res)=>{
    const chat=contactId(req.body?.contactId);
    const add=labelList(req.body?.add??[]),remove=labelList(req.body?.remove??[]);
    if(!chat || !add || !remove || (!add.length && !remove.length) || add.some(id=>remove.includes(id)))
      return res.status(400).json({error:'Send a customer and the labels to add or remove'});
    let target=chat;
    if(add.length && chat.endsWith('@c.us')){
      try{
        const contact=await request(base+'/api/contacts/check-exists?'+new URLSearchParams({phone:chat.split('@')[0],session}));
        if(contact?.numberExists===false)return res.status(422).json({error:'This number is not registered on WhatsApp'});
        const resolved=contactId(contact?.chatId);
        if(contact?.numberExists!==true || !resolved)throw new Error('Invalid WhatsApp contact lookup');
        target=resolved;
      }catch(error){return failure(res,error);}
    }
    const known=chat.endsWith('@c.us')?(idsFor?.(chat.split('@')[0])??[]):[];
    const ids=[...new Set([target,chat,...known.filter(id=>typeof id==='string' && /^\d{1,20}@(lid|c\.us)$/.test(id))])].slice(0,4);
    // The chat to archive: the one that was just given an archiving label it did not carry.
    // toUnarchive: the chat to bring back out: another label was put on, or the last archiving
    // label was taken off (and none put on).
    let toArchive=null,toUnarchive=null,sureUnarchive=false;
    const prior=pending.get(chat)??Promise.resolve();
    const update=prior.catch(()=>{}).then(async()=>{
      const labels=await request();
      // Every label of this number that archives (to tell whether one is left on the customer).
      const archiving=Array.isArray(labels)?labels.filter(archivesChat).map(row=>String(row.id)):[];
      for(const id of add){
        const label=labels.find(row=>String(row.id)===id);
        if(!label)throw Object.assign(new Error('Label no longer exists'),{status:404});
        if(!isBusinessLabel(label))throw Object.assign(new Error('Choose an active business label'),{status:422});
      }
      // Every chat ID of this customer, with the labels it carries now.
      const found=[];
      for(const id of ids){
        try{found.push({id,current:await readChat(id)});}
        catch(error){
          // Another ID of the same customer that WhatsApp has no chat for: nothing to change there.
          if(id!==target)continue;
          throw error;
        }
      }
      const holder=(remove.length && found.find(entry=>entry.current.some(label=>remove.includes(label)))?.id) || target;
      if(add.length && !found.some(entry=>entry.id===holder))throw Object.assign(new Error('This customer’s chat could not be read. Try again.'),{status:409});
      const written=[];
      let otherAdded=null,archivingRemoved=null,archivingLeft=false;
      for(const {id,current} of found){
        const next=current.filter(label=>!remove.includes(label));
        if(current.some(label=>remove.includes(label) && archiving.includes(label)))archivingRemoved??=id;
        if(id===holder)for(const label of add)if(!next.includes(label)){next.push(label);if(archiving.includes(label))toArchive=id;else otherAdded=id;}
        if(next.some(label=>archiving.includes(label)))archivingLeft=true;
        if(next.length===current.length && next.every(label=>current.includes(label)))continue;
        await request(endpoint+'/chats/'+encodeURIComponent(id),'PUT',{labels:next.map(label=>({id:label}))});
        written.push(id);
      }
      for(const id of written){
        let confirmed=false;
        for(const wait of confirmWaits){
          if(wait)await delay(wait);
          const now=await readChat(id).catch(()=>null);
          if(now && !now.some(label=>remove.includes(label)) && (id!==holder || add.every(label=>now.includes(label)))){confirmed=true;break;}
        }
        if(!confirmed)throw Object.assign(new Error('WhatsApp has not confirmed the label change yet. Check the board again in a moment.'),{status:409});
      }
      if(!toArchive){toUnarchive=otherAdded || (archivingLeft?null:archivingRemoved);sureUnarchive=!archivingLeft && !!archivingRemoved;}
      return written.length?'changed':'unchanged';
    });
    pending.set(chat,update);
    try{
      const status=await update;
      if(status==='changed')try{changed?.(chat,add,remove);}catch{ /* the board reads it again anyway */ }
      const archived=status==='changed' && toArchive?{archived:await archive(toArchive)}:{};
      const back=status==='changed' && toUnarchive?await unarchive(toUnarchive,ids,sureUnarchive):null;
      res.json({chatId:target,status,...archived,...(back===null?{}:{unarchived:back})});
    }
    catch(error){failure(res,error);}
    finally{if(pending.get(chat)===update)pending.delete(chat);}
  });
  return router;
}
