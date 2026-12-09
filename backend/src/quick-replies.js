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
//
// Media (9 December 2026): a reply may carry one photo or video (quick_reply_media,
// one row per reply, in the same namespace), inserted into the message box as an
// attachment with the text as its caption. Lists carry only {kind, mime, size,
// filename}; the bytes are read when someone picks the reply.
import crypto from 'node:crypto';
import express from 'express';
import { imageInfo } from './receipts.js';

export const QUICK_MAX=100;
export const SHORTCUT_MAX=25;
export const MESSAGE_MAX=2000;
export const IMAGE_MAX=5*1024*1024;
export const VIDEO_MAX=16*1024*1024;
export const MEDIA_TOTAL=200*1024*1024;   // per number
const MAX_SIDE=6000;
const fail=(status,message)=>Object.assign(Error(message),{status});
// Letters (any script), digits, _ and -; no spaces, so "/" + shortcut is one word.
const SHORTCUT=new RegExp('^[\\p{L}\\p{N}_-]{1,'+SHORTCUT_MAX+'}$','u');
export const validId=id=>typeof id==='string' && /^[a-f0-9]{16}$/.test(id);

// message may be empty when the reply has (or is about to get) a photo or video:
// body.withMedia, sent by the browser before it uploads the file.
function fields(body,hasMedia=false){
  const shortcut=typeof body?.shortcut==='string'?body.shortcut.trim().replace(/^\//,''):'';
  if(!SHORTCUT.test(shortcut))throw fail(400,'The shortcut is 1 to '+SHORTCUT_MAX+' letters, digits, _ or -, with no spaces.');
  const message=typeof body?.message==='string'?body.message.trim():'';
  if(!message && !hasMedia && body?.withMedia!==true)throw fail(400,'Write the message this shortcut inserts, or attach a photo or video.');
  if(message.length>MESSAGE_MAX)throw fail(400,'The message can be up to '+MESSAGE_MAX+' characters.');
  return {shortcut,message};
}
function parse(key,value){
  try{
    const row=JSON.parse(value);
    if(typeof row?.shortcut!=='string' || typeof row?.message!=='string')return null;
    return {id:key,shortcut:row.shortcut,message:row.message,media:null,by:typeof row.by==='string'?row.by:null,updatedAt:typeof row.updatedAt==='string'?row.updatedAt:null};
  }catch{return null;}
}
const byShortcut=(a,b)=>a.shortcut.localeCompare(b.shortcut,undefined,{sensitivity:'base'});

// The photo or video sent for a reply: {kind, mime, width?, height?}, or an error
// that says what is wrong. Recognised by its first bytes, never by the claimed type.
export function quickMedia(buf){
  if(!Buffer.isBuffer(buf) || buf.length<32)throw fail(400,'Attach a photo (JPEG, PNG, WebP or GIF) or an MP4 video.');
  const gif=/^GIF8[79]a$/.test(buf.toString('ascii',0,6));
  const image=gif?{mime:'image/gif',width:buf.readUInt16LE(6),height:buf.readUInt16LE(8)}:imageInfo(buf);
  if(image){
    if(buf.length>IMAGE_MAX)throw fail(413,'The photo is too large (at most 5 MB).');
    if(!(image.width>0 && image.height>0) || image.width>MAX_SIDE || image.height>MAX_SIDE)throw fail(400,'The photo is too large: at most '+MAX_SIDE+' pixels each way.');
    return {kind:'image',mime:image.mime};
  }
  // MP4: an "ftyp" box first, of any brand but QuickTime's, which WhatsApp does not play.
  if(buf.toString('ascii',4,8)==='ftyp' && buf.toString('ascii',8,12)!=='qt  '){
    if(buf.length>VIDEO_MAX)throw fail(413,'The video is too large (at most 16 MB).');
    return {kind:'video',mime:'video/mp4'};
  }
  throw fail(400,'Attach a photo (JPEG, PNG, WebP or GIF) or an MP4 video.');
}
// A file name to offer with the media: no folders, no control characters, at most 120.
export function mediaName(value,kind){
  let name='';
  try{name=decodeURIComponent(String(value??''));}catch{name='';}
  name=name.replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g,' ').replace(/\s+/g,' ').trim().slice(0,120);
  return name || (kind==='video'?'quick-reply.mp4':'quick-reply.jpg');
}
// The raw file as req.body, on the upload route only; refused before it is read in full when too large.
const raw=express.raw({type:()=>true,limit:VIDEO_MAX});
export function mediaBody(req,res,next){
  raw(req,res,err=>{
    if(!err)return next();
    res.status(err.status===413?413:400).json({error:err.status===413?'The file is too large (a photo up to 5 MB, a video up to 16 MB).':'The file could not be read.'});
  });
}
// The media rows of one number's quick replies (quick_reply_media).
export function quickMediaStore(db,namespace){
  return {
    list:()=>db.use(s=>s.all('SELECT reply_id AS id,kind,mime,size,filename FROM quick_reply_media WHERE namespace=?',[namespace])),
    get:id=>db.use(s=>s.get('SELECT reply_id AS id,kind,mime,size,filename,data,created_at AS createdAt FROM quick_reply_media WHERE namespace=? AND reply_id=?',[namespace,id])),
    total:except=>db.use(async s=>(await s.get('SELECT COALESCE(SUM(size),0) AS total FROM quick_reply_media WHERE namespace=? AND reply_id<>?',[namespace,except])).total),
    put:(id,row)=>db.use(s=>s.run(`INSERT INTO quick_reply_media(namespace,reply_id,kind,mime,size,filename,data,created_at) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(namespace,reply_id) DO UPDATE SET kind=excluded.kind,mime=excluded.mime,size=excluded.size,filename=excluded.filename,
      data=excluded.data,created_at=excluded.created_at`,[namespace,id,row.kind,row.mime,row.data.length,row.filename,row.data,new Date().toISOString()])),
    drop:id=>db.use(s=>s.run('DELETE FROM quick_reply_media WHERE namespace=? AND reply_id=?',[namespace,id]))
  };
}

// store: records(db, namespace) with entries(). media: quickMediaStore of the same
// namespace (optional, for tests of the text alone). clock: for tests.
export function quickReplies(store,{media=null,max=QUICK_MAX,mediaTotal=MEDIA_TOTAL,clock=Date.now}={}){
  // Changes run one after another, so two admins never save the same shortcut twice.
  let pending=Promise.resolve();
  const serial=fn=>{const next=pending.catch(()=>{}).then(fn);pending=next;return next;};
  async function list(){
    const [rows,files]=await Promise.all([store.entries(),media?media.list():[]]);
    const byId=new Map(files.map(file=>[file.id,{kind:file.kind,mime:file.mime,size:file.size,filename:file.filename}]));
    return rows.map(row=>parse(row.key,row.value)).filter(Boolean).map(row=>({...row,media:byId.get(row.id)??null})).sort(byShortcut);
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
      return {id,shortcut,message,by,updatedAt,media:null};
    }),
    update:(id,body,by)=>serial(async()=>{
      if(!validId(id))throw fail(404,'This quick reply no longer exists.');
      const rows=await list(),row=rows.find(row=>row.id===id);
      if(!row)throw fail(404,'This quick reply no longer exists.');
      const {shortcut,message}=fields(body,!!row.media);
      if(taken(rows,shortcut,id))throw fail(409,'/'+shortcut+' is already used on this number.');
      const updatedAt=new Date(clock()).toISOString();
      await store.put(id,JSON.stringify({shortcut,message,by,updatedAt}));
      return {id,shortcut,message,by,updatedAt,media:row.media};
    }),
    remove:id=>serial(async()=>{
      if(!validId(id) || !(await store.get(id)))throw fail(404,'This quick reply no longer exists.');
      await store.drop(id);
      await media?.drop(id);
    }),
    // The reply's photo or video: {kind, mime, size, filename, data}, or null.
    media:async id=>validId(id) && media?(await media.get(id))??null:null,
    // Attach (or replace) the reply's photo or video. buf: the raw file.
    attach:(id,buf,filename)=>serial(async()=>{
      if(!validId(id) || !(await store.get(id)) || !media)throw fail(404,'This quick reply no longer exists.');
      const info=quickMedia(buf);
      if(await media.total(id)+buf.length>mediaTotal)throw fail(409,'This number’s quick replies hold '+Math.round(mediaTotal/1048576)+' MB of photos and videos, the most they can. Remove one first.');
      await media.put(id,{...info,data:buf,filename:mediaName(filename,info.kind)});
      const row=JSON.parse(await store.get(id));
      await store.put(id,JSON.stringify({...row,updatedAt:new Date(clock()).toISOString()}));
      return (await list()).find(row=>row.id===id);
    }),
    // Take the photo or video away. A reply left with no text cannot stay empty.
    detach:id=>serial(async()=>{
      if(!validId(id) || !(await store.get(id)))throw fail(404,'This quick reply no longer exists.');
      const row=JSON.parse(await store.get(id));
      if(!String(row?.message??'').trim())throw fail(409,'This quick reply has no text. Add a message before removing its photo or video, or delete the reply.');
      await media?.drop(id);
      await store.put(id,JSON.stringify({...row,updatedAt:new Date(clock()).toISOString()}));
      return (await list()).find(row=>row.id===id);
    })
  };
}
