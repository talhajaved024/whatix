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

// The Chat tab's campaign filter (8 December 2026): GET /api/label-chats/:label answers a
// label's chats a page at a time, newest activity first, from the server's shared copies,
// instead of the browser reading the whole label and looking up every linked ID itself.
test('a campaign\'s chats come 20 at a time, newest first, without asking WhatsApp per member',{timeout:60000},async t=>{
  const now=Math.floor(Date.now()/1000);
  // 45 customers under "Hot": 42 by phone, 3 by linked ID (two known to WhatsApp's list).
  const phones=Array.from({length:42},(_,i)=>String(923001000000+i));
  const members=[...phones.map(p=>({id:p+'@c.us'})),{id:'7001@lid'},{id:'7002@lid'},{id:'7003@lid'}];
  // Chat activity: customer i was last active i minutes ago; linked ID 7001 most recently of all.
  const overview=[...phones.map((p,i)=>({id:p+'@c.us',name:'Customer '+i,_chat:{t:now-60*i},lastMessage:{id:'false_'+p+'@c.us_M'+i,body:'hello '+i,timestamp:now-60*i,fromMe:false,_data:{type:'chat'}}})),
    {id:'7001@lid',name:'Linked one',_chat:{t:now+30},lastMessage:{id:'false_7001@lid_L1',body:'from lid',timestamp:now+30,fromMe:false,_data:{type:'chat'}}}];
  // WhatsApp keeps these under Archived: customers 3 and 30, the linked-ID chat, and a group.
  for(const chat of overview)if(['923001000003@c.us','923001000030@c.us','7001@lid'].includes(chat.id))chat._chat.archived=true;
  overview.push({id:'120363000000000009@g.us',name:'Old group',_chat:{t:now-5,archived:true},lastMessage:{id:'false_120363000000000009@g.us_G1_1@c.us',body:'g',timestamp:now-5,fromMe:false,_data:{type:'chat'}}});
  const asked=[];
  const waha=createServer((req,res)=>{
    const url=new URL(req.url,'http://x'),path=url.pathname;
    asked.push(path);
    res.setHeader('Content-Type','application/json');
    if(path==='/api/sessions')return res.end(JSON.stringify([{name:'main',status:'WORKING',me:{id:'15550001111@c.us',pushName:'main'}}]));
    if(path==='/api/sessions/main')return res.end(JSON.stringify({name:'main',status:'WORKING',me:{id:'15550001111@c.us',pushName:'main'}}));
    if(path==='/api/main/labels')return res.end(JSON.stringify([{id:'1',name:'Hot'},{id:'2',name:'Cold'}]));
    if(path==='/api/main/labels/1/chats')return res.end(JSON.stringify(members));
    if(path==='/api/main/labels/2/chats')return res.end('[]');
    if(path==='/api/main/lids')return res.end(JSON.stringify(Number(url.searchParams.get('offset'))?[]:[{lid:'7001@lid',pn:'923009990001@c.us'},{lid:'7002@lid',pn:'923009990002@c.us'}]));
    if(path==='/api/main/chats/overview')return res.end(JSON.stringify(Number(url.searchParams.get('offset'))?[]:overview));
    res.end(/messages|contacts/.test(path)?'[]':'{}');
  });
  waha.listen(0,'127.0.0.1');await once(waha,'listening');
  t.after(()=>waha.close());
  const directory=await mkdtemp(join(tmpdir(),'wa-label-chats-'));
  const password=randomUUID();
  const child=spawn(process.execPath,['src/server.js'],{env:{...process.env,PORT:'0',NODE_ENV:'test',AWAY_REPLIES_ENABLED:'false',BUSY_REPLIES_ENABLED:'false',
    ADMIN_USERNAME:'tester',ADMIN_PASSWORD:password,USER_WORKBOOK_PATH:join(directory,'users.xlsx'),WHATIX_DB_PATH:join(directory,'whatix.db'),
    APP_USERS_JSON:'[]',JWT_ACCESS_SECRET:randomUUID(),JWT_REFRESH_SECRET:randomUUID(),
    WAHA_API_KEY:'fixture',WAHA_URL:'http://127.0.0.1:'+waha.address().port,WAHA_SESSION:'main'},stdio:['ignore','pipe','inherit']});
  t.after(async()=>{
    if(child.exitCode===null && child.signalCode===null){const exited=once(child,'exit');child.kill();await exited;}
    await rm(directory,{recursive:true,force:true});
  });
  const [line]=await once(createInterface({input:child.stdout}),'line');
  const base='http://127.0.0.1:'+line.match(/listening on (\d+)/)[1]+'/api';
  const login=async username=>{
    const response=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({credentials:Buffer.from(JSON.stringify({username,password})).toString('base64')})});
    assert.equal(response.status,200,username);
    return response.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
  };
  const call=async(cookie,method,path,body,headers={})=>{
    const response=await fetch(base+path,{method,headers:{Cookie:cookie,'Content-Type':'application/json',...headers},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:response.status,body:await response.json().catch(()=>null)};
  };
  const boss=await login('tester');
  // The chat list in memory first (as when anyone has opened the Chat tab).
  assert.equal((await call(boss,'GET','/chat-list?limit=5')).status,200);
  const first=await call(boss,'GET','/label-chats/1');
  assert.equal(first.status,200);
  // Newest first: the linked ID last active a moment ago (resolved to its phone), then customers 0, 1, 2...
  assert.deepEqual(first.body.members.slice(0,4),['923009990001','923001000000','923001000001','923001000002']);
  assert.equal(first.body.members.length,20);
  assert.deepEqual([first.body.total,first.body.count,first.body.next],[45,45,20]);
  // Each listed chat's row, as the chat list answers it (the linked-ID chat under its own ID, with its phone).
  assert.equal(first.body.chats.length,20);
  assert.equal(first.body.chats[0].id,'7001@lid');
  assert.deepEqual(first.body.phones,{7001:'923009990001'});
  // The next pages, until none is left; every customer once.
  const second=await call(boss,'GET','/label-chats/1?offset=20&limit=20');
  const third=await call(boss,'GET','/label-chats/1?offset=40&limit=20');
  assert.deepEqual([second.body.next,third.body.next,third.body.members.length],[40,null,5]);
  const all=[...first.body.members,...second.body.members,...third.body.members];
  assert.equal(new Set(all).size,45);
  // An unresolved linked ID is listed as such, at the end (no activity known).
  assert.ok(third.body.members.includes('7003@lid'));
  // Every member at once, for the campaign composer: the same keys.
  const everyone=await call(boss,'GET','/label-chats/1?all=1');
  assert.deepEqual([everyone.body.members.length,everyone.body.total],[45,45]);
  assert.deepEqual(new Set(everyone.body.members),new Set(all));
  // The label was read from WhatsApp once for all these pages, and each linked ID looked up
  // at most once (by the server, shared and remembered), never per page or per browser.
  assert.equal(asked.filter(path=>path==='/api/main/labels/1/chats').length,1);
  for(const lid of ['7001','7002','7003'])assert.ok(asked.filter(path=>path==='/api/main/lids/'+lid).length<=1,lid);
  const before=asked.length;
  await call(boss,'GET','/label-chats/1?offset=20');
  assert.equal(asked.length,before,'a page more asks WhatsApp nothing');
  // Bad requests; an unknown label.
  for(const query of ['?limit=0','?limit=51','?offset=-1','?limit=x'])assert.equal((await call(boss,'GET','/label-chats/1'+query)).status,400,query);
  assert.equal((await call(boss,'GET','/label-chats/a..b')).status,400);
  assert.equal((await call(boss,'GET','/label-chats/99')).status,404);
  // A regular user: only their own customers, and the label's whole count to explain the rest.
  const made=await call(boss,'POST','/admin/users',{username:'ali',password,name:'Ali',phoneNumber:923001110555});
  assert.equal(made.status,201);
  await completePasswordSetup(base,'ali',password);
  const number={'X-Campaign-Phone':'15550001111'};
  assert.equal((await call(boss,'PUT','/campaign-grants/'+made.body.id,{labels:['1'],contacts:[]},number)).status<300,true);
  for(const phone of ['923001000005','923001000030'])
    assert.equal((await call(boss,'POST','/campaign-contacts',{phoneNumber:Number(phone),username:'ali'},number)).status<300,true);
  const ali=await login('ali');
  const mine=await call(ali,'GET','/label-chats/1');
  assert.equal(mine.status,200);
  assert.deepEqual([mine.body.members,mine.body.count,mine.body.total,mine.body.next],[['923001000005','923001000030'],2,45,null]);
  assert.deepEqual(mine.body.chats.map(c=>c.id),['923001000005@c.us','923001000030@c.us']);
  assert.deepEqual((await call(ali,'GET','/label-chats/1?all=1')).body.members,['923001000005','923001000030']);
  // A label not given to them: refused.
  assert.equal((await call(ali,'GET','/label-chats/2')).status,403);

  // The Archive filter: the customers WhatsApp keeps under Archived, newest first, from the
  // same copy (WhatsApp is not asked); the linked-ID chat under its phone; never a group.
  const asks=asked.length;
  const filed=await call(boss,'GET','/archived-chats');
  assert.equal(filed.status,200);
  assert.deepEqual(filed.body.members,['923009990001','923001000003','923001000030']);
  assert.deepEqual(filed.body.chats.map(c=>c.id),['7001@lid','923001000003@c.us','923001000030@c.us']);
  assert.deepEqual([filed.body.total,filed.body.count,filed.body.next,filed.body.phones],[3,3,null,{7001:'923009990001'}]);
  assert.equal(filed.body.chats[1]._chat.archived,true);
  const paged=await call(boss,'GET','/archived-chats?limit=2&offset=2');
  assert.deepEqual([paged.body.members,paged.body.next],[['923001000030'],null]);
  assert.equal((await call(boss,'GET','/archived-chats?limit=2')).body.next,2);
  // Every archived customer at once (the browser leaves them out of the normal list), and
  // the chat list's own pages no longer carry them.
  assert.deepEqual((await call(boss,'GET','/archived-chats?all=1')).body,{members:['923009990001','923001000003','923001000030'],total:3});
  const normal=[];
  for(let offset=0;offset!==null;){const page=(await call(boss,'GET','/chat-list?limit=50&offset='+offset)).body;normal.push(...page.chats.map(c=>c.id));offset=page.next;}
  assert.equal(normal.length,40);
  for(const id of ['7001@lid','923001000003@c.us','923001000030@c.us','120363000000000009@g.us'])assert.equal(normal.includes(id),false,id);
  assert.equal(asked.length,asks,'the archived list asks WhatsApp nothing');
  for(const query of ['?limit=0','?limit=51','?offset=-1','?limit=x'])assert.equal((await call(boss,'GET','/archived-chats'+query)).status,400,query);
  // A regular user: only their own customers' archived chats. Signed out: refused.
  const own=await call(ali,'GET','/archived-chats');
  assert.deepEqual([own.status,own.body.members,own.body.total],[200,['923001000030'],1]);
  assert.deepEqual((await call(ali,'GET','/archived-chats?all=1')).body.members,['923001000030']);
  assert.equal((await call('','GET','/archived-chats')).status,401);
});
