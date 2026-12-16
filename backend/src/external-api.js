// Sending API for another application (16 December 2026).
//
// Another system sends WhatsApp messages through ONE number, the WAHA session named in
// EXTERNAL_API_SESSION (for the client: "Hope_club_ads"), with an API key instead of a
// Whatix sign-in. It can send a text, or up to 10 attachments (PDF documents, photos,
// MP4 videos) to one person per request, with a caption. Nothing else of Whatix is
// reachable with the key: no chats, contacts, other numbers, files or settings.
//
// Security, in the order a request meets it:
//   1. Off unless configured: with no session or no key hash, every path answers 404.
//   2. Server-to-server only: a request carrying an Origin header (a browser) gets 403.
//   3. Optional address allowlist (EXTERNAL_API_ALLOWED_IPS, addresses or CIDR ranges).
//   4. Failed keys are limited per network (an IPv6 host's whole /64): 20 in 15 minutes.
//   5. The key ("wxk_" + 32 random bytes) is only ever kept as its SHA-256 digest
//      (EXTERNAL_API_KEY_SHA256, several for rotation) and compared in constant time,
//      against every stored digest. It is read from the Authorization header only, never
//      from a query string, and never logged; logs and records name a key by the first
//      12 hex digits of its digest.
//   6. Only then is the body read (up to 50 MB of JSON); before, nothing large is parsed.
//   7. Strict input: unknown fields are refused; the recipient must be one phone number
//      (no groups, channels or linked IDs); files are base64 only, so the server never
//      downloads anything from an address it is given. Each file's bytes must match its
//      type (JPEG, PNG or WebP photos, MP4 videos, PDF documents), within size limits.
//   8. Every send needs an Idempotency-Key: the same key and body replays the first
//      answer instead of sending again, so a retry after a timeout never double-sends.
//   9. Limits that protect the number from being banned for bulk messaging: requests per
//      minute, distinct people per 24 hours and messages per person per 24 hours, for
//      the number as a whole. Sends are made one request at a time.
//  10. The number must be connected, and, with EXTERNAL_API_PHONE set, still paired to
//      that phone: a session re-paired to another phone sends nothing.
//  11. Answers carry no internals: no WAHA errors, session names, phones or file data.
// Records (external_api_requests) keep who was sent what kind of message, never the files
// or texts, for 30 days; they are erased with the number (number isolation).
import crypto from 'node:crypto';
import {BlockList,isIPv4,isIPv6} from 'node:net';
import express from 'express';
import {windowLimiter} from './rate-limits.js';
import {failureLimiter,networkOf} from './login-trust.js';
import {validMessageId} from './sent-messages.js';

// The table, external_api_requests, is schema version 28 (sqlite.js externalApiSchema).

export const KEY_PATTERN=/^wxk_[A-Za-z0-9_-]{43}$/;
export const hashApiKey=key=>crypto.createHash('sha256').update(key,'utf8').digest('hex');
export function generateApiKey(){
  const key='wxk_'+crypto.randomBytes(32).toString('base64url');
  return {key,hash:hashApiKey(key)};
}

const DAY=24*60*60*1000, KEEP=30*DAY;
export const MAX_ATTACHMENTS=10, MAX_TEXT=4096, MAX_CAPTION=1024;
const MB=1024*1024;
export const LIMITS={image:5*MB,video:16*MB,document:30*MB,total:37*MB};
const TYPES={
  image:{'image/jpeg':'jpg','image/png':'png','image/webp':'webp'},
  video:{'video/mp4':'mp4'},
  document:{'application/pdf':'pdf'},
};
const ROUTES={text:'sendText',image:'sendImage',video:'sendVideo',document:'sendFile'};
const base64=/^[A-Za-z0-9+/]+={0,2}$/;
const idempotencyPattern=/^[A-Za-z0-9_.:-]{8,100}$/;

function intSetting(env,name,fallback,min,max,problems){
  const raw=env[name];
  if(raw===undefined || raw==='')return fallback;
  const value=Number(raw);
  if(!Number.isInteger(value) || value<min || value>max){problems.push(name+' must be a whole number from '+min+' to '+max);return fallback;}
  return value;
}

// Reads the settings. Anything wrong turns the API off (enabled:false) and lists why,
// so a mistake never leaves it running half-protected.
export function externalApiConfig(env=process.env){
  const session=(env.EXTERNAL_API_SESSION||'').trim();
  if(!session)return {enabled:false,problems:[]};
  const problems=[];
  if(!/^[A-Za-z0-9_-]{1,64}$/.test(session))problems.push('EXTERNAL_API_SESSION is not a valid WhatsApp session name');
  const hashes=String(env.EXTERNAL_API_KEY_SHA256||'').split(',').map(value=>value.trim().toLowerCase()).filter(Boolean);
  if(!hashes.length)problems.push('EXTERNAL_API_KEY_SHA256 is empty: create a key with "npm run api-key"');
  else if(hashes.length>5)problems.push('EXTERNAL_API_KEY_SHA256 may hold at most 5 keys');
  else if(!hashes.every(hash=>/^[0-9a-f]{64}$/.test(hash)))problems.push('EXTERNAL_API_KEY_SHA256 must hold SHA-256 digests (64 hex digits), never the key itself');
  const phone=String(env.EXTERNAL_API_PHONE||'').trim();
  if(phone && !/^\d{8,15}$/.test(phone))problems.push('EXTERNAL_API_PHONE must be the number\'s digits with country code, e.g. 923001234567');
  let allow=null;
  const ranges=String(env.EXTERNAL_API_ALLOWED_IPS||'').split(',').map(value=>value.trim()).filter(Boolean);
  if(ranges.length){
    allow=new BlockList();
    for(const range of ranges){
      const [address,bits,extra]=range.split('/');
      const type=isIPv4(address)?'ipv4':isIPv6(address)?'ipv6':null;
      const prefix=bits===undefined?null:Number(bits);
      if(!type || extra!==undefined || (prefix!==null && (!Number.isInteger(prefix) || prefix<0 || prefix>(type==='ipv4'?32:128)))){
        problems.push('EXTERNAL_API_ALLOWED_IPS has an invalid entry: '+range.slice(0,60));continue;
      }
      if(prefix===null)allow.addAddress(address,type);else allow.addSubnet(address,prefix,type);
    }
  }
  const dailyLimit=intSetting(env,'EXTERNAL_API_DAILY_LIMIT',100,1,1000,problems);
  const perMinute=intSetting(env,'EXTERNAL_API_PER_MINUTE',20,1,120,problems);
  const perRecipient=intSetting(env,'EXTERNAL_API_PER_RECIPIENT_DAILY',5,1,50,problems);
  if(problems.length)return {enabled:false,problems};
  return {enabled:true,problems,session,keys:hashes.map(hash=>Buffer.from(hash,'hex')),phone,allow,dailyLimit,perMinute,perRecipient};
}

const plain=value=>!!value && typeof value==='object' && !Array.isArray(value);
const bad=error=>({status:400,error});
const cleanName=(name,ext)=>{
  let text=String(name??'').normalize('NFC').replace(/[\u0000-\u001f\u007f]/g,'').replace(/[^\p{L}\p{N} ._()-]/gu,'_').replace(/\s+/g,' ').trim();
  text=text.replace(/^\.+/,'').slice(0,100).trim();
  if(!text)text='file';
  return text.toLowerCase().endsWith('.'+ext)?text:text+'.'+ext;
};
// The file's own bytes must say what its type says.
function matches(type,mime,bytes){
  const at=(offset,text)=>bytes.length>=offset+text.length && bytes.toString('latin1',offset,offset+text.length)===text;
  if(mime==='image/jpeg')return bytes.length>3 && bytes[0]===0xff && bytes[1]===0xd8 && bytes[2]===0xff;
  if(mime==='image/png')return at(0,'\x89PNG\r\n\x1a\n');
  if(mime==='image/webp')return at(0,'RIFF') && at(8,'WEBP');
  if(mime==='video/mp4')return at(4,'ftyp');
  if(mime==='application/pdf')return bytes.subarray(0,1024).includes('%PDF-');
  return false;
}

// The request body → {to, parts, digest} or {status, error}.
export function readMessage(body){
  if(!plain(body))return bad('The body must be a JSON object.');
  for(const key of Object.keys(body))if(!['to','text','attachments'].includes(key))return bad('Unknown field "'+key.slice(0,40).replace(/[^\w-]/g,'?')+'".');
  if(typeof body.to!=='string')return bad('"to" is required: the recipient\'s phone number with country code.');
  const to=body.to.replace(/[\s-]/g,'').replace(/^\+/,'');
  if(!/^[1-9]\d{7,14}$/.test(to))return bad('"to" must be one phone number with country code, digits only, e.g. "923001234567".');
  const text=body.text===undefined || body.text===null?'':body.text;
  if(typeof text!=='string' || text.length>MAX_TEXT)return bad('"text" must be a string of at most '+MAX_TEXT+' characters.');
  const attachments=body.attachments===undefined || body.attachments===null?[]:body.attachments;
  if(!Array.isArray(attachments) || attachments.length>MAX_ATTACHMENTS)return bad('"attachments" must be a list of at most '+MAX_ATTACHMENTS+' files.');
  if(!attachments.length && !text.trim())return bad('Send "text", "attachments", or both.');
  if(attachments.length && text.length>MAX_CAPTION)return bad('With attachments, "text" is the first file\'s caption: at most '+MAX_CAPTION+' characters.');
  const parts=[], summary=[];
  let total=0;
  for(const [index,file] of attachments.entries()){
    const where='attachments['+index+']';
    if(!plain(file))return bad(where+' must be an object.');
    for(const key of Object.keys(file))if(!['type','mimetype','data','filename','caption','convert'].includes(key))
      return bad(where+' has an unknown field "'+key.slice(0,40).replace(/[^\w-]/g,'?')+'".');
    const types=TYPES[file.type];
    if(!types)return bad(where+'.type must be "image", "video" or "document".');
    if(typeof file.mimetype!=='string' || !types[file.mimetype.toLowerCase()])
      return bad(where+'.mimetype must be one of: '+Object.keys(types).join(', ')+'.');
    const mime=file.mimetype.toLowerCase();
    if(typeof file.data!=='string' || !file.data.length || file.data.length%4 || !base64.test(file.data))
      return bad(where+'.data must be the file as standard base64, without line breaks or a "data:" prefix.');
    const size=file.data.length/4*3-(file.data.endsWith('==')?2:file.data.endsWith('=')?1:0);
    if(size>LIMITS[file.type])return {status:413,error:where+' is larger than '+LIMITS[file.type]/MB+' MB.'};
    total+=size;
    if(total>LIMITS.total)return {status:413,error:'All attachments together may be at most '+LIMITS.total/MB+' MB.'};
    // Only the start is decoded to check the type; the data is passed on as given.
    const head=Buffer.from(file.data.slice(0,1368),'base64');
    if(!matches(file.type,mime,head))return bad(where+'.data is not a valid '+mime+' file.');
    if(file.filename!==undefined && (typeof file.filename!=='string' || file.filename.length>200))return bad(where+'.filename must be a string of at most 200 characters.');
    if(file.caption!==undefined && (typeof file.caption!=='string' || file.caption.length>MAX_CAPTION))
      return bad(where+'.caption must be a string of at most '+MAX_CAPTION+' characters.');
    if(index===0 && text && file.caption)return bad('Give the first file\'s caption either as "text" or as attachments[0].caption, not both.');
    if(file.convert!==undefined && (file.type!=='video' || typeof file.convert!=='boolean'))return bad(where+'.convert is only for videos, true or false.');
    const caption=(index===0 && text) || file.caption || '';
    const filename=cleanName(file.filename || (file.type==='document'?'document':file.type),types[mime]);
    parts.push({type:file.type,mimetype:mime,filename,data:file.data,caption,convert:file.convert===true});
    summary.push({type:file.type,mimetype:mime,filename,caption,convert:file.convert===true,sha256:crypto.createHash('sha256').update(file.data).digest('hex')});
  }
  if(!attachments.length)parts.push({type:'text',text});
  const digest=crypto.createHash('sha256').update(JSON.stringify({to,text:attachments.length?'':text,summary})).digest('hex');
  return {to,parts,digest};
}

// WAHA send for one part: the body is built here, field by field (nothing of the
// request is passed through as is).
export function wahaSender({base,headers}){
  return async(route,body)=>{
    const response=await fetch(base+'/api/'+route,{method:'POST',headers:{...headers(),'Content-Type':'application/json'},redirect:'error',
      signal:AbortSignal.timeout(route==='sendVideo'?300000:120000),body:JSON.stringify(body)});
    if(!response.ok){await response.body?.cancel();return {ok:false,status:response.status};}
    const receipt=await response.json().catch(()=>null);
    const id=typeof receipt?.id==='string'?receipt.id:receipt?.id?._serialized;
    return {ok:true,...(validMessageId(id)?{messageId:id}:{})};
  };
}

// db: the Whatix database; phoneOf(session): the phone the session is paired to, or
// null when it is not connected; send(route, body): one WAHA send (wahaSender).
export function externalApi({db,config,phoneOf,send,now=()=>Date.now(),partGap=()=>800+crypto.randomInt(1201),log=console}){
  const failures=failureLimiter({limit:20,windowMs:15*60*1000,now});
  const minute=windowLimiter({limit:config.enabled?config.perMinute:1,windowMs:60000});
  const parse=express.json({limit:'50mb',strict:true,type:()=>true});
  // Memory: a send carries up to 50 MB. At most MAX_BODIES are read or held at once, and
  // at most MAX_WAITING wait their turn, so the API can never hold more than a few hundred MB.
  const MAX_BODIES=4, MAX_WAITING=3;
  let chain=Promise.resolve(), waiting=0, bodies=0;
  const closed={value:false};

  // A request still marked "sending" when the server stopped was cut off: its delivery is
  // unknown, and it is never sent again (an integrator replaying it is told so).
  const ready=config.enabled?db.use(s=>s.run(`UPDATE external_api_requests SET state='done',delivered=1,http_status=502,response=?
    WHERE state='sending'`,[JSON.stringify({status:'unconfirmed',error:'Delivery could not be confirmed because the server restarted while sending. It was not sent again.'})]))
    .catch(()=>log.error('External API: unfinished requests could not be closed')):Promise.resolve();
  const sweep=setInterval(()=>{db.use(s=>s.run('DELETE FROM external_api_requests WHERE created_at<?',[now()-KEEP])).catch(()=>{});},60*60*1000);
  sweep.unref?.();

  const identify=key=>{
    const digest=crypto.createHash('sha256').update(key,'utf8').digest();
    let found=null;
    for(const stored of config.keys)if(crypto.timingSafeEqual(digest,stored) && !found)found=stored.toString('hex').slice(0,12);
    return found;
  };
  const allowed=ip=>{
    if(!config.allow)return true;
    let address=String(ip??'');
    if(address.startsWith('::ffff:') && isIPv4(address.slice(7)))address=address.slice(7);
    const type=isIPv4(address)?'ipv4':isIPv6(address)?'ipv6':null;
    return !!type && config.allow.check(address,type);
  };
  const deny=(res,status,error)=>res.status(status).json({error});

  // Runs before any body is read (server.js), for every /api/external/ path.
  function guard(req,res,next){
    if(!config.enabled)return deny(res,404,'Not found.');
    if(req.headers.origin)return deny(res,403,'This API is for server-to-server use only.');
    if(!allowed(req.ip))return deny(res,403,'Forbidden.');
    const network=networkOf(req.ip);
    const wait=failures.blocked(network);
    if(wait){res.set('Retry-After',String(wait));return deny(res,429,'Too many failed attempts. Try again later.');}
    const header=req.headers.authorization;
    const match=typeof header==='string' && header.length<=200 && /^Bearer (\S+)$/.exec(header);
    const keyId=match && KEY_PATTERN.test(match[1])?identify(match[1]):null;
    if(!keyId){
      failures.fail(network);
      res.set('WWW-Authenticate','Bearer');
      return deny(res,401,'Invalid or missing API key.');
    }
    req.externalApi={keyId,network};
    if(req.method!=='POST')return next();
    if(!req.is('application/json'))return deny(res,415,'Send the body as application/json.');
    if(bodies>=MAX_BODIES){res.set('Retry-After','10');return deny(res,503,'Too many messages are being received. Try again shortly.');}
    bodies++;
    let held=true;
    res.once('close',()=>{if(held){held=false;bodies--;}});
    parse(req,res,error=>{
      if(!error)return next();
      if(error.type==='entity.too.large')return deny(res,413,'The request is larger than 50 MB.');
      return deny(res,400,'The body is not valid JSON.');
    });
  }

  const usage=async()=>{
    const since=now()-DAY;
    const row=await db.use(s=>s.get(`SELECT COUNT(DISTINCT recipient) AS used,MIN(created_at) AS oldest FROM external_api_requests
      WHERE session=? AND created_at>? AND (state='sending' OR delivered=1)`,[config.session,since]));
    return {used:row?.used||0,resetAt:row?.oldest?row.oldest+DAY:null};
  };
  const connected=async()=>{
    try{
      const phone=await phoneOf(config.session);
      return !!phone && (!config.phone || phone===config.phone)?phone:null;
    }catch{return null;}
  };

  // One request's parts, in order, with a short pause between them; stops at the first
  // part WhatsApp refuses, so a person never gets the album with a hole in it.
  async function deliver(to,parts){
    const chatId=to+'@c.us', results=[];
    let stopped=false;
    for(const [index,part] of parts.entries()){
      if(stopped || closed.value){results.push({type:part.type,status:'skipped'});continue;}
      if(index)await new Promise(resolve=>setTimeout(resolve,partGap()));
      const body=part.type==='text'
        ?{session:config.session,chatId,text:part.text,linkPreview:false,reply_to:null,mentions:null}
        :{session:config.session,chatId,file:{mimetype:part.mimetype,filename:part.filename,data:part.data},reply_to:null,mentions:null,
          ...(part.caption?{caption:part.caption}:{}),...(part.type==='video'?{convert:part.convert}:{})};
      let result;
      try{result=await send(ROUTES[part.type],body);}catch{result={ok:false};}
      if(result.ok)results.push({type:part.type,status:'sent',...(result.messageId?{messageId:result.messageId}:{})});
      else{
        stopped=true;
        results.push({type:part.type,status:'failed'});
        log.warn('External API: WhatsApp refused a '+part.type+(result.status?' (HTTP '+result.status+')':''));
      }
    }
    return results;
  }

  const router=express.Router();
  router.use((req,res,next)=>req.externalApi?next():deny(res,401,'Invalid or missing API key.'));
  router.get('/status',async(_req,res)=>{
    try{
      await ready;
      const [phone,{used,resetAt}]=await Promise.all([connected(),usage()]);
      res.json({ready:!!phone,limits:{peoplePerDay:config.dailyLimit,peopleUsed:used,peopleRemaining:Math.max(0,config.dailyLimit-used),
        resetAt:resetAt?new Date(resetAt).toISOString():null,requestsPerMinute:config.perMinute,messagesPerPersonPerDay:config.perRecipient,
        maxAttachments:MAX_ATTACHMENTS,maxBytes:LIMITS}});
    }catch{deny(res,503,'The service is unavailable. Try again later.');}
  });
  router.post('/messages',async(req,res)=>{
    const {keyId,network}=req.externalApi;
    const idempotencyKey=req.get('Idempotency-Key');
    if(typeof idempotencyKey!=='string' || !idempotencyPattern.test(idempotencyKey))
      return deny(res,400,'Send an Idempotency-Key header (8-100 characters: letters, digits, "_", "-", ".", ":"), unique for each message.');
    const message=readMessage(req.body);
    if(message.error)return deny(res,message.status,message.error);
    const replay=async()=>{
      const row=await db.use(s=>s.get('SELECT digest,state,http_status,response FROM external_api_requests WHERE key_id=? AND idempotency_key=?',[keyId,idempotencyKey]));
      if(!row)return false;
      if(row.digest!==message.digest){deny(res,422,'This Idempotency-Key was already used for a different message. Use a new key for a new message.');return true;}
      if(row.state==='sending'){res.set('Retry-After','5');deny(res,409,'This message is still being sent. Ask again in a few seconds with the same Idempotency-Key.');return true;}
      res.set('Idempotent-Replayed','true').status(row.http_status).json(JSON.parse(row.response));
      return true;
    };
    try{
      await ready;
      if(await replay())return;
      if(!minute.take(keyId)){res.set('Retry-After',String(minute.retryAfter(keyId)));return deny(res,429,'Too many requests. At most '+config.perMinute+' per minute.');}
      if(waiting>=MAX_WAITING){res.set('Retry-After','10');return deny(res,503,'Too many messages are waiting to be sent. Try again shortly.');}
      waiting++;
      // One request at a time: the limits below are checked and the request recorded
      // together, and WhatsApp sees this number's messages one after another.
      const turn=chain.then(async()=>{
        if(await replay())return;
        const phone=await connected();
        if(!phone)return deny(res,503,'The sending WhatsApp number is not connected. Try again later.');
        if(message.to===phone)return deny(res,400,'"to" is the sending number itself.');
        const since=now()-DAY;
        const counted=`session=? AND created_at>? AND (state='sending' OR delivered=1)`;
        const id=crypto.randomUUID();
        const refusal=await db.transaction(async s=>{
          const mine=await s.get(`SELECT COUNT(*) AS n FROM external_api_requests WHERE recipient=? AND ${counted}`,[message.to,config.session,since]);
          if(mine.n>=config.perRecipient)return {status:429,error:'This person has already been sent '+config.perRecipient+' messages in the last 24 hours.'};
          if(!mine.n){
            const all=await s.get(`SELECT COUNT(DISTINCT recipient) AS n,MIN(created_at) AS oldest FROM external_api_requests WHERE ${counted}`,[config.session,since]);
            if(all.n>=config.dailyLimit)return {status:429,error:'The daily limit of '+config.dailyLimit+' different people is reached.',resetAt:all.oldest+DAY};
          }
          const added=await s.run(`INSERT OR IGNORE INTO external_api_requests(key_id,idempotency_key,id,session,recipient,digest,state,network,created_at)
            VALUES(?,?,?,?,?,?,'sending',?,?)`,[keyId,idempotencyKey,id,config.session,message.to,message.digest,network,now()]);
          return added.changes?null:{again:true};
        });
        if(refusal?.again){if(!(await replay()))deny(res,409,'Try again.');return;}
        if(refusal){
          if(refusal.resetAt)res.set('Retry-After',String(Math.max(1,Math.ceil((refusal.resetAt-now())/1000))));
          return deny(res,refusal.status,refusal.error);
        }
        const parts=await deliver(message.to,message.parts);
        const sent=parts.filter(part=>part.status==='sent').length;
        const status=sent===parts.length?'sent':sent?'partial':'failed';
        const answer={id,status,to:message.to,parts,...(status==='failed'?{error:'The message could not be sent. Nothing was delivered; it is safe to send it again with a new Idempotency-Key.'}
          :status==='partial'?{error:'Only some parts were sent. Do not repeat the whole message: the parts marked "sent" were delivered.'}:{})};
        const code=status==='failed'?502:200;
        await db.use(s=>s.run(`UPDATE external_api_requests SET state='done',delivered=?,http_status=?,response=? WHERE key_id=? AND idempotency_key=?`,
          [sent?1:0,code,JSON.stringify(answer),keyId,idempotencyKey])).catch(()=>log.error('External API: a result could not be saved'));
        res.status(code).json(answer);
      }).finally(()=>{waiting--;});
      chain=turn.catch(()=>{});
      await turn;
    }catch{
      if(!res.headersSent)deny(res,503,'The service is unavailable. Try again later.');
    }
  });
  router.use((_req,res)=>deny(res,404,'Not found.'));

  return {guard,router,ready,
    // Number isolation: everything kept for the number goes with it.
    forget:session=>db.use(s=>s.run('DELETE FROM external_api_requests WHERE session=?',[session])),
    close(){closed.value=true;clearInterval(sweep);}};
}
