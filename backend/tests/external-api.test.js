import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import express from 'express';
import { externalApi, externalApiConfig, generateApiKey, hashApiKey, readMessage } from '../src/external-api.js';
import { testDatabase } from './test-database.js';

// Small real files, by their first bytes (the API checks them).
const b64=buffer=>buffer.toString('base64');
const PDF=b64(Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n'));
const JPEG=b64(Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xe0]),Buffer.alloc(60,1)]));
const PNG=b64(Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.alloc(60,2)]));
const MP4=b64(Buffer.concat([Buffer.from([0,0,0,0x18]),Buffer.from('ftypmp42'),Buffer.alloc(60,3)]));

async function harness(t,{env={},phone='923000000001',now=()=>Date.now()}={}){
  const db=await testDatabase(t);
  const {key,hash}=generateApiKey();
  const config=externalApiConfig({EXTERNAL_API_SESSION:'Hope_club_ads',EXTERNAL_API_KEY_SHA256:hash,...env});
  const state={phone,sends:[],fail:new Set()};
  const api=externalApi({db,config,now,partGap:()=>0,log:{warn(){},error(){}},phoneOf:async session=>{assert.equal(session,'Hope_club_ads');return state.phone;},
    send:async(route,body)=>{
      state.sends.push({route,body});
      if(state.fail.has(state.sends.length))return {ok:false,status:500};
      return {ok:true,messageId:'true_'+body.chatId+'_3EB0'+String(state.sends.length).padStart(4,'0')};
    }});
  t.after(()=>api.close());
  const app=express();
  app.set('trust proxy',1);
  app.use((req,res,next)=>req.path.startsWith('/api/external/')?api.guard(req,res,next):next());
  app.use('/api/external/v1',api.router);
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port+'/api/external/v1';
  const call=(path,{body,headers={},method=body?'POST':'GET',auth=key,idem=randomUUID()}={})=>fetch(base+path,{method,
    headers:{...(auth?{Authorization:'Bearer '+auth}:{}),...(body?{'Content-Type':'application/json','Idempotency-Key':idem}:{}),...headers},
    body:body===undefined?undefined:typeof body==='string'?body:JSON.stringify(body)});
  return {db,key,hash,state,api,call,base};
}

test('settings: off unless complete; the key is never stored, only its digest',()=>{
  assert.equal(externalApiConfig({}).enabled,false);
  const {key,hash}=generateApiKey();
  assert.match(key,/^wxk_[A-Za-z0-9_-]{43}$/);
  assert.equal(hash,hashApiKey(key));
  assert.equal(externalApiConfig({EXTERNAL_API_SESSION:'Hope_club_ads'}).enabled,false);
  // The key itself in place of its digest turns the API off.
  const pasted=externalApiConfig({EXTERNAL_API_SESSION:'Hope_club_ads',EXTERNAL_API_KEY_SHA256:key});
  assert.equal(pasted.enabled,false);
  assert.match(pasted.problems.join(),/never the key itself/);
  assert.equal(externalApiConfig({EXTERNAL_API_SESSION:'../x',EXTERNAL_API_KEY_SHA256:hash}).enabled,false);
  assert.equal(externalApiConfig({EXTERNAL_API_SESSION:'Hope_club_ads',EXTERNAL_API_KEY_SHA256:hash,EXTERNAL_API_ALLOWED_IPS:'10.0.0.0/99'}).enabled,false);
  assert.equal(externalApiConfig({EXTERNAL_API_SESSION:'Hope_club_ads',EXTERNAL_API_KEY_SHA256:hash,EXTERNAL_API_DAILY_LIMIT:'5000'}).enabled,false);
  const good=externalApiConfig({EXTERNAL_API_SESSION:'Hope_club_ads',EXTERNAL_API_KEY_SHA256:hash+','+generateApiKey().hash,
    EXTERNAL_API_ALLOWED_IPS:'203.0.113.7, 10.0.0.0/8',EXTERNAL_API_PHONE:'923000000001'});
  assert.equal(good.enabled,true);
  assert.equal(good.keys.length,2);
});

test('input: strict fields, one phone number, typed and checked files',()=>{
  const ok=readMessage({to:'+92 300-1234567',text:'Hello',attachments:[{type:'document',mimetype:'application/pdf',data:PDF,filename:'../../etc/passwd'}]});
  assert.equal(ok.to,'923001234567');
  assert.equal(ok.parts[0].filename,'.._.._etc_passwd.pdf'.replace(/^\.+/,''));
  assert.equal(ok.parts[0].caption,'Hello');
  assert.match(readMessage({to:'923001234567',text:'x',session:'TEST_BULK'}).error,/Unknown field "session"/);
  assert.match(readMessage({to:'120363000000000001@g.us',text:'x'}).error,/one phone number/);
  assert.match(readMessage({to:'923001234567'}).error,/Send "text"/);
  assert.match(readMessage({to:'923001234567',attachments:[{type:'image',mimetype:'image/jpeg',data:PDF}]}).error,/not a valid image\/jpeg/);
  assert.match(readMessage({to:'923001234567',attachments:[{type:'document',mimetype:'application/zip',data:PDF}]}).error,/mimetype must be/);
  assert.match(readMessage({to:'923001234567',attachments:[{type:'image',mimetype:'image/jpeg',data:'data:image/jpeg;base64,'+JPEG}]}).error,/standard base64/);
  assert.match(readMessage({to:'923001234567',attachments:[{type:'image',mimetype:'image/jpeg',data:JPEG,url:'http://169.254.169.254/'}]}).error,/unknown field "url"/);
  assert.match(readMessage({to:'923001234567',attachments:Array(11).fill({type:'image',mimetype:'image/png',data:PNG})}).error,/at most 10/);
  const big='A'.repeat(Math.ceil(5.1*1024*1024/3)*4);
  assert.equal(readMessage({to:'923001234567',attachments:[{type:'image',mimetype:'image/jpeg',data:big}]}).status,413);
  assert.match(readMessage({to:'923001234567',text:'a',attachments:[{type:'image',mimetype:'image/png',data:PNG,caption:'b'}]}).error,/not both/);
});

test('access: key required, browsers refused, failed keys limited, address allowlist',async t=>{
  const {call,key}=await harness(t);
  assert.equal((await call('/status',{auth:null})).status,401);
  assert.equal((await call('/status',{auth:'wxk_'+'A'.repeat(43)})).status,401);
  const fine=await call('/status');
  assert.equal(fine.status,200);
  const status=await fine.json();
  assert.equal(status.ready,true);
  assert.equal(JSON.stringify(status).includes('923000000001'),false);   // the number's phone is not disclosed
  assert.equal(JSON.stringify(status).includes('Hope_club_ads'),false);
  assert.equal((await call('/status',{headers:{Origin:'https://evil.example'}})).status,403);
  // A key in the query string is never read.
  assert.equal((await fetch((await harness(t)).base+'/status?key='+key)).status,401);
  for(let i=0;i<17;i++)await call('/status',{auth:'wrong'});   // with the 2 above: 19 failures
  assert.equal((await call('/status',{auth:'wrong'})).status,401);
  const blocked=await call('/status');   // even the right key, from that network, waits
  assert.equal(blocked.status,429);
  assert.ok(Number(blocked.headers.get('retry-after'))>0);

  const fenced=await harness(t,{env:{EXTERNAL_API_ALLOWED_IPS:'203.0.113.7'}});
  assert.equal((await fenced.call('/status')).status,403);
  assert.equal((await fenced.call('/status',{headers:{'X-Forwarded-For':'203.0.113.7'}})).status,200);
});

test('a PDF with a caption, photos and a video reach one person in order, from the configured number only',async t=>{
  const {call,state,db}=await harness(t);
  const response=await call('/messages',{body:{to:'923001234567',text:'Our brochure',attachments:[
    {type:'document',mimetype:'application/pdf',data:PDF,filename:'Brochure'},
    {type:'image',mimetype:'image/jpeg',data:JPEG,caption:'Photo two'},
    {type:'image',mimetype:'image/png',data:PNG},
    {type:'video',mimetype:'video/mp4',data:MP4,convert:true}]}});
  assert.equal(response.status,200);
  const answer=await response.json();
  assert.equal(answer.status,'sent');
  assert.deepEqual(answer.parts.map(p=>[p.type,p.status]),[['document','sent'],['image','sent'],['image','sent'],['video','sent']]);
  assert.deepEqual(state.sends.map(s=>s.route),['sendFile','sendImage','sendImage','sendVideo']);
  for(const {body} of state.sends){
    assert.equal(body.session,'Hope_club_ads');
    assert.equal(body.chatId,'923001234567@c.us');
  }
  assert.equal(state.sends[0].body.caption,'Our brochure');
  assert.equal(state.sends[0].body.file.filename,'Brochure.pdf');
  assert.equal(state.sends[1].body.caption,'Photo two');
  assert.equal(state.sends[2].body.caption,undefined);
  assert.equal(state.sends[3].body.convert,true);
  // Only the request is recorded, never a file or text.
  const rows=await db.use(s=>s.all('SELECT * FROM external_api_requests'));
  assert.equal(rows.length,1);
  assert.equal(JSON.stringify(rows).includes(PDF),false);
  assert.equal(JSON.stringify(rows).includes('Our brochure'),false);
  assert.equal(rows[0].key_id.length,12);

  const text=await call('/messages',{body:{to:'923001234568',text:'Hello'}});
  assert.equal(text.status,200);
  assert.deepEqual(state.sends.at(-1),{route:'sendText',body:{session:'Hope_club_ads',chatId:'923001234568@c.us',text:'Hello',linkPreview:false,reply_to:null,mentions:null}});
});

test('a retry with the same Idempotency-Key never sends twice',async t=>{
  const {call,state}=await harness(t);
  const body={to:'923001234567',text:'Once',attachments:[{type:'image',mimetype:'image/jpeg',data:JPEG}]};
  const first=await call('/messages',{body,idem:'order-1001'});
  const again=await call('/messages',{body,idem:'order-1001'});
  assert.equal(again.status,200);
  assert.equal(again.headers.get('idempotent-replayed'),'true');
  assert.deepEqual(await again.json(),await first.json());
  assert.equal(state.sends.length,1);
  const changed=await call('/messages',{body:{...body,text:'Other'},idem:'order-1001'});
  assert.equal(changed.status,422);
  assert.equal((await call('/messages',{body,idem:'short'})).status,400);
  // Two identical requests at the same moment: one send.
  const [a,b]=await Promise.all([call('/messages',{body,idem:'order-1002'}),call('/messages',{body,idem:'order-1002'})]);
  assert.deepEqual([a.status,b.status].sort(),[200,200]);
  assert.equal(state.sends.length,2);
});

test('limits: per person, distinct people per day, per minute; a failed send does not count',async t=>{
  let clock=Date.parse('2026-12-16T10:00:00Z');
  const {call,state}=await harness(t,{now:()=>clock,env:{EXTERNAL_API_DAILY_LIMIT:'3',EXTERNAL_API_PER_RECIPIENT_DAILY:'2',EXTERNAL_API_PER_MINUTE:'50'}});
  const send=to=>call('/messages',{body:{to,text:'Hi'}});
  assert.equal((await send('923001000001')).status,200);
  assert.equal((await send('923001000001')).status,200);
  assert.equal((await send('923001000001')).status,429);           // 2 per person
  state.fail.add(state.sends.length+1);
  assert.equal((await send('923001000002')).status,502);           // nothing delivered...
  assert.equal((await send('923001000002')).status,200);           // ...so it did not count
  assert.equal((await send('923001000003')).status,200);
  const full=await send('923001000004');
  assert.equal(full.status,429);                                    // 3 people a day
  assert.match((await full.json()).error,/daily limit of 3/);
  assert.ok(Number(full.headers.get('retry-after'))>0);
  const status=await (await call('/status')).json();
  assert.equal(status.limits.peopleRemaining,0);
  clock+=24*60*60*1000+1000;
  assert.equal((await send('923001000004')).status,200);

  const busy=await harness(t,{env:{EXTERNAL_API_PER_MINUTE:'2'}});
  assert.equal((await busy.call('/messages',{body:{to:'923001000001',text:'1'}})).status,200);
  assert.equal((await busy.call('/messages',{body:{to:'923001000002',text:'2'}})).status,200);
  assert.equal((await busy.call('/messages',{body:{to:'923001000003',text:'3'}})).status,429);
});

test('the number must be connected, and paired to the expected phone; a failed part stops the rest',async t=>{
  const {call,state}=await harness(t,{env:{EXTERNAL_API_PHONE:'923000000001'}});
  state.phone=null;
  assert.equal((await call('/messages',{body:{to:'923001234567',text:'Hi'}})).status,503);
  state.phone='923009999999';   // re-paired to another phone
  const moved=await call('/messages',{body:{to:'923001234567',text:'Hi'}});
  assert.equal(moved.status,503);
  assert.equal(JSON.stringify(await moved.json()).includes('923009999999'),false);
  assert.equal(state.sends.length,0);
  state.phone='923000000001';
  assert.equal((await call('/messages',{body:{to:'923000000001',text:'Hi'}})).status,400);   // itself
  state.fail.add(2);
  const partial=await call('/messages',{body:{to:'923001234567',attachments:[
    {type:'image',mimetype:'image/png',data:PNG},{type:'image',mimetype:'image/png',data:PNG},{type:'image',mimetype:'image/png',data:PNG}]}});
  assert.equal(partial.status,200);
  const answer=await partial.json();
  assert.equal(answer.status,'partial');
  assert.deepEqual(answer.parts.map(p=>p.status),['sent','failed','skipped']);
  assert.equal(state.sends.length,2);
});

test('a send cut off by a restart is reported unconfirmed and never repeated; records go with the number',async t=>{
  const first=await harness(t);
  await first.db.use(s=>s.run(`INSERT INTO external_api_requests(key_id,idempotency_key,id,session,recipient,digest,state,network,created_at)
    VALUES(?,?,?,?,?,?,'sending','x',?)`,[first.hash.slice(0,12),'order-0009',randomUUID(),'Hope_club_ads','923001234567',
    readMessage({to:'923001234567',text:'Hi'}).digest,Date.now()]));
  // A new instance over the same database, as after a restart.
  const api=externalApi({db:first.db,config:externalApiConfig({EXTERNAL_API_SESSION:'Hope_club_ads',EXTERNAL_API_KEY_SHA256:first.hash}),
    phoneOf:async()=>'923000000001',send:async()=>{throw Error('must not send');},log:{warn(){},error(){}}});
  t.after(()=>api.close());
  await api.ready;
  const replay=await first.call('/messages',{body:{to:'923001234567',text:'Hi'},idem:'order-0009'});
  assert.equal(replay.status,502);
  assert.equal((await replay.json()).status,'unconfirmed');
  assert.equal(first.state.sends.length,0);
  await api.forget('Hope_club_ads');
  assert.equal((await first.db.use(s=>s.get('SELECT COUNT(*) AS n FROM external_api_requests'))).n,0);
});

// End to end: the real server, a mock WAHA with two numbers. The API reaches only the
// configured one; a signed-in Whatix cookie is no substitute for the key; a big body
// without a key is refused before it is read.
test('real server: the API sends from the configured number only, and needs its key',{timeout:30000},async t=>{
  const sends=[];
  const http=createServer(async(req,res)=>{
    const url=new URL(req.url,'http://localhost');
    let data='';for await(const chunk of req)data+=chunk;
    res.setHeader('Content-Type','application/json');
    const row=name=>({name,status:'WORKING',me:{id:(name==='MAIN'?'15550001111':'923000000001')+'@c.us'}});
    if(url.pathname==='/api/sessions')return res.end(JSON.stringify([row('MAIN'),row('Hope_club_ads')]));
    const m=/^\/api\/sessions\/([\w-]+)$/.exec(url.pathname);
    if(m)return res.end(JSON.stringify(row(m[1])));
    if(/^\/api\/(sendText|sendImage|sendFile|sendVideo)$/.test(url.pathname)){
      const body=JSON.parse(data);sends.push({route:url.pathname.slice(5),session:body.session,chatId:body.chatId});
      return res.end(JSON.stringify({id:{_serialized:'true_'+body.chatId+'_3EB0AA'+sends.length},fromMe:true}));
    }
    res.writeHead(404);res.end('{}');
  });
  http.listen(0,'127.0.0.1');await once(http,'listening');
  t.after(()=>http.close());
  const directory=await mkdtemp(join(tmpdir(),'wa-external-'));
  const {key,hash}=generateApiKey();
  const password=randomUUID();
  const child=spawn(process.execPath,['src/server.js'],{env:{...process.env,PORT:'0',NODE_ENV:'test',ADMIN_USERNAME:'tester',ADMIN_PASSWORD:password,
    USER_WORKBOOK_PATH:join(directory,'users.xlsx'),WHATIX_DB_PATH:join(directory,'whatix.db'),JWT_ACCESS_SECRET:randomUUID(),JWT_REFRESH_SECRET:randomUUID(),
    WAHA_API_KEY:'fixture',WAHA_URL:'http://127.0.0.1:'+http.address().port,WAHA_SESSION:'MAIN',OLLAMA_MODEL:'',BUSY_REPLIES_ENABLED:'false',
    EXTERNAL_API_SESSION:'Hope_club_ads',EXTERNAL_API_KEY_SHA256:hash,EXTERNAL_API_PHONE:'923000000001'},stdio:['ignore','pipe','inherit']});
  t.after(async()=>{if(child.exitCode===null){const exited=once(child,'exit');child.kill();await exited;}await rm(directory,{recursive:true,force:true});});
  const lines=createInterface({input:child.stdout});
  let port;
  for await(const line of lines){const found=/listening on (\d+)/.exec(line);if(found){port=found[1];break;}}
  const base='http://127.0.0.1:'+port+'/api';
  const login=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({credentials:Buffer.from(JSON.stringify({username:'tester',password})).toString('base64')})});
  const cookie=login.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');

  const post=(headers,body)=>fetch(base+'/external/v1/messages',{method:'POST',headers:{'Content-Type':'application/json',...headers},body});
  const message=JSON.stringify({to:'923001234567',text:'Brochure',attachments:[{type:'document',mimetype:'application/pdf',data:PDF}]});
  assert.equal((await post({Cookie:cookie,'Idempotency-Key':'order-0001'},message)).status,401);   // a sign-in is not a key
  assert.equal((await post({},'{"to":"'+'9'.repeat(40*1024*1024)+'"}')).status,401);               // refused before reading 40 MB
  const sent=await post({Authorization:'Bearer '+key,'Idempotency-Key':'order-0001'},message);
  assert.equal(sent.status,200);
  assert.equal((await sent.json()).status,'sent');
  assert.deepEqual(sends,[{route:'sendFile',session:'Hope_club_ads',chatId:'923001234567@c.us'}]);
  assert.equal(sent.headers.get('cache-control'),'no-store');
  assert.equal(sent.headers.get('access-control-allow-origin'),null);
  // Nothing else of Whatix answers to the key.
  const other=await fetch(base+'/chat-reads',{headers:{Authorization:'Bearer '+key}});
  assert.equal(other.status,401);
  assert.equal((await fetch(base+'/external/v1/../../inboxes/MAIN/api/sendText',{method:'POST',headers:{Authorization:'Bearer '+key}})).status,401);
  assert.equal((await fetch(base+'/external/v2/messages',{headers:{Authorization:'Bearer '+key}})).status,404);
});
