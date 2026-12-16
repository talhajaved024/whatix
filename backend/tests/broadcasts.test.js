import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {testDatabase} from './test-database.js';
import {records} from '../src/sqlite.js';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import express from 'express';
import {broadcastQueue,broadcastSender} from '../src/broadcasts.js';

test('broadcast threshold, deduplication, progress, restart and uncertain sends', {timeout:20000}, async t=>{
  const store=records(await testDatabase(t),'broadcasts:test');
  const attempts=[];
  const send=async(job,number,body)=>{
    attempts.push(number);
    assert.equal(body.file.data,'AQID');
    return number==='10000002@c.us'?{ok:false,error:'WAHA HTTP 422'}:{ok:true,id:'sent-'+number};
  };
  const app=express();
  app.use(express.json());
  let queue=await broadcastQueue(store,{send,canSend:async()=>true});
  app.use((req,res,next)=>{req.userId=Number(req.headers.owner || 1);queue.router(req,res,next);});
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{queue.close();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const recipients=Array.from({length:20},(_,i)=>String(10000000+i));
  const data={id:randomUUID(),kind:'document',file:{filename:'sample',mimetype:'application/octet-stream',data:'AQID'},text:'caption',recipients};
  const post=body=>fetch(base,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const status=()=>fetch(base+'/'+data.id).then(r=>r.json());
  const waitFor=async expected=>{
    for(let i=0;i<200;i++){const state=await status();if(state.status===expected)return state;await delay(15);}
    assert.fail('Did not reach '+expected);
  };
  assert.equal((await post({...data,recipients:[...recipients.slice(0,10),recipients[0]+'@s.whatsapp.net']})).status,400);
  const responses=await Promise.all([post(data),post(data)]);
  assert.deepEqual(responses.map(r=>r.status),[202,202]);
  assert.equal((await post({...data,text:'different'})).status,409);
  assert.equal((await fetch(base+'/'+data.id,{headers:{owner:'2'}})).status,404);
  const before=Date.now();
  const waiting=await waitFor('waiting');
  assert.ok(waiting.processed>=10 && waiting.processed<=15);
  assert.ok(waiting.nextBatchAt>=before+600000-1000 && waiting.nextBatchAt<=Date.now()+900000);
  assert.equal(waiting.unsuccessful,1);
  queue.close();
  const stateFile='1-'+data.id+'.json';
  const job=JSON.parse(await store.get(stateFile));
  // Simulate restart after the first send of the second chunk left the process.
  job.nextBatchAt=0;job.inFlight=true;
  await store.put(stateFile,JSON.stringify(job));
  queue=await broadcastQueue(store,{send,canSend:async()=>true});
  const finished=await waitFor('completed_with_errors');
  assert.equal(finished.processed,20);
  assert.equal(finished.sent,18);
  assert.equal(finished.unsuccessful,2);
  assert.equal(new Set(attempts).size,19);
  assert.equal(attempts.length,19);
  assert.equal(finished.results[waiting.processed].error,'Delivery unconfirmed after interruption');
  assert.equal((await post(data)).status,202);
  assert.ok(!(await store.keys()).some(f=>f.endsWith('.payload')));
});

test('worker sends text and media to WAHA with configured session and records sender ownership',async t=>{
  const app=express();
  app.use(express.json());
  const received=[];
  app.post('/api/:route',(req,res)=>{
    received.push([req.params.route,req.body,req.headers['x-api-key']]);
    res.json({id:{_serialized:'receipt'},ack:1});
  });
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');t.after(()=>server.close());
  const records=[];
  const send=broadcastSender('http://127.0.0.1:'+server.address().port,'test',()=>({'X-Api-Key':'fixture'}),{record:(...args)=>records.push(args)});
  for(const [kind,route,body] of [['text','sendText',{text:'Hello'}],['image','sendImage',{file:{data:'AQID'},caption:'Hello'}]]){
    const result=await send({kind,owner:7},'123@lid',body);
    assert.deepEqual(result,{ok:true,id:'receipt',ack:1});
    assert.deepEqual(received.at(-1),[route,{...body,session:'test',chatId:'123@lid'},'fixture']);
    assert.deepEqual(records.at(-1),['receipt','123@lid',7]);
  }
});

test('30 recipients complete in chunks of 10-15 with a 10-15 minute gap between each pair', {timeout:20000}, async t=>{
  const store=records(await testDatabase(t),'broadcasts:test');
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const sent=[];
  const options={canSend:async()=>true,send:async(_job,number)=>{sent.push(number);return {ok:true};}};
  let queue=await broadcastQueue(store,options);
  const app=express();
  app.use(express.json(),(req,res,next)=>{req.userId=1;queue.router(req,res,next);});
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');t.after(()=>{queue.close();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const recipients=Array.from({length:30},(_,i)=>String(100000+i));
  const id=randomUUID();
  const response=await fetch(base,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id,recipients,kind:'text',text:'Hello'})});
  assert.equal(response.status,202);
  let processed=0,gaps=0;
  while(processed<30){
    let state;
    for(let i=0;i<300;i++){
      state=await fetch(base+'/'+id).then(r=>r.json());
      if(['waiting','completed'].includes(state.status))break;
      await delay(10);
    }
    const size=state.processed-processed;
    assert.ok(size>0 && size<=15);
    processed=state.processed;
    if(state.status==='completed'){assert.equal(state.sent,30);break;}
    assert.equal(state.status,'waiting');
    assert.ok(size>=10);
    assert.ok(state.nextBatchAt-now>=600000 && state.nextBatchAt-now<=900000);
    gaps++;
    queue.close();
    now=state.nextBatchAt;
    queue=await broadcastQueue(store,options);
  }
  assert.deepEqual(sent,recipients.map(number=>number+'@c.us'));
  // 30 people in batches of 10-15: one or two pauses.
  assert.ok(gaps>=1 && gaps<=2);
});

test('a bulk send reaches at most 30 people, and a number at most its daily limit of distinct people', {timeout:20000}, async t=>{
  const store=records(await testDatabase(t),'broadcasts:test');
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const queue=await broadcastQueue(store,{canSend:async()=>true,send:async()=>({ok:true}),dailyLimit:60});
  const app=express();
  app.use(express.json(),(req,res,next)=>{req.userId=Number(req.headers.owner || 1);queue.router(req,res,next);});
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');t.after(()=>{queue.close();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const people=(from,count)=>Array.from({length:count},(_,i)=>String(200000+from+i));
  const post=(recipients,owner=1)=>fetch(base,{method:'POST',headers:{'Content-Type':'application/json',owner:String(owner)},
    body:JSON.stringify({id:randomUUID(),recipients,kind:'text',text:'Hello'})});
  const allowance=()=>fetch(base+'/allowance').then(r=>r.json());

  assert.deepEqual(await allowance(),{limit:60,used:0,remaining:60,resetAt:0,maxRecipients:30});
  const tooMany=await post(people(0,31));
  assert.equal(tooMany.status,400);
  assert.match((await tooMany.json()).error,/at most 30/);

  assert.equal((await post(people(0,30))).status,202);
  const afterFirst=await allowance();
  assert.equal(afterFirst.used,30);
  assert.equal(afterFirst.remaining,30);
  const firstAt=now;
  assert.equal(afterFirst.resetAt,firstAt+24*60*60*1000);

  // An hour later another sender on the same number: 10 of these were already
  // messaged today and do not count again, so 30 people are 20 new ones and fit.
  now+=60*60*1000;
  assert.equal((await post([...people(20,10),...people(30,20)],2)).status,202);
  assert.equal((await allowance()).used,50);

  // 11 new people would pass the limit of 60.
  const over=await post(people(100,11));
  assert.equal(over.status,429);
  const refused=await over.json();
  assert.equal(refused.remaining,10);
  assert.match(refused.error,/limit 60 a day/);
  assert.ok(Number(over.headers.get('retry-after'))>0);

  // A day after the first send its people stop counting; the second send's 30 still do
  // (including the 10 it shared with the first).
  now=firstAt+24*60*60*1000+1;
  const nextDay=await allowance();
  assert.equal(nextDay.used,30);
  assert.equal((await post(people(100,11),3)).status,202);
});

test('an album is one job: every recipient gets each photo and video in order, before the next recipient', {timeout:20000}, async t=>{
  const store=records(await testDatabase(t),'broadcasts:test');
  const sends=[];
  let failOn=null;
  const send=async(_job,number,body,kind)=>{
    sends.push([number,kind,body.caption,body.file?.filename]);
    if(failOn && number===failOn.number && body.file?.filename===failOn.file)return {ok:false,error:'WAHA HTTP 422'};
    return {ok:true,id:'true_'+number+'_'+body.file.filename.replace(/\W/g,'')};
  };
  const options={send,canSend:async()=>true,partGap:()=>0};
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  let queue=await broadcastQueue(store,options);
  // Runs a job to its end, skipping the 10-15 minute pause after the first batch.
  const finish=async jobId=>{
    let state;
    for(let i=0;i<600;i++){
      state=await fetch(base+'/'+jobId).then(r=>r.json());
      if(state.processed===state.total)return state;
      if(state.status==='waiting'){queue.close();now=state.nextBatchAt;queue=await broadcastQueue(store,options);}
      await delay(10);
    }
    return state;
  };
  const app=express();
  app.use(express.json(),(req,res,next)=>{req.userId=1;queue.router(req,res,next);});
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');t.after(()=>{queue.close();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const post=body=>fetch(base,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const recipients=Array.from({length:11},(_,i)=>String(30000000+i));
  const file=name=>({filename:name,mimetype:'image/jpeg',data:'AQID'});
  const parts=[{kind:'image',text:'Our new range',file:file('a.jpg')},{kind:'image',text:'',file:file('b.jpg')},
    {kind:'video',text:'',file:{...file('c.mp4'),mimetype:'video/mp4'},convert:false}];

  // Limits: at most 10 parts; every part must be valid.
  assert.equal((await post({id:randomUUID(),recipients,parts:Array.from({length:11},()=>parts[0])})).status,400);
  assert.equal((await post({id:randomUUID(),recipients,parts:[parts[0],{kind:'image',file:{filename:'x'}}]})).status,400);
  assert.equal((await post({id:randomUUID(),recipients,parts:[]})).status,400);

  failOn={number:recipients[2]+'@c.us',file:'b.jpg'};
  const id=randomUUID();
  const accepted=await post({id,recipients,parts});
  assert.equal(accepted.status,202);
  assert.equal((await post({id,recipients,parts})).status,202,'the same album again is the same job');
  assert.equal((await post({id,recipients,parts:parts.slice(0,2)})).status,409);
  let state=await finish(id);
  assert.equal(state.status,'completed_with_errors');
  assert.equal(state.processed,11);
  assert.equal(state.sent,10);
  // Each recipient got the three parts one after another, the caption on the first only.
  assert.deepEqual(sends.slice(0,3),[[recipients[0]+'@c.us','image','Our new range','a.jpg'],[recipients[0]+'@c.us','image','','b.jpg'],[recipients[0]+'@c.us','video','','c.mp4']]);
  assert.equal(sends.length,33,'a failed part does not stop the rest of that album');
  const first=state.results[0];
  assert.equal(first.ok,true);
  assert.deepEqual(first.parts.map(part=>part.id),['true_'+recipients[0]+'@c.us_ajpg','true_'+recipients[0]+'@c.us_bjpg','true_'+recipients[0]+'@c.us_cmp4']);
  const partial=state.results[2];
  assert.equal(partial.ok,false);
  assert.match(partial.error,/^2 of 3 parts sent/);
  assert.deepEqual(partial.parts.map(part=>part.ok),[true,false,true]);

  // A restart in the middle of an album: the parts already sent keep their receipts, the rest are never resent.
  queue.close();
  failOn=null;
  const id2=randomUUID();
  const job={id:id2,owner:1,recipients:recipients.map(n=>n+'@c.us'),kind:'album',parts:3,digest:'x',createdAt:Date.now(),
    batchEnd:11,nextBatchAt:0,inFlight:true,partial:[{ok:true,id:'true_kept'}],results:[]};
  await store.put('1-'+id2+'.json',JSON.stringify(job));
  await store.put('1-'+id2+'.payload',JSON.stringify({parts:parts.map(p=>({kind:p.kind,body:{file:p.file,caption:p.text}}))}));
  sends.length=0;
  queue=await broadcastQueue(store,options);
  state=await finish(id2);
  assert.equal(state.results[0].error,'Delivery unconfirmed after interruption');
  assert.deepEqual(state.results[0].parts,[{ok:true,id:'true_kept'}]);
  assert.ok(!sends.some(([number])=>number===recipients[0]+'@c.us'),'the interrupted recipient is not sent to again');
  assert.equal(sends.length,30);
});

test('a bulk album may carry at most one media link', async()=>{
  const {resolveBroadcastMedia}=await import('../src/send-body.js');
  const linked={filename:'a.jpg',mimetype:'image/jpeg',url:'https://example.com/a.jpg'};
  const refused=await resolveBroadcastMedia({parts:[{kind:'image',file:linked},{kind:'image',file:{...linked}}]});
  assert.equal(refused.status,400);
  assert.equal(await resolveBroadcastMedia({parts:[{kind:'image',file:{filename:'a',mimetype:'image/jpeg',data:'AQID'}}]}),null);
});
