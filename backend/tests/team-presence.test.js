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
import { WebSocket } from 'ws';
import { completePasswordSetup } from './test-database.js';

// One "online" for the Users list and the team chat, and both ranked by the realm's
// hierarchy (8 December 2026). Reported: in an Outsider's realm the Users list said a
// Manager was online while the team chat said offline (the Users list counted a sign-in
// whose app was closed), and the lists were not ordered Main Admin, Managers, Agents.
test('the Users list and the team chat agree on who is online, ranked Main Admin, Managers, Agents',{timeout:60000},async t=>{
  const numbers={main:'15550001111',second:'15550002222'};
  const row=name=>({name,status:'WORKING',me:{id:numbers[name]+'@c.us',pushName:name}});
  const waha=createServer((req,res)=>{
    const path=req.url.split('?')[0];
    res.setHeader('Content-Type','application/json');
    if(path==='/api/sessions')return res.end(JSON.stringify(Object.keys(numbers).map(row)));
    const session=/^\/api\/sessions\/([\w-]+)(\/me)?$/.exec(path);
    if(session && numbers[session[1]])return res.end(JSON.stringify(session[2]?row(session[1]).me:row(session[1])));
    res.end(/overview|labels|messages|contacts/.test(path)?'[]':'{}');
  });
  waha.listen(0,'127.0.0.1');await once(waha,'listening');
  t.after(()=>waha.close());
  const directory=await mkdtemp(join(tmpdir(),'wa-team-presence-'));
  const password=randomUUID();
  const child=spawn(process.execPath,['src/server.js'],{env:{...process.env,PORT:'0',NODE_ENV:'test',AWAY_REPLIES_ENABLED:'false',BUSY_REPLIES_ENABLED:'false',
    ADMIN_USERNAME:'tester',ADMIN_PASSWORD:password,USER_WORKBOOK_PATH:join(directory,'users.xlsx'),WHATIX_DB_PATH:join(directory,'whatix.db'),
    APP_USERS_JSON:'[]',JWT_ACCESS_SECRET:randomUUID(),JWT_REFRESH_SECRET:randomUUID(),FRONTEND_ORIGIN:'http://app.test',
    WAHA_API_KEY:'fixture',WAHA_URL:'http://127.0.0.1:'+waha.address().port,WAHA_SESSION:'main'},stdio:['ignore','pipe','inherit']});
  const sockets=[];
  t.after(async()=>{
    for(const ws of sockets)ws.terminate();
    if(child.exitCode===null && child.signalCode===null){const exited=once(child,'exit');child.kill();await exited;}
    await rm(directory,{recursive:true,force:true});
  });
  const [line]=await once(createInterface({input:child.stdout}),'line');
  const port=line.match(/listening on (\d+)/)[1];
  const base='http://127.0.0.1:'+port+'/api';
  const login=async username=>{
    const response=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({credentials:Buffer.from(JSON.stringify({username,password})).toString('base64')})});
    assert.equal(response.status,200,username);
    return response.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
  };
  const call=async(cookie,method,path,body)=>{
    const response=await fetch(base+path,{method,headers:{Cookie:cookie,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:response.status,body:await response.json().catch(()=>null)};
  };
  let phone=923001110100;
  const make=async(cookie,username,name,extra={})=>{
    const made=await call(cookie,'POST','/admin/users',{username,password,name,phoneNumber:phone++,...extra});
    assert.equal(made.status,201,username+' '+JSON.stringify(made.body));
    await completePasswordSetup(base,username,password);
  };
  // The Outsider's name sorts after their Manager's and Agents': rank, not the alphabet, puts them first.
  const boss=await login('tester');
  await make(boss,'zed','Zed Main',{category:'outsider',sessions:['second']});
  const zed=await login('zed');
  await make(zed,'aamir','Aamir Manager',{category:'admin',sessions:['second']});
  await make(zed,'carl','Carl Agent');
  await make(zed,'bilal','Bilal Agent');
  const [aamir,bilal]=[await login('aamir'),await login('bilal')];
  await login('carl');
  const chat=cookie=>new Promise((done,fail)=>{
    const ws=new WebSocket('ws://127.0.0.1:'+port+'/api/team-chat',{headers:{Cookie:cookie,Origin:'http://app.test'}});
    sockets.push(ws);ws.events=[];
    ws.on('message',raw=>{const message=JSON.parse(raw);ws.events.push(message);if(message.type==='hello')done(ws);});
    ws.on('error',fail);
  });
  const contacts=ws=>new Promise(done=>{
    const from=ws.events.length;ws.send(JSON.stringify({type:'roster'}));
    const timer=setInterval(()=>{const answer=ws.events.slice(from).find(e=>e.type==='contacts');if(answer){clearInterval(timer);done(answer.contacts);}},20);
  });
  // The Main Admin and one Agent have the app open; the Manager and the other Agent are signed in with it closed.
  const zedChat=await chat(zed);
  await chat(bilal);
  const users=await call(zed,'GET','/admin/users');
  assert.deepEqual(users.body.users.map(u=>[u.username,u.online,u.sessionId!=null]),
    [['zed',true,true],['aamir',false,true],['bilal',true,true],['carl',false,true]]);
  assert.deepEqual([users.body.summary.online,users.body.summary.signedIn],[2,4]);
  // The team chat says the same, and gives each person's tier (the browser ranks and names them by it).
  const roster=await contacts(zedChat);
  assert.deepEqual(roster.map(c=>[c.username,c.tier,c.online]).sort(),
    [['aamir','manager',false],['bilal','agent',true],['carl','agent',false],['tester','super',false]]);
  assert.ok(roster.every(c=>Object.keys(c).sort().join()==='id,name,online,role,tier,username'),'nothing else about an account is sent');
  // The Manager opens the app: online in both.
  const aamirChat=await chat(aamir);
  assert.equal((await call(zed,'GET','/admin/users')).body.users.find(u=>u.username==='aamir').online,true);
  assert.equal((await contacts(zedChat)).find(c=>c.username==='aamir').online,true);
  assert.equal((await contacts(aamirChat)).find(c=>c.username==='zed').tier,'main');
  // ...and closes it without signing out: still signed in, offline in both.
  aamirChat.close();await new Promise(done=>setTimeout(done,300));
  const after=(await call(zed,'GET','/admin/users')).body.users.find(u=>u.username==='aamir');
  assert.deepEqual([after.online,after.sessionId!=null],[false,true]);
  assert.equal((await contacts(zedChat)).find(c=>c.username==='aamir').online,false);
  // The Super Admin's Outsiders list ranks each realm's people the same way.
  const outsiders=await call(boss,'GET','/admin/users?scope=outsiders');
  assert.deepEqual(outsiders.body.users[0].members.map(u=>u.username),['aamir','bilal','carl']);
});
