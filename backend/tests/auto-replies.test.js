import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import { completePasswordSetup, testDatabase } from './test-database.js';
import { intakeRequirements, requirementStore } from '../src/offline-requirements.js';

// Automatic replies are per WhatsApp number: each number answers its own
// customers from itself, and what its AI intake saves stays with that number
// and its realm.
test('the AI intake of one number finds and files requirements in its own realm only', async t => {
  const db=await testDatabase(t);
  const store=requirementStore(db);
  const main=intakeRequirements(store,async()=>({session:'MAIN',main:true,realm:0,receivedBy:null}));
  const theirs=intakeRequirements(store,async()=>({session:'SECOND',main:false,realm:5,receivedBy:'15550002222'}));
  const input=(keys,phone)=>({name:'Sara',phone,query:'Website',dateReceived:'2026-11-30',keys,history:['I need a website']});

  // An admin of the Outsider's realm entered this customer by hand on their number.
  const byHand=await store.create({name:'Sara',phone:923001110001,query:'Shop',dateReceived:'2026-11-29',receivedSession:'SECOND',receivedBy:'15550002222',realm:5});
  // The same customer writes to the main number: its intake must not adopt the other realm's row...
  assert.equal(await main.lookup(['main-key'],923001110001),null);
  // ...while the Outsider's own number does.
  assert.equal((await theirs.lookup(['second-key'],923001110001)).id,byHand.id);

  const made=(await main.add(input(['main-key'],923001110001))).record;
  const other=(await theirs.add(input(['second-key-2'],923001110009))).record;
  const saved=async id=>{const row=await store.get(id);return [row.receivedSession,row.receivedBy,row.realm];};
  assert.deepEqual(await saved(made.id),[null,null,0]);                       // the main number's rows carry no session
  assert.deepEqual(await saved(other.id),['SECOND','15550002222',5]);
  // Each realm's Whatix AI list holds its own.
  const range={from:'2026-11-01',to:'2026-12-31'};
  assert.deepEqual((await store.list(range,{realm:0})).map(r=>r.id),[made.id]);
  assert.deepEqual((await store.list(range,{realm:5})).map(r=>r.id).sort(),[byHand.id,other.id].sort());
});

test('each number sends its own holding replies, and only its own people cover it', {timeout:60000}, async t => {
  const numbers={'realm-main':'15550001111',second:'15550002222'};
  const row=name=>({name,status:'WORKING',me:{id:numbers[name]+'@c.us'}});
  const sent=[],sockets=new Map();
  const waha=createServer((req,res)=>{
    const path=req.url.split('?')[0];
    if(req.url==='/api/sessions?all=true')return res.end(JSON.stringify(Object.keys(numbers).map(row)));
    const session=/^\/api\/sessions\/([\w-]+)$/.exec(path)?.[1];
    if(session && numbers[session])return res.end(JSON.stringify(row(session)));
    if(/^\/api\/[\w-]+\/labels$/.test(path))return res.end('[]');
    if(req.method==='POST' && path==='/api/sendText'){
      let body='';req.on('data',chunk=>{body+=chunk;});req.on('end',()=>{sent.push(JSON.parse(body));res.end('{}');});
      return;
    }
    res.writeHead(404);res.end('{}');
  });
  // WAHA's event socket: one connection per listening number.
  const events=new WebSocketServer({server:waha,path:'/ws'});
  events.on('connection',(socket,req)=>{
    const url=new URL(req.url,'http://waha');
    // Only the automatic-reply listener asks for messages alone.
    if(url.searchParams.getAll('events').join()==='message')sockets.set(url.searchParams.get('session'),socket);
  });
  waha.listen(0,'127.0.0.1');await once(waha,'listening');
  t.after(()=>{events.close();waha.close();waha.closeAllConnections?.();});
  const directory=await mkdtemp(join(tmpdir(),'wa-auto-'));
  const password=randomUUID();
  const child=spawn(process.execPath,['src/server.js'],{env:{...process.env,PORT:'0',NODE_ENV:'test',AWAY_REPLIES_ENABLED:'false',BUSY_REPLIES_ENABLED:'true',BUSY_REPLY_DELAY_SECONDS:'0',
    OLLAMA_MODEL:'',ADMIN_USERNAME:'tester',ADMIN_PASSWORD:password,USER_WORKBOOK_PATH:join(directory,'users.xlsx'),WHATIX_DB_PATH:join(directory,'whatix.db'),
    APP_USERS_JSON:'[]',JWT_ACCESS_SECRET:randomUUID(),JWT_REFRESH_SECRET:randomUUID(),
    WAHA_API_KEY:'fixture',WAHA_URL:'http://127.0.0.1:'+waha.address().port,WAHA_SESSION:'realm-main'},stdio:['ignore','pipe','inherit']});
  t.after(async()=>{
    if(child.exitCode===null && child.signalCode===null){const exited=once(child,'exit');child.kill();await exited;}
    await rm(directory,{recursive:true,force:true});
  });
  const [line]=await once(createInterface({input:child.stdout}),'line');
  const base='http://127.0.0.1:'+line.match(/listening on (\d+)/)[1]+'/api';
  async function signIn(username){
    const response=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({credentials:Buffer.from(JSON.stringify({username,password})).toString('base64')})});
    assert.equal(response.status,200,'sign-in as '+username);
    return response.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
  }
  const post=(Cookie,path,body)=>fetch(base+path,{method:'POST',headers:{Cookie,'Content-Type':'application/json'},body:JSON.stringify(body??{})});
  const until=async(check,label)=>{
    for(let i=0;i<80;i++){if(check())return;await new Promise(done=>setTimeout(done,100));}
    assert.fail('Timed out waiting for '+label);
  };
  const quiet=ms=>new Promise(done=>setTimeout(done,ms));
  let count=0;
  const message=(session,from)=>sockets.get(session).send(JSON.stringify({session,event:'message',
    payload:{from,fromMe:false,id:'m'+(++count),body:'Hello',timestamp:Math.floor(Date.now()/1000)}}));

  // Both numbers listen, the second without anyone having opened it.
  await until(()=>sockets.has('realm-main') && sockets.has('second'),'both numbers to listen');
  let boss=await signIn('tester');
  const made=await post(boss,'/admin/users',{username:'out1',password,name:'Out One',phoneNumber:923004440001,category:'outsider',sessions:['second']});
  assert.equal(made.status,201);
  await completePasswordSetup(base,'out1',password);
  assert.equal((await post(boss,'/auth/logout')).ok,true);

  // Only the Outsider is signed in: their number holds the customer, the main number stays silent.
  const outsider=await signIn('out1');
  message('second','923330000001@c.us');
  await until(()=>sent.length===1,'the holding reply from the second number');
  assert.deepEqual([sent[0].session,sent[0].chatId],['second','923330000001@c.us']);
  message('realm-main','923330000002@c.us');
  await quiet(900);
  assert.equal(sent.length,1);

  // Only the Super Admin is signed in: the main number answers, the Outsider's does not.
  assert.equal((await post(outsider,'/auth/logout')).ok,true);
  boss=await signIn('tester');
  message('realm-main','923330000003@c.us');
  await until(()=>sent.length===2,'the holding reply from the main number');
  assert.deepEqual([sent[1].session,sent[1].chatId],['realm-main','923330000003@c.us']);
  message('second','923330000004@c.us');
  await quiet(900);
  assert.equal(sent.length,2);
});
