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
// Media (9 December 2026): a reply may carry photos and videos, up to MEDIA_PER_REPLY, in
// the order they were added (quick_reply_media, one row per file, in the same namespace).
// Picking the reply adds them all to the message box as attachments, the text as the first
// one's caption. Lists carry `files` [{id, kind, mime, size, filename}] and, for clients
// written for one file (the mobile app before this), `media`: the first of them or null.
// The bytes are read only when someone picks the reply.
import crypto from 'node:crypto';
import express from 'express';
import { imageInfo } from './receipts.js';

export const QUICK_MAX=100;
export const SHORTCUT_MAX=25;
export const MESSAGE_MAX=2000;
export const IMAGE_MAX=5*1024*1024;
export const VIDEO_MAX=16*1024*1024;
export const MEDIA_TOTAL=200*1024*1024;   // per number
export const MEDIA_PER_REPLY=10;   // as many as the chat takes in one drop or paste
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
// The media rows of one number's quick replies (quick_reply_media). Every query names the
// namespace and reply, so each is a range of the primary key; listing never reads `data`.
const FILE_COLUMNS='reply_id AS replyId,file_id AS id,position,kind,mime,size,filename';
export function quickMediaStore(db,namespace){
  return {
    list:()=>db.use(s=>s.all('SELECT '+FILE_COLUMNS+' FROM quick_reply_media WHERE namespace=? ORDER BY reply_id,position,file_id',[namespace])),
    files:replyId=>db.use(s=>s.all('SELECT '+FILE_COLUMNS+' FROM quick_reply_media WHERE namespace=? AND reply_id=? ORDER BY position,file_id',[namespace,replyId])),
    // One file with its bytes; without fileId, the reply's first.
    get:(replyId,fileId)=>db.use(s=>fileId
      ?s.get('SELECT '+FILE_COLUMNS+',data FROM quick_reply_media WHERE namespace=? AND reply_id=? AND file_id=?',[namespace,replyId,fileId])
      :s.get('SELECT '+FILE_COLUMNS+',data FROM quick_reply_media WHERE namespace=? AND reply_id=? ORDER BY position,file_id LIMIT 1',[namespace,replyId])),
    // Bytes held by the number's replies, leaving out one reply's (when it is being replaced).
    total:except=>db.use(async s=>(await s.get('SELECT COALESCE(SUM(size),0) AS total FROM quick_reply_media WHERE namespace=? AND reply_id<>?',[namespace,except??''])).total),
    add:(replyId,row)=>db.use(s=>s.run(`INSERT INTO quick_reply_media(namespace,reply_id,file_id,position,kind,mime,size,filename,created_at,data)
      VALUES(?,?,?,(SELECT COALESCE(MAX(position)+1,0) FROM quick_reply_media WHERE namespace=? AND reply_id=?),?,?,?,?,?,?)`,
      [namespace,replyId,row.id,namespace,replyId,row.kind,row.mime,row.data.length,row.filename,new Date().toISOString(),row.data])),
    dropFile:(replyId,fileId)=>db.use(async s=>(await s.run('DELETE FROM quick_reply_media WHERE namespace=? AND reply_id=? AND file_id=?',[namespace,replyId,fileId])).changes),
    drop:replyId=>db.use(s=>s.run('DELETE FROM quick_reply_media WHERE namespace=? AND reply_id=?',[namespace,replyId]))
  };
}
const about=file=>({id:file.id,kind:file.kind,mime:file.mime,size:file.size,filename:file.filename});
const first=files=>files.length?{kind:files[0].kind,mime:files[0].mime,size:files[0].size,filename:files[0].filename}:null;

// store: records(db, namespace) with entries(). media: quickMediaStore of the same
// namespace (optional, for tests of the text alone). clock: for tests.
export function quickReplies(store,{media=null,max=QUICK_MAX,mediaTotal=MEDIA_TOTAL,perReply=MEDIA_PER_REPLY,clock=Date.now}={}){
  // Changes run one after another, so two admins never save the same shortcut twice.
  let pending=Promise.resolve();
  const serial=fn=>{const next=pending.catch(()=>{}).then(fn);pending=next;return next;};
  async function list(){
    const [rows,files]=await Promise.all([store.entries(),media?media.list():[]]);
    const byId=new Map();
    for(const file of files){if(!byId.has(file.replyId))byId.set(file.replyId,[]);byId.get(file.replyId).push(about(file));}
    return rows.map(row=>parse(row.key,row.value)).filter(Boolean).map(row=>{
      const own=byId.get(row.id)??[];
      return {...row,media:first(own),files:own};
    }).sort(byShortcut);
  }
  const taken=(rows,shortcut,except)=>rows.some(row=>row.id!==except && row.shortcut.toLowerCase()===shortcut.toLowerCase());
  const gone=()=>fail(404,'This quick reply no longer exists.');
  const full=()=>fail(409,'This number’s quick replies hold '+Math.round(mediaTotal/1048576)+' MB of photos and videos, the most they can. Remove one first.');
  async function touch(id){
    const row=JSON.parse(await store.get(id));
    await store.put(id,JSON.stringify({...row,updatedAt:new Date(clock()).toISOString()}));
    return (await list()).find(row=>row.id===id);
  }
  // The reply's text, or a 404 when the reply is gone (or the ID is malformed).
  async function textOf(id){
    if(!validId(id))throw gone();
    const value=await store.get(id);
    if(!value)throw gone();
    return String(JSON.parse(value)?.message??'').trim();
  }
  const noText=()=>fail(409,'This quick reply has no text. Add a message before removing its last photo or video, or delete the reply.');
  return {
    list,
    add:(body,by)=>serial(async()=>{
      const {shortcut,message}=fields(body),rows=await list();
      if(rows.length>=max)throw fail(409,'This number has '+max+' quick replies, the most it can hold. Delete one first.');
      if(taken(rows,shortcut))throw fail(409,'/'+shortcut+' is already used on this number.');
      const id=crypto.randomBytes(8).toString('hex'),updatedAt=new Date(clock()).toISOString();
      await store.put(id,JSON.stringify({shortcut,message,by,updatedAt}));
      return {id,shortcut,message,by,updatedAt,media:null,files:[]};
    }),
    update:(id,body,by)=>serial(async()=>{
      if(!validId(id))throw gone();
      const rows=await list(),row=rows.find(row=>row.id===id);
      if(!row)throw gone();
      const {shortcut,message}=fields(body,row.files.length>0);
      if(taken(rows,shortcut,id))throw fail(409,'/'+shortcut+' is already used on this number.');
      const updatedAt=new Date(clock()).toISOString();
      await store.put(id,JSON.stringify({shortcut,message,by,updatedAt}));
      return {id,shortcut,message,by,updatedAt,media:row.media,files:row.files};
    }),
    remove:id=>serial(async()=>{
      if(!validId(id) || !(await store.get(id)))throw gone();
      await store.drop(id);
      await media?.drop(id);
    }),
    // One photo or video of the reply with its bytes: {id, kind, mime, size, filename, data},
    // or null. Without fileId, the first.
    media:async(id,fileId)=>{
      if(!validId(id) || !media || (fileId!==undefined && !validId(fileId)))return null;
      return (await media.get(id,fileId))??null;
    },
    // Add a photo or video after the reply's others. buf: the raw file.
    addFile:(id,buf,filename)=>serial(async()=>{
      await textOf(id);
      if(!media)throw gone();
      const info=quickMedia(buf);
      if((await media.files(id)).length>=perReply)throw fail(409,'A quick reply can hold '+perReply+' photos and videos. Remove one first.');
      if(await media.total()+buf.length>mediaTotal)throw full();
      await media.add(id,{...info,id:crypto.randomBytes(8).toString('hex'),data:buf,filename:mediaName(filename,info.kind)});
      return touch(id);
    }),
    // Replace all of the reply's photos and videos with this one (the single-file route).
    attach:(id,buf,filename)=>serial(async()=>{
      await textOf(id);
      if(!media)throw gone();
      const info=quickMedia(buf);
      if(await media.total(id)+buf.length>mediaTotal)throw full();
      await media.drop(id);
      await media.add(id,{...info,id:crypto.randomBytes(8).toString('hex'),data:buf,filename:mediaName(filename,info.kind)});
      return touch(id);
    }),
    // Take one photo or video away. A reply with no text keeps at least one.
    removeFile:(id,fileId)=>serial(async()=>{
      const text=await textOf(id);
      if(!media || !validId(fileId))throw fail(404,'This photo or video is no longer on the quick reply.');
      const files=await media.files(id);
      if(!files.some(file=>file.id===fileId))throw fail(404,'This photo or video is no longer on the quick reply.');
      if(!text && files.length===1)throw noText();
      await media.dropFile(id,fileId);
      return touch(id);
    }),
    // Take every photo and video away. A reply left with no text cannot stay empty.
    detach:id=>serial(async()=>{
      if(!(await textOf(id)))throw noText();
      await media?.drop(id);
      return touch(id);
    })
  };
}
