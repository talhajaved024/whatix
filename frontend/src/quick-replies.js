import {useCallback,useEffect,useState} from 'react';
import {authorizedFetch,onAuthChange} from './auth.js';
import {SESSION,onInboxChange} from './inbox.js';

// Quick replies of the open WhatsApp number (server: quick-replies.js), shown when
// "/" is typed in the chat. WAHA cannot read the ones saved in the WhatsApp Business
// app, so Whatix keeps its own list per number; admins manage it.
// The list is read when first needed and kept for this tab for a minute per number
// (wiped at sign-out). A change made here rereads it at once (QUICK_CHANGED).
// /api/quick-replies is a per-number route: authorizedFetch sends it to the open inbox.
//
// A reply may carry photos and videos (9 December 2026; several since schema 26, at most
// QUICK_MEDIA_MAX, in order): `files` [{id, kind, mime, size, filename}] in the list, each
// one's bytes at /api/quick-replies/:id/media/:fileId. Picking such a reply fetches them
// (quickMediaFile) and adds them to the message being written; the text is the first one's caption.
// A server from before schema 26 sends only `media` (one file, no ID): read as one file.
const FRESH=60000;
const cache=new Map();   // session -> {at, replies}
export const QUICK_CHANGED='whatix:quick-replies-changed';
const OFFLINE='Could not reach the server. Check your connection and try again.';

// What the server accepts for a reply's photo or video (backend quick-replies.js).
export const QUICK_MEDIA={
  image:{types:['image/jpeg','image/png','image/webp','image/gif'],max:5*1024*1024,noun:'photo'},
  video:{types:['video/mp4'],max:16*1024*1024,noun:'video'}
};
export const QUICK_MEDIA_MAX=10;   // per reply, as the server allows
export const QUICK_MEDIA_ACCEPT=[...QUICK_MEDIA.image.types,...QUICK_MEDIA.video.types].join(',');
const MAX_SIDE=6000;
const kindOf=type=>QUICK_MEDIA.image.types.includes(type)?'image':QUICK_MEDIA.video.types.includes(type)?'video':null;
export const sizeText=bytes=>bytes>=1048576?(bytes/1048576).toFixed(1)+' MB':Math.max(1,Math.round(bytes/1024))+' KB';
// A file name fit to show and to send: no folders, no control characters, at most 120 characters.
const cleanName=(value,kind)=>(typeof value==='string'?value:'').replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g,' ').replace(/\s+/g,' ').trim().slice(0,120)
  || (kind==='video'?'quick-reply.mp4':'quick-reply.jpg');
// Only well-formed media details are used; anything else reads as "no media".
function tidyMedia(media){
  if(!media || typeof media!=='object')return null;
  const kind=media.kind==='image' || media.kind==='video'?media.kind:null;
  if(!kind || !QUICK_MEDIA[kind].types.includes(media.mime))return null;
  const size=Number(media.size);
  if(!Number.isSafeInteger(size) || size<=0 || size>QUICK_MEDIA[kind].max)return null;
  const id=typeof media.id==='string' && /^[a-f0-9]{16}$/.test(media.id)?media.id:null;
  return {id,kind,mime:media.mime,size,filename:cleanName(media.filename,kind)};
}
function tidyFiles(row){
  const files=Array.isArray(row.files)?row.files.map(tidyMedia).filter(file=>file?.id).slice(0,QUICK_MEDIA_MAX):null;
  if(files)return files;
  const one=tidyMedia(row.media);
  return one?[one]:[];
}
const tidyReply=row=>row && typeof row.id==='string' && /^[A-Za-z0-9_-]{1,64}$/.test(row.id) && typeof row.shortcut==='string' && typeof row.message==='string'
  ?(({media,...rest})=>({...rest,files:tidyFiles(row)}))(row):null;
// "2 photos and a video", for lists, notes and screen readers.
export function filesText(files){
  const count=kind=>files.filter(file=>file.kind===kind).length,photos=count('image'),videos=count('video');
  const part=(n,noun)=>n?(n===1?'a '+noun:n+' '+noun+'s'):'';
  return [part(photos,'photo'),part(videos,'video')].filter(Boolean).join(' and ');
}

// The fetched photos and videos of picked replies, kept a few minutes in this tab so picking
// the same reply again costs nothing: number|id|size|name -> {at, file}. At most MEDIA_BUDGET
// bytes, oldest first out. Dropped when the open number changes and at sign-out.
const MEDIA_FRESH=5*60000,MEDIA_BUDGET=40*1024*1024;
const media=new Map();
let mediaGeneration=0;
function dropMedia(){media.clear();mediaGeneration++;}
onAuthChange(signedIn=>{if(!signedIn){cache.clear();dropMedia();}});
onInboxChange(dropMedia);
function keepMedia(key,file){
  media.delete(key);media.set(key,{at:Date.now(),file});
  let total=0;
  for(const entry of media.values())total+=entry.file.size;
  for(const [old,entry] of media){
    if(total<=MEDIA_BUDGET || old===key)break;
    media.delete(old);total-=entry.file.size;
  }
}

async function call(path='',{method='GET',body,raw}={}){
  let response;
  const payload=raw?{headers:{'Content-Type':raw.type,'X-File-Name':encodeURIComponent(raw.name)},body:raw}
    :body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)};
  try{response=await authorizedFetch('/api/quick-replies'+path,{method,cache:'no-store',...payload});}
  catch{throw new Error(OFFLINE);}
  if(response.status===204)return null;
  const data=await response.json().catch(()=>null);
  if(!response.ok)throw Object.assign(new Error(typeof data?.error==='string'?data.error
    :response.status===413?'The file is too large (a photo up to 5 MB, a video up to 16 MB).'
    :'Something went wrong (HTTP '+response.status+').'),{status:response.status});
  return data;
}
const changed=session=>{cache.delete(session);window.dispatchEvent(new CustomEvent(QUICK_CHANGED,{detail:{session}}));};
const replyPath=id=>'/'+encodeURIComponent(id);
// Admins only (the server refuses everyone else). body: {shortcut, message, withMedia?}; withMedia
// lets the message be empty for a reply whose photo or video is uploaded next.
export const quickApi={
  add:async(session,body)=>{const saved=await call('',{method:'POST',body});changed(session);return tidyReply(saved);},
  update:async(session,id,body)=>{const saved=await call(replyPath(id),{method:'PUT',body});changed(session);return tidyReply(saved);},
  remove:async(session,id)=>{await call(replyPath(id),{method:'DELETE'});changed(session);},
  // One more photo or video, as the raw file, after the reply's others. `quiet` leaves the
  // reread to the caller (several uploads in a row announce once, with changed()).
  addFile:async(session,id,file,{quiet=false}={})=>{const saved=await call(replyPath(id)+'/media',{method:'POST',raw:file});if(!quiet)changed(session);return tidyReply(saved);},
  removeFile:async(session,id,fileId,{quiet=false}={})=>{const saved=await call(replyPath(id)+'/media/'+encodeURIComponent(fileId),{method:'DELETE'});if(!quiet)changed(session);return tidyReply(saved);},
  changed
};

// Checks a file chosen for a reply before it is sent: '' when fine, otherwise what is wrong.
export async function quickFileProblem(file){
  if(!file)return 'Choose a photo or a video.';
  if(file.type==='video/quicktime' || /\.mov$/i.test(file.name||''))return 'QuickTime (.mov) videos cannot be used. Convert it to MP4 first.';
  const kind=kindOf(file.type);
  if(!kind)return 'Choose a photo (JPEG, PNG, WebP or GIF) or an MP4 video.';
  if(!file.size)return 'This file is empty.';
  const {max,noun}=QUICK_MEDIA[kind];
  if(file.size>max)return 'The '+noun+' is '+sizeText(file.size)+'; a '+noun+' can be at most '+sizeText(max)+'.';
  if(kind==='image' && typeof createImageBitmap==='function'){
    let bitmap=null;
    try{bitmap=await createImageBitmap(file);}catch{return 'This photo cannot be read. Choose another one.';}
    const {width,height}=bitmap;
    bitmap.close?.();
    if(width>MAX_SIDE || height>MAX_SIDE)return 'The photo is '+width+' × '+height+' pixels; at most '+MAX_SIDE+' each way.';
  }
  return '';
}

// One photo or video of a reply (`about`, one of its files) as a File (its name and type), for
// the message being written. Read through the open number's route, exactly as the list is.
// session: the number the reply belongs to; an answer arriving after the number changed is dropped.
export async function quickMediaFile(session,replyId,about,{signal}={}){
  if(!about)throw new Error('This quick reply has no photo or video.');
  const key=session+'|'+replyId+'|'+(about.id||'')+'|'+about.size+'|'+about.filename;
  const known=media.get(key);
  if(known && Date.now()-known.at<MEDIA_FRESH)return known.file;
  if(known)media.delete(key);
  if(session!==SESSION)throw new Error('Another WhatsApp number is open now.');
  const generation=mediaGeneration;
  let response;
  try{response=await authorizedFetch('/api/quick-replies'+replyPath(replyId)+'/media'+(about.id?'/'+about.id:''),{cache:'no-store',signal});}
  catch(err){if(signal?.aborted)throw err;throw new Error(OFFLINE);}
  if(!response.ok){
    const data=await response.json().catch(()=>null);
    throw new Error(typeof data?.error==='string'?data.error:'The '+QUICK_MEDIA[about.kind].noun+' could not be loaded (HTTP '+response.status+').');
  }
  const type=(response.headers.get('Content-Type')||'').split(';')[0].trim().toLowerCase();
  const blob=await response.blob();
  if(generation!==mediaGeneration || session!==SESSION)throw new Error('Another WhatsApp number is open now.');
  // Only what the reply says it is: a photo stays a photo, a video a video, within the limits.
  if(kindOf(type)!==about.kind || !blob.size || blob.size>QUICK_MEDIA[about.kind].max)throw new Error('The '+QUICK_MEDIA[about.kind].noun+' of this quick reply could not be used.');
  const file=new File([blob],about.filename,{type,lastModified:Date.now()});
  keepMedia(key,file);
  return file;
}

// {replies (null until read), error, load(force)}. Nothing is read until load() is called.
export function useQuickReplies(session){
  const [replies,setReplies]=useState(()=>cache.get(session)?.replies??null);
  const [error,setError]=useState('');
  const load=useCallback(async(force=false)=>{
    const known=cache.get(session);
    if(!force && known && Date.now()-known.at<FRESH){setReplies(known.replies);return;}
    try{
      const body=await call();
      const list=Array.isArray(body?.replies)?body.replies.map(tidyReply).filter(Boolean):[];
      cache.set(session,{at:Date.now(),replies:list});
      setReplies(list);setError('');
    }catch(err){setError(err.message);setReplies(previous=>previous??[]);}
  },[session]);
  useEffect(()=>{
    setReplies(cache.get(session)?.replies??null);
    const reread=event=>{if(event.detail?.session===session)load(true);};
    window.addEventListener(QUICK_CHANGED,reread);
    return ()=>window.removeEventListener(QUICK_CHANGED,reread);
  },[session,load]);
  return {replies,error,load};
}
// The replies matching what follows "/": shortcuts that start with it first, then
// those containing it, then those whose message contains it.
export function matchReplies(replies,query,limit=50){
  const q=query.toLowerCase(),score=reply=>{
    const shortcut=reply.shortcut.toLowerCase();
    return shortcut.startsWith(q)?0:shortcut.includes(q)?1:reply.message.toLowerCase().includes(q)?2:3;
  };
  return (replies??[]).map(reply=>[score(reply),reply]).filter(([rank])=>rank<3)
    .sort((a,b)=>a[0]-b[0] || a[1].shortcut.localeCompare(b[1].shortcut)).slice(0,limit).map(([,reply])=>reply);
}
