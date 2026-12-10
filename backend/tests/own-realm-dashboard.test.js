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
import { completePasswordSetup } from './test-database.js';

// The Super Admin's Dashboard reads the figures of a realm tagged as our own (10 December
// 2026): only reads, only the Dashboard's routes, only his own realms, only himself.
test('the Super Admin reads, and only reads, the figures of realms tagged as our own',{timeout:60000},async t=>{
  const numbers={'own-main':'15550001111',ours:'15550002222',theirs:'15550003333'};
  const row=name=>({name,status:'WORKING',me:{id:numbers[name]+'@c.us'}});
  const waha=createServer((req,res)=>{
    const path=req.url.split('?')[0];
    res.setHeader('Content-Type','application/json');
    if(path==='/api/sessions')return res.end(JSON.stringify(Object.keys(numbers).map(row)));
    const session=/^\/api\/sessions\/([\w-]+)$/.exec(path)?.[1];
    if(session && numbers[session])return res.end(JSON.stringify(row(session)));
    if(/^\/api\/[\w-]+\/labels$/.test(path))return res.end(JSON.stringify([{id:'1',name:'Hot',color:0,colorHex:'#ff0000'}]));
    if(/^\/api\/[\w-]+\/labels\/1\/chats$/.test(path))return res.end(JSON.stringify([{id:'923004440001@c.us'}]));
    if(/\/chats\/overview$/.test(path))return res.end('[]');
    res.writeHead(404);res.end('{}');
  });
  waha.listen(0,'127.0.0.1');await once(waha,'listening');
  t.after(()=>waha.close());
  const directory=await mkdtemp(join(tmpdir(),'wa-own-'));
  const password=randomUUID();
  const child=spawn(process.execPath,['src/server.js'],{env:{...process.env,PORT:'0',NODE_ENV:'test',AWAY_REPLIES_ENABLED:'false',BUSY_REPLIES_ENABLED:'false',
    ADMIN_USERNAME:'tester',ADMIN_PASSWORD:password,USER_WORKBOOK_PATH:join(directory,'users.xlsx'),WHATIX_DB_PATH:join(directory,'whatix.db'),
    APP_USERS_JSON:'[]',JWT_ACCESS_SECRET:randomUUID(),JWT_REFRESH_SECRET:randomUUID(),
    WAHA_API_KEY:'fixture',WAHA_URL:'http://127.0.0.1:'+waha.address().port,WAHA_SESSION:'own-main'},stdio:['ignore','pipe','inherit']});
  t.after(async()=>{
    if(child.exitCode===null && child.signalCode===null){const exited=once(child,'exit');child.kill();await exited;}
    await rm(directory,{recursive:true,force:true});
  });
  const [line]=await once(createInterface({input:child.stdout}),'line');
  const base='http://127.0.0.1:'+line.match(/listening on (\d+)/)[1]+'/api';
  const signIn=async username=>{
    const response=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({credentials:Buffer.from(JSON.stringify({username,password})).toString('base64')})});
    assert.equal(response.status,200,'sign-in as '+username);
    return response.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
  };
  const call=async(Cookie,method,path,body,phone)=>{
    const response=await fetch(base+path,{method,headers:{Cookie,'Content-Type':'application/json',...(phone?{'X-Campaign-Phone':phone}:{})},body:body===undefined?undefined:JSON.stringify(body)});
    let json=null;try{json=JSON.parse(await response.text());}catch{ /* no body */ }
    return {status:response.status,body:json};
  };
  const boss=await signIn('tester');
  const make=async(Cookie,username,extra)=>{
    const made=await call(Cookie,'POST','/admin/users',{username,password,name:username.toUpperCase(),phoneNumber:923001110000+username.length*7+username.charCodeAt(0),...extra});
    assert.equal(made.status,201,'register '+username);
    await completePasswordSetup(base,username,password);
    return made.body;
  };
  const hadmin=await make(boss,'hadmin',{category:'admin',sessions:['own-main']});
  const ours=await make(boss,'oursout',{category:'outsider',sessions:['ours']});
  const theirs=await make(boss,'theirout',{category:'outsider',sessions:['theirs']});
  const oursS=await signIn('oursout'),theirsS=await signIn('theirout');
  // Each Outsider has an agent with one client.
  for(const [S,session,phone,agent] of [[oursS,'ours',numbers.ours,'oagent'],[theirsS,'theirs',numbers.theirs,'tagent']]){
    const made=await make(S,agent);
    assert.equal((await call(S,'PUT','/inboxes/'+session+'/api/campaign-grants/'+made.id,{labels:null},phone)).status,204);
    assert.equal((await call(S,'POST','/inboxes/'+session+'/api/campaign-contacts',{phoneNumber:923004440001,username:agent},phone)).status,201);
  }
  const clientsOf=async(Cookie,realm)=>call(Cookie,'GET','/crm/clients?realm='+realm);

  // Not tagged yet: nothing to read.
  assert.deepEqual((await call(boss,'GET','/admin/own-realms')).body,{realms:[]});
  assert.equal((await clientsOf(boss,ours.id)).status,404);
  assert.equal((await call(boss,'GET','/inboxes/ours/api/label-board')).status,403);
  assert.equal((await call(boss,'POST','/admin/subscriptions/'+ours.id+'/own',{own:true})).status,200);

  // Tagged: the lookup lists it with its number, and the Dashboard's reads answer as for its owner.
  assert.deepEqual((await call(boss,'GET','/admin/own-realms')).body.realms.map(r=>[r.id,r.username,r.numbers.map(n=>[n.session,n.phone])]),
    [[ours.id,'oursout',[['ours',numbers.ours]]]]);
  const read=await clientsOf(boss,ours.id);
  assert.equal(read.status,200);
  assert.deepEqual(read.body.clients.map(c=>[c.username,c.session,c.phoneNumber]),[['oagent','ours',923004440001]]);
  assert.ok(read.body.users.some(u=>u.username==='oagent'));
  assert.equal((await call(boss,'GET','/crm/clients?realm='+ours.id+'&session=ours')).status,200);
  assert.equal((await call(boss,'GET','/crm/clients?realm='+ours.id+'&session=theirs')).status,400);
  assert.equal((await call(boss,'GET','/crm/summary?realm='+ours.id)).body.totals.total,1);
  for(const path of ['/crm/campaigns','/crm/projects'])assert.equal((await call(boss,'GET',path+'?realm='+ours.id)).status,200,path);
  const board=await call(boss,'GET','/inboxes/ours/api/label-board');
  assert.equal(board.status,200);
  assert.deepEqual(board.body.labels.map(l=>l.name),['Hot']);
  // His own view is unchanged: the Outsider's client is not his.
  assert.deepEqual((await call(boss,'GET','/crm/clients')).body.clients,[]);

  // Only reads, only these routes: everything else of that realm is still closed to him.
  const client=read.body.clients[0];
  assert.equal((await call(boss,'PATCH','/crm/clients/'+client.id+'?realm='+ours.id,{stage:'closed'})).status,403);
  assert.equal((await call(boss,'POST','/crm/campaigns?realm='+ours.id,{code:'X1'})).status,403);
  assert.equal((await call(boss,'GET','/crm/reminders?realm='+ours.id+'&from=2026-12-01&to=2026-12-31')).status,403);
  for(const path of ['/inboxes/ours/api/chat-list','/inboxes/ours/api/campaign-contacts','/inboxes/ours/api/chat-reads','/inboxes/ours/api/label-chats/1'])
    assert.equal((await call(boss,'GET',path)).status,403,path);
  assert.equal((await call(boss,'POST','/inboxes/ours/api/business-labels/chat-labels',{contactId:'923004440001@c.us',add:['1'],remove:[]})).status,403);
  // Only his own realms: another Outsider's answers as if it did not exist.
  assert.equal((await clientsOf(boss,theirs.id)).status,404);
  assert.equal((await clientsOf(boss,'abc')).status,404);
  assert.equal((await call(boss,'GET','/inboxes/theirs/api/label-board')).status,403);
  // Only the Super Admin: an admin, the Outsiders themselves and their agents are refused.
  for(const S of [await signIn('hadmin'),oursS,theirsS,await signIn('oagent')]){
    assert.equal((await clientsOf(S,ours.id)).status,403);
    assert.equal((await call(S,'GET','/admin/own-realms')).status,403);
  }
  assert.equal((await call(await signIn('hadmin'),'GET','/inboxes/ours/api/label-board')).status,403);
  assert.ok(hadmin.id);
  // Untagged again: closed again.
  assert.equal((await call(boss,'POST','/admin/subscriptions/'+ours.id+'/own',{own:false})).status,200);
  assert.equal((await clientsOf(boss,ours.id)).status,404);
  assert.equal((await call(boss,'GET','/inboxes/ours/api/label-board')).status,403);
});
