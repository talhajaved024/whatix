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

// Tasks: admins assign them to regular users of their realm; a user works on their own.
test('tasks go from admins to regular users, inside one realm', {timeout:60000}, async t => {
  const numbers={'realm-main':'15550001111',second:'15550002222'};
  const row=name=>({name,status:'WORKING',me:{id:numbers[name]+'@c.us'}});
  const waha=createServer((req,res)=>{
    const path=req.url.split('?')[0];
    if(req.url==='/api/sessions?all=true')return res.end(JSON.stringify(Object.keys(numbers).map(row)));
    const session=/^\/api\/sessions\/([\w-]+)$/.exec(path)?.[1];
    if(session && numbers[session])return res.end(JSON.stringify(row(session)));
    if(/^\/api\/[\w-]+\/labels$/.test(path))return res.end('[]');
    res.writeHead(404);res.end('{}');
  });
  waha.listen(0,'127.0.0.1');await once(waha,'listening');
  t.after(()=>waha.close());
  const directory=await mkdtemp(join(tmpdir(),'wa-tasks-'));
  const password=randomUUID(),dbPath=join(directory,'whatix.db');
  const child=spawn(process.execPath,['src/server.js'],{env:{...process.env,PORT:'0',NODE_ENV:'test',AWAY_REPLIES_ENABLED:'false',BUSY_REPLIES_ENABLED:'false',
    ADMIN_USERNAME:'tester',ADMIN_PASSWORD:password,USER_WORKBOOK_PATH:join(directory,'users.xlsx'),WHATIX_DB_PATH:dbPath,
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
    return {Cookie:response.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ')};
  }
  const call=async(who,method,path,body,phone)=>{
    const response=await fetch(base+path,{method,headers:{Cookie:who.Cookie,'Content-Type':'application/json',...(phone?{'X-Campaign-Phone':phone}:{})},body:body===undefined?undefined:JSON.stringify(body)});
    const text=await response.text();
    let json=null;try{json=JSON.parse(text);}catch{ /* no body */ }
    return {status:response.status,body:json};
  };
  const account=(username,extra)=>({username,password,name:username.toUpperCase(),phoneNumber:923001110000+username.length*7+username.charCodeAt(0),...extra});

  const boss=await signIn('tester');
  const make=async(who,name,extra)=>{
    const made=await call(who,'POST','/admin/users',account(name,extra));
    assert.equal(made.status,201,'register '+name);
    await completePasswordSetup(base,name,password);
    return made.body;
  };
  const ali=await make(boss,'ali'),bea=await make(boss,'bea');
  const hadmin=await make(boss,'hadmin',{category:'admin',sessions:['realm-main']});
  const out=await make(boss,'out1',{category:'outsider',sessions:['second']});
  const outsider=await signIn('out1');
  const oscar=await make(outsider,'oscar');
  const main='15550001111',theirs='15550002222';
  const aliS=await signIn('ali'),beaS=await signIn('bea'),adminS=await signIn('hadmin'),oscarS=await signIn('oscar');
  const list=async(who,query='')=>(await call(who,'GET','/tasks'+query)).body.tasks.map(t=>t.id).sort((a,b)=>a-b);

  // Only admins create tasks, for regular users of their own realm.
  assert.equal((await call(aliS,'POST','/tasks',{title:'Mine',assigneeId:ali.id})).status,403);
  assert.equal((await call(boss,'POST','/tasks',{title:'  ',assigneeId:ali.id})).status,400);
  assert.equal((await call(boss,'POST','/tasks',{title:'No one'})).status,400);
  assert.equal((await call(boss,'POST','/tasks',{title:'Other realm',assigneeId:oscar.id})).status,422);
  assert.equal((await call(boss,'POST','/tasks',{title:'Bad',assigneeId:ali.id,priority:'asap'})).status,400);
  const t1=(await call(boss,'POST','/tasks',{title:' Call the new leads ',description:'Before Friday',assigneeId:ali.id,priority:'urgent',dueDate:'2026-12-04',
    checklist:[{text:'Open the list'},{text:'Call each one'}]})).body;
  assert.deepEqual([t1.title,t1.status,t1.priority,t1.dueDate,t1.assignee.username,t1.createdBy,t1.seen,t1.checklist.map(i=>i.done)],
    ['Call the new leads','todo','urgent','2026-12-04','ali','tester',false,[false,false]]);
  const t2=(await call(adminS,'POST','/tasks',{title:'Update prices',assigneeId:bea.id})).body;
  const t3=(await call(outsider,'POST','/tasks',{title:'Realm task',assigneeId:oscar.id})).body;

  // Who sees which tasks.
  assert.deepEqual(await list(aliS),[t1.id]);
  assert.deepEqual(await list(aliS,'?user='+bea.id),[t1.id]);
  assert.deepEqual(await list(boss),[t1.id,t2.id]);
  assert.deepEqual(await list(adminS,'?user='+bea.id),[t2.id]);
  assert.equal((await call(boss,'GET','/tasks?user='+oscar.id)).status,400);
  assert.deepEqual(await list(outsider),[t3.id]);
  assert.deepEqual(await list(oscarS),[t3.id]);
  assert.equal((await call(beaS,'GET','/tasks/'+t1.id)).status,404);
  assert.equal((await call(boss,'GET','/tasks/'+t3.id)).status,404);
  // The head of a realm may give tasks to the admins under them too; another admin only to regular users.
  assert.deepEqual((await call(boss,'GET','/tasks')).body.users.map(u=>[u.username,!!u.isAdmin]),[['hadmin',true],['ali',false],['bea',false]]);
  assert.deepEqual((await call(adminS,'GET','/tasks')).body.users.map(u=>[u.username,!!u.self]),[['hadmin',true],['ali',false],['bea',false]]);

  // The bell: new to the assignee until they look at it.
  const unseen=async who=>(await call(who,'GET','/tasks/unseen')).body.tasks.map(t=>t.id);
  assert.deepEqual(await unseen(aliS),[t1.id]);
  assert.deepEqual(await unseen(boss),[]);
  assert.equal((await call(aliS,'POST','/tasks/seen',{id:t1.id})).status,204);
  assert.deepEqual(await unseen(aliS),[]);

  // The assignee moves it along and ticks the checklist; nothing else.
  assert.equal((await call(aliS,'PATCH','/tasks/'+t1.id,{status:'in_progress'})).body.status,'in_progress');
  assert.equal((await call(aliS,'PATCH','/tasks/'+t1.id,{status:'later'})).status,400);
  assert.equal((await call(aliS,'PATCH','/tasks/'+t1.id,{title:'Easier'})).status,403);
  assert.equal((await call(aliS,'PATCH','/tasks/'+t1.id,{priority:'low'})).status,403);
  assert.equal((await call(aliS,'DELETE','/tasks/'+t1.id)).status,403);
  assert.equal((await call(beaS,'PATCH','/tasks/'+t1.id,{status:'done'})).status,404);
  const ticked=(await call(aliS,'PATCH','/tasks/'+t1.id,{check:{id:t1.checklist[0].id,done:true}})).body;
  assert.deepEqual(ticked.checklist.map(i=>i.done),[true,false]);
  assert.equal((await call(aliS,'PATCH','/tasks/'+t1.id,{check:{id:'nope',done:true}})).status,400);
  const done=(await call(aliS,'PATCH','/tasks/'+t1.id,{status:'done'})).body;
  assert.equal(done.status==='done' && typeof done.doneAt==='string',true);
  assert.equal((await call(aliS,'PATCH','/tasks/'+t1.id,{status:'todo'})).body.doneAt,null);

  // Comments: the assignee and the admins of the realm.
  assert.equal((await call(aliS,'POST','/tasks/'+t1.id+'/comments',{body:' Half of them answered '})).status,201);
  assert.equal((await call(adminS,'POST','/tasks/'+t1.id+'/comments',{body:'Good, finish today'})).status,201);
  assert.equal((await call(beaS,'POST','/tasks/'+t1.id+'/comments',{body:'x'})).status,404);
  assert.equal((await call(aliS,'POST','/tasks/'+t1.id+'/comments',{body:''})).status,400);
  const full=(await call(aliS,'GET','/tasks/'+t1.id)).body;
  assert.deepEqual(full.thread.map(c=>[c.body,c.author,c.mine]),[['Half of them answered','ALI',true],['Good, finish today','HADMIN',false]]);
  assert.equal((await call(aliS,'GET','/tasks')).body.tasks[0].comments,2);

  // An admin edits everything; giving it to someone else makes it new to them.
  const edited=(await call(adminS,'PATCH','/tasks/'+t1.id,{title:'Call the leads',priority:'high',dueDate:null,assigneeId:bea.id,
    checklist:[{id:t1.checklist[0].id,text:'Open the list',done:true},{text:'Report back'}]})).body;
  assert.deepEqual([edited.title,edited.priority,edited.dueDate,edited.assignee.username,edited.checklist.map(i=>i.text)],
    ['Call the leads','high',null,'bea',['Open the list','Report back']]);
  assert.deepEqual(await list(aliS),[]);
  assert.deepEqual(await unseen(beaS),[t1.id,t2.id].sort((a,b)=>b-a));
  assert.equal((await call(beaS,'POST','/tasks/seen',{})).status,204);
  assert.deepEqual(await unseen(beaS),[]);
  assert.equal((await call(outsider,'PATCH','/tasks/'+t1.id,{title:'x'})).status,404);
  assert.equal((await call(outsider,'DELETE','/tasks/'+t1.id)).status,404);
  assert.equal((await call(adminS,'DELETE','/tasks/'+t2.id)).status,204);
  assert.deepEqual(await list(boss),[t1.id]);
  // The hierarchy. The Super Admin gives his admin a task; the admin works on it like any assignee.
  {
    const before=await list(adminS);
    const up=await call(boss,'POST','/tasks',{title:'Review the team',assigneeId:hadmin.id,checklist:[{text:'Step'}]});
    assert.equal(up.status,201);
    assert.equal(up.body.mine,false);
    assert.deepEqual(await unseen(adminS),[up.body.id]);                                  // it rings the admin's bell
    assert.deepEqual(await list(adminS,'?user='+hadmin.id),[up.body.id]);                 // "(me)" in their filter
    assert.deepEqual(await list(adminS),[...before,up.body.id]);
    assert.deepEqual(await list(boss,'?user='+hadmin.id),[up.body.id]);
    assert.equal((await call(adminS,'GET','/tasks/'+up.body.id)).body.mine,true);
    assert.equal((await call(adminS,'POST','/tasks/seen',{id:up.body.id})).status,204);
    assert.deepEqual(await unseen(adminS),[]);
    assert.equal((await call(adminS,'PATCH','/tasks/'+up.body.id,{status:'in_progress',check:{id:up.body.checklist[0].id,done:true}})).body.status,'in_progress');
    assert.equal((await call(adminS,'POST','/tasks/'+up.body.id+'/comments',{body:'On it'})).status,201);
    assert.equal((await call(adminS,'PATCH','/tasks/'+up.body.id,{title:'Easier'})).status,403);   // not theirs to edit
    assert.equal((await call(adminS,'PATCH','/tasks/'+up.body.id,{assigneeId:ali.id})).status,403);
    assert.equal((await call(adminS,'DELETE','/tasks/'+up.body.id)).status,403);
    assert.equal((await call(aliS,'GET','/tasks/'+up.body.id)).status,404);                        // a user never sees an admin's task
    // An admin gives tasks downward only: not to themselves, the Super Admin or another realm.
    const tester=(await call(boss,'GET','/admin/users')).body.users.find(u=>u.username==='tester');
    for(const id of [hadmin.id,tester.id,oscar.id,out.id])assert.equal((await call(adminS,'POST','/tasks',{title:'Up',assigneeId:id})).status,422);
    assert.equal((await call(boss,'POST','/tasks',{title:'Self',assigneeId:tester.id})).status,422);
    assert.equal((await call(boss,'POST','/tasks',{title:'Across',assigneeId:out.id})).status,422);
    // An Outsider heads their realm the same way: their Sub-Admin and users, and the Sub-Admin only the users.
    const sub=await make(outsider,'osub',{category:'admin',sessions:['second']});
    const subS=await signIn('osub');
    assert.deepEqual((await call(outsider,'GET','/tasks')).body.users.map(u=>u.username),['osub','oscar']);
    assert.deepEqual((await call(subS,'GET','/tasks')).body.users.map(u=>u.username),['osub','oscar']);
    const theirsUp=await call(outsider,'POST','/tasks',{title:'Realm task',assigneeId:sub.id});
    assert.equal(theirsUp.status,201);
    assert.deepEqual(await unseen(subS),[theirsUp.body.id]);
    assert.equal((await call(subS,'POST','/tasks',{title:'Up',assigneeId:out.id})).status,422);
    assert.equal((await call(subS,'POST','/tasks',{title:'Down',assigneeId:oscar.id})).status,201);
    for(const who of [boss,adminS,aliS])assert.equal((await call(who,'GET','/tasks/'+theirsUp.body.id)).status,404);   // another realm
    assert.equal((await call(boss,'DELETE','/tasks/'+up.body.id)).status,204);
  }
  // A task goes with its assignee's account.
  assert.equal((await call(boss,'DELETE','/admin/users/'+bea.id)).status,204);
  assert.deepEqual(await list(boss),[]);
});
