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
import { receivedDate } from '../src/offline-requirements.js';
import { connectDatabase } from '../src/sqlite.js';
import { canMessage } from '../src/team-chat.js';
import { completePasswordSetup } from './test-database.js';

// An Outsider is an admin with a realm of their own: their own WhatsApp number
// and their own users. Nothing crosses between that realm and the Super
// Admin's organisation, in either direction.
test('an Outsider works in a realm of their own', {timeout:60000}, async t => {
  const numbers={'realm-main':'15550001111',second:'15550002222',third:'15550003333'};
  const row=name=>({name,status:'WORKING',me:{id:numbers[name]+'@c.us'}});
  const waha=createServer((req,res)=>{
    const path=req.url.split('?')[0];
    if(req.url==='/api/sessions?all=true')return res.end(JSON.stringify(Object.keys(numbers).map(row)));
    const session=/^\/api\/sessions\/([\w-]+)$/.exec(path)?.[1];
    if(session && numbers[session])return res.end(JSON.stringify(row(session)));
    const chats=/^\/api\/([\w-]+)\/chats\/overview$/.exec(path)?.[1];
    if(chats && numbers[chats])return res.end(JSON.stringify([{id:chats+'-customer@c.us'}]));
    if(/^\/api\/[\w-]+\/labels$/.test(path))return res.end('[]');
    res.writeHead(404);res.end('{}');
  });
  waha.listen(0,'127.0.0.1');await once(waha,'listening');
  t.after(()=>waha.close());
  const directory=await mkdtemp(join(tmpdir(),'wa-realms-'));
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
    return {Cookie:response.headers.getSetCookie().map(c=>c.split(';')[0]).join('; '),identity:await response.json()};
  }
  const call=async(who,method,path,body,phone)=>{
    const response=await fetch(base+path,{method,headers:{Cookie:who.Cookie,'Content-Type':'application/json',...(phone?{'X-Campaign-Phone':phone}:{})},body:body===undefined?undefined:JSON.stringify(body)});
    const text=await response.text();
    let json=null;try{json=JSON.parse(text);}catch{ /* no body */ }
    return {status:response.status,body:json};
  };
  const account=(username,extra)=>({username,password,name:username.toUpperCase(),phoneNumber:923001110000+username.length*7+username.charCodeAt(0),...extra});
  const sessionsOf=async who=>(await call(who,'GET','/my-campaigns')).body.sessions.map(s=>s.name).sort();
  const usernames=async(who,query='')=>(await call(who,'GET','/admin/users'+query)).body.users.map(u=>u.username).sort();

  const boss=await signIn('tester');
  assert.equal(boss.identity.realm,0);
  // The Super Admin's own organisation: an admin and a regular user.
  assert.equal((await call(boss,'POST','/admin/users',account('hadmin',{category:'admin'}))).status,201);
  const huser=(await call(boss,'POST','/admin/users',account('huser',{category:'user'}))).body;
  assert.equal(huser.isAdmin,false);
  await completePasswordSetup(base,'hadmin',password);
  const hadmin=await signIn('hadmin');
  const hadminId=(await call(boss,'GET','/admin/users')).body.users.find(u=>u.username==='hadmin').id;
  // An admin opens no number until the Super Admin allots one: nothing reaches them on its own.
  assert.deepEqual(await sessionsOf(hadmin),[]);
  assert.deepEqual((await call(hadmin,'GET','/admin/whatsapp-numbers')).body.sessions,[]);
  assert.equal((await call(hadmin,'GET','/realm-main/chats/overview')).status,403);
  assert.equal((await call(hadmin,'GET','/inboxes/third/api/third/chats/overview')).status,403);
  assert.deepEqual(await sessionsOf(boss),['realm-main','second','third']);
  // Only the Super Admin allots, only to admins, and only numbers of his own.
  assert.equal((await call(hadmin,'PUT','/admin/users/'+hadminId+'/numbers',{sessions:['third']})).status,403);
  assert.equal((await call(boss,'PUT','/admin/users/'+huser.id+'/numbers',{sessions:['third']})).status,422);
  const allotted=await call(boss,'PUT','/admin/users/'+hadminId+'/numbers',{sessions:['realm-main','third']});
  assert.equal(allotted.status,200);
  assert.deepEqual(allotted.body.numbers.map(n=>n.session),['realm-main','third']);
  assert.deepEqual(await sessionsOf(hadmin),['realm-main','third']);
  assert.equal((await call(hadmin,'GET','/inboxes/second/api/second/chats/overview')).status,403);   // not allotted to them
  // An admin registered together with their numbers; this one never gets the main number.
  assert.equal((await call(boss,'POST','/admin/users',account('hadmin2',{category:'admin',sessions:['nowhere','third']}))).status,201);
  await completePasswordSetup(base,'hadmin2',password);
  const hadmin2=await signIn('hadmin2');
  assert.deepEqual(await sessionsOf(hadmin2),['nowhere','third'].filter(name=>numbers[name]));
  assert.equal((await call(hadmin2,'GET','/realm-main/chats/overview')).status,403);
  assert.equal((await call(hadmin,'POST','/admin/users',account('hadmin3',{category:'admin'}))).status,403);   // admins do not make admins

  // Registering an Outsider needs a number that is on Whatix and is not the main one.
  assert.equal((await call(boss,'POST','/admin/users',account('out1',{category:'outsider'}))).status,400);
  assert.equal((await call(boss,'POST','/admin/users',account('out1',{category:'outsider',session:'realm-main'}))).status,400);
  assert.equal((await call(boss,'POST','/admin/users',account('out1',{category:'outsider',session:'nowhere'}))).status,422);
  assert.equal((await call(boss,'POST','/admin/users',account('out1',{category:'pilot'}))).status,400);
  // Only the Super Admin registers one, and only they see which numbers can be allotted.
  assert.equal((await call(hadmin,'POST','/admin/users',account('out1',{category:'outsider',session:'second'}))).status,403);
  assert.equal((await call(hadmin,'GET','/admin/outsider-numbers')).status,403);
  // The main number is listed last and marked, never offered.
  assert.deepEqual((await call(boss,'GET','/admin/outsider-numbers')).body.numbers.map(n=>[n.name,n.phone,n.outsider,n.main]),
    [['second','15550002222',null,false],['third','15550003333',null,false],['realm-main','15550001111',null,true]]);

  const out1=(await call(boss,'POST','/admin/users',account('out1',{category:'outsider',session:'second'}))).body;
  assert.equal(out1.isOutsider,true);
  assert.equal(out1.isAdmin,true);
  assert.equal(out1.realm,out1.id);
  // A number belongs to one Outsider: a second registration with it fails as a whole.
  assert.equal((await call(boss,'POST','/admin/users',account('out2',{category:'outsider',session:'second'}))).status,409);
  assert.equal((await call(boss,'GET','/admin/username-availability?username=out2')).body.available,true);
  assert.equal((await call(boss,'GET','/admin/outsider-numbers')).body.numbers[0].outsider.username,'out1');

  await completePasswordSetup(base,'out1',password);
  const outsider=await signIn('out1');
  assert.equal(outsider.identity.role,'admin');
  assert.equal(outsider.identity.realm,out1.id);

  // Numbers: the Outsider has theirs and nothing else; nobody else has theirs.
  assert.deepEqual(await sessionsOf(outsider),['second']);
  assert.deepEqual((await call(outsider,'GET','/admin/whatsapp-numbers')).body.sessions.map(s=>s.name),['second']);
  assert.deepEqual((await call(outsider,'GET','/inboxes/second/api/second/chats/overview')).body,[{id:'second-customer@c.us'}]);
  assert.equal((await call(outsider,'GET','/realm-main/chats/overview')).status,403);
  assert.equal((await call(outsider,'GET','/inbox-availability')).status,403);
  assert.equal((await call(outsider,'GET','/inboxes/third/api/third/chats/overview')).status,403);
  assert.equal((await call(outsider,'GET','/admin/waha-ui/')).status,403);
  assert.equal(outsider.identity.realmOwner,true);
  assert.equal(hadmin.identity.realmOwner,false);
  for(const who of [hadmin,boss]){
    assert.deepEqual(await sessionsOf(who),['realm-main','third']);
    assert.deepEqual((await call(who,'GET','/admin/whatsapp-numbers')).body.sessions.map(s=>s.name).sort(),['realm-main','third']);
    assert.equal((await call(who,'GET','/inboxes/second/api/second/chats/overview')).status,403);
    assert.equal((await call(who,'GET','/inboxes/second/api/inbox-availability')).status,403);
    assert.equal((await call(who,'GET','/inboxes/third/api/third/chats/overview')).status,200);
  }

  // Users: the Outsider registers their own people, who join their realm. Never another Outsider.
  assert.equal((await call(outsider,'POST','/admin/users',account('subout',{category:'outsider',session:'third'}))).status,403);
  const sub1=(await call(outsider,'POST','/admin/users',account('sub1'))).body;
  assert.equal(sub1.realm,out1.id);
  assert.equal(sub1.isOutsider,false);
  assert.deepEqual(await usernames(outsider),['out1','sub1']);
  assert.deepEqual(await usernames(outsider,'?role=user'),['sub1']);
  assert.deepEqual(await usernames(hadmin),['hadmin','hadmin2','huser']);
  assert.deepEqual(await usernames(boss),['hadmin','hadmin2','huser','tester']);
  assert.deepEqual((await call(boss,'GET','/admin/users')).body.users.find(u=>u.username==='hadmin').numbers.map(n=>n.session),['realm-main','third']);
  // The Super Admin's separate list of Outsiders and their users.
  assert.equal((await call(hadmin,'GET','/admin/users?scope=outsiders')).status,403);
  assert.equal((await call(outsider,'GET','/admin/users?scope=outsiders')).status,403);
  const listed=(await call(boss,'GET','/admin/users?scope=outsiders&page=1')).body;
  // One row per Outsider, the people they created nested beneath; paged by Outsider.
  assert.deepEqual(listed.users.map(u=>[u.username,u.members.map(m=>m.username)]),[['out1',['sub1']]]);
  assert.equal(listed.total,1);
  // out1 is signed in but has no app open (no team-chat connection): signed in, not online.
  assert.deepEqual(listed.summary,{total:2,online:0,signedIn:1,outsiders:1});
  assert.deepEqual(listed.users[0].numbers,[{session:'second',status:'WORKING',phone:'15550002222'}]);
  assert.equal(listed.users[0].realmUsers,1);
  assert.equal(listed.users[0].members[0].outsider.username,'out1');
  assert.ok(listed.users[0].sessionId);                                // session details, as in the Users grid
  // A search keeps an Outsider who matches with everyone, or one whose people match with those people.
  const found=async q=>(await call(boss,'GET','/admin/users?scope=outsiders&q='+q)).body.users.map(u=>[u.username,u.members.map(m=>m.username)]);
  assert.deepEqual(await found('15550002222'),[['out1',['sub1']]]);
  assert.deepEqual(await found('sub1'),[['out1',['sub1']]]);
  assert.deepEqual(await found('huser'),[]);
  // Accounts of another realm do not exist for an admin.
  assert.equal((await call(hadmin,'GET','/admin/users/'+sub1.id)).status,404);
  assert.equal((await call(hadmin,'GET','/admin/users/'+out1.id)).status,404);
  assert.equal((await call(hadmin,'PATCH','/admin/users/'+sub1.id,{name:'Taken over'})).status,404);
  assert.equal((await call(hadmin,'DELETE','/admin/users/'+sub1.id)).status,404);
  assert.equal((await call(hadmin,'POST','/admin/users/'+sub1.id+'/ban',{banLogin:true})).status,404);
  assert.equal((await call(outsider,'GET','/admin/users/'+huser.id)).status,404);
  assert.equal((await call(outsider,'PATCH','/admin/users/'+huser.id,{name:'Taken over'})).status,404);
  assert.equal((await call(outsider,'DELETE','/admin/users/'+huser.id)).status,404);
  assert.equal((await call(outsider,'PATCH','/admin/users/'+sub1.id,{name:'Sub One'})).status,200);
  assert.equal((await call(boss,'GET','/admin/users/'+out1.id)).body.realmUsers,1);
  assert.equal((await call(boss,'PATCH','/admin/users/'+out1.id,{isAdmin:false})).status,400);   // an Outsider stays an admin

  // Sub-Admins: admins inside the Outsider's realm, under the Outsider.
  assert.equal((await call(outsider,'POST','/admin/users',account('deputy',{category:'admin',sessions:['third']}))).status,400);   // not the Outsider's number
  const deputy=(await call(outsider,'POST','/admin/users',account('deputy',{category:'admin',sessions:['second']}))).body;
  assert.deepEqual([deputy.isAdmin,deputy.isOutsider,deputy.realm],[true,false,out1.id]);
  const idle=(await call(outsider,'POST','/admin/users',account('idle',{category:'admin'}))).body;
  for(const name of ['deputy','idle'])await completePasswordSetup(base,name,password);
  const sub2=await signIn('deputy'),unallotted=await signIn('idle');
  assert.deepEqual([sub2.identity.role,sub2.identity.realm,sub2.identity.realmOwner],['admin',out1.id,false]);
  assert.deepEqual(await sessionsOf(sub2),['second']);
  assert.deepEqual((await call(sub2,'GET','/inboxes/second/api/second/chats/overview')).body,[{id:'second-customer@c.us'}]);
  assert.equal((await call(sub2,'GET','/realm-main/chats/overview')).status,403);
  // A Sub-Admin without a number opens nothing until the Outsider allots one.
  assert.deepEqual(await sessionsOf(unallotted),[]);
  assert.equal((await call(unallotted,'GET','/inboxes/second/api/second/chats/overview')).status,403);
  assert.equal((await call(sub2,'PUT','/admin/users/'+idle.id+'/numbers',{sessions:['second']})).status,403);
  assert.equal((await call(boss,'PUT','/admin/users/'+idle.id+'/numbers',{sessions:['third']})).status,403);   // an Outsider's people are theirs to manage
  assert.equal((await call(outsider,'PUT','/admin/users/'+idle.id+'/numbers',{sessions:['second']})).status,200);
  assert.deepEqual(await sessionsOf(unallotted),['second']);
  // A Sub-Admin manages the realm's regular users, not its admins, and makes no admins.
  // The Outsider heads the realm: their own account is not shown to the people they created.
  assert.deepEqual(await usernames(sub2),['deputy','idle','sub1']);
  assert.equal((await call(sub2,'GET','/admin/users/'+out1.id)).status,404);
  assert.equal((await call(sub2,'GET','/admin/users?q=out1')).body.summary.total,3);
  assert.equal((await call(outsider,'GET','/admin/users/'+out1.id)).status,200);
  assert.equal((await call(sub2,'POST','/admin/users',account('deputy2',{category:'admin'}))).status,403);
  assert.equal((await call(sub2,'PATCH','/admin/users/'+sub1.id,{name:'Sub One'})).status,200);
  assert.equal((await call(sub2,'PATCH','/admin/users/'+out1.id,{name:'Mine now'})).status,403);
  assert.equal((await call(sub2,'PATCH','/admin/users/'+idle.id,{name:'Mine now'})).status,403);
  assert.equal((await call(sub2,'DELETE','/admin/users/'+idle.id)).status,403);
  assert.equal((await call(sub2,'GET','/admin/users/'+huser.id)).status,404);
  // The Outsider manages their Sub-Admins, including taking the role away again.
  assert.equal((await call(outsider,'PATCH','/admin/users/'+idle.id,{isAdmin:false})).status,200);
  assert.equal((await call(unallotted,'GET','/auth/me')).status,401);
  assert.equal((await call(outsider,'DELETE','/admin/users/'+idle.id)).status,204);
  assert.equal((await call(hadmin,'GET','/admin/users/'+deputy.id)).status,404);

  // Assigning the number: only to users of the number's own realm.
  assert.equal((await call(outsider,'PUT','/inboxes/second/api/campaign-grants/'+huser.id,{labels:null},'15550002222')).status,422);
  assert.equal((await call(boss,'PUT','/campaign-grants/'+sub1.id,{labels:null},'15550001111')).status,422);
  assert.equal((await call(outsider,'PUT','/inboxes/second/api/campaign-grants/'+sub1.id,{labels:null},'15550002222')).status,204);
  assert.equal((await call(outsider,'POST','/inboxes/second/api/campaign-contacts',{phoneNumber:923009990001,username:'sub1'},'15550002222')).status,201);
  await completePasswordSetup(base,'sub1',password);
  const sub=await signIn('sub1');
  // Banning an Outsider suspends their whole realm: everyone is signed out and
  // cannot sign in. Nothing is saved on their own accounts, so lifting the ban
  // restores each of them as they were.
  const attempt=async username=>(await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({credentials:Buffer.from(JSON.stringify({username,password})).toString('base64')})})).status;
  const realmRow=async()=>(await call(boss,'GET','/admin/users?scope=outsiders')).body.users.find(u=>u.username==='out1');
  assert.equal((await call(outsider,'POST','/admin/users/'+out1.id+'/ban',{banLogin:true})).status,403);   // nobody bans themselves
  assert.equal((await call(boss,'POST','/admin/users/'+out1.id+'/ban',{banLogin:true})).status,204);
  for(const who of [outsider,sub,sub2])assert.equal((await call(who,'GET','/my-campaigns')).status,401);
  for(const username of ['out1','sub1','deputy'])assert.equal(await attempt(username),403);
  assert.equal((await call(hadmin,'GET','/my-campaigns')).status,200);                                     // the home realm is untouched
  let suspended=await realmRow();
  assert.equal(suspended.banLogin,true);
  assert.equal(suspended.members.every(m=>m.realmBanned && !m.banLogin && m.sessionId===null),true);
  assert.equal((await call(boss,'POST','/admin/users/'+out1.id+'/ban',{banLogin:false})).status,204);
  suspended=await realmRow();
  assert.equal(suspended.banLogin || suspended.members.some(m=>m.realmBanned),false);
  Object.assign(outsider,await signIn('out1'));Object.assign(sub,await signIn('sub1'));Object.assign(sub2,await signIn('deputy'));
  // A ban of one person inside the realm stays theirs alone, whatever happens to the Outsider.
  // The people an Outsider created are the Outsider's to manage: the Super Admin
  // sees them but cannot ban, update, sign out or delete them.
  assert.equal((await call(boss,'POST','/admin/users/'+sub1.id+'/ban',{banLogin:true})).status,403);
  assert.equal((await call(boss,'PATCH','/admin/users/'+sub1.id,{name:'Changed'})).status,403);
  assert.equal((await call(boss,'DELETE','/admin/users/'+sub1.id)).status,403);
  const live=(await call(boss,'GET','/admin/users/'+sub1.id)).body.sessionId;
  assert.equal((await call(boss,'POST','/admin/sessions/'+live+'/end',{})).status,403);
  assert.equal((await call(sub,'GET','/my-campaigns')).status,200);
  assert.equal((await call(outsider,'POST','/admin/users/'+sub1.id+'/ban',{banLogin:true})).status,204);
  assert.equal((await call(boss,'PATCH','/admin/users/'+out1.id,{banLogin:true})).status,200);
  assert.equal((await call(sub2,'GET','/my-campaigns')).status,401);
  assert.equal((await call(boss,'PATCH','/admin/users/'+out1.id,{banLogin:false})).status,200);
  assert.equal(await attempt('sub1'),403);
  Object.assign(outsider,await signIn('out1'));
  assert.equal((await call(outsider,'POST','/admin/users/'+sub1.id+'/ban',{banLogin:false})).status,204);
  Object.assign(outsider,await signIn('out1'));Object.assign(sub,await signIn('sub1'));Object.assign(sub2,await signIn('deputy'));
  assert.deepEqual(await sessionsOf(sub),['second']);
  assert.deepEqual((await call(sub,'GET','/inboxes/second/api/second/chats/overview')).body,[{id:'923009990001@c.us'}]);
  assert.equal((await call(sub,'GET','/inbox-availability')).status,403);

  // Requirements stay with the realm of the number that received them.
  const requirement=session=>({name:'Client',phone:923009990001,query:'A website',dateReceived:receivedDate(Date.now()),receivedSession:session});
  assert.equal((await call(outsider,'POST','/admin/offline-requirements',requirement('realm-main'))).status,400);
  assert.equal((await call(boss,'POST','/admin/offline-requirements',requirement('second'))).status,400);
  const theirs=(await call(outsider,'POST','/admin/offline-requirements',requirement('second'))).body.requirement;
  const ours=(await call(boss,'POST','/admin/offline-requirements',requirement('realm-main'))).body.requirement;
  const listedIds=async(who,query='')=>(await call(who,'GET','/admin/offline-requirements'+query)).body.requirements.map(r=>r.id);
  assert.deepEqual(await listedIds(outsider),[theirs.id]);
  assert.deepEqual(await listedIds(outsider,'?page=1'),[theirs.id]);
  assert.deepEqual(await listedIds(boss),[ours.id]);
  assert.deepEqual(await listedIds(hadmin,'?page=1'),[ours.id]);
  assert.deepEqual(await listedIds(hadmin2),[]);                       // an admin without that number
  assert.equal((await call(hadmin2,'PATCH','/admin/offline-requirements/'+ours.id,requirement('third'))).status,404);
  assert.deepEqual(await listedIds(sub2),[theirs.id]);                 // a Sub-Admin holding the number
  assert.equal((await call(boss,'PATCH','/admin/offline-requirements/'+theirs.id,requirement('realm-main'))).status,404);
  assert.equal((await call(boss,'DELETE','/admin/offline-requirements/'+theirs.id)).status,404);
  assert.equal((await call(outsider,'DELETE','/admin/offline-requirements/'+ours.id)).status,404);
  assert.equal((await call(outsider,'GET','/admin/offline-requirements/assignees?requirement='+ours.id)).status,404);
  assert.equal((await call(outsider,'GET','/admin/offline-requirements/assignees')).status,404);
  assert.deepEqual((await call(outsider,'GET','/admin/offline-requirements/assignees?requirement='+theirs.id)).body.users.map(u=>u.username),['sub1']);
  assert.equal((await call(outsider,'PATCH','/admin/offline-requirements/'+theirs.id+'/assignees',{userIds:[sub1.id]})).status,200);
  assert.equal((await call(outsider,'PATCH','/admin/offline-requirements/'+theirs.id+'/assignees',{userIds:[huser.id]})).status,422);

  // The Super Admin moves the Outsider to another number: the old one returns to the
  // Super Admin's organisation and the Outsider's users no longer hold it.
  assert.equal((await call(hadmin,'PUT','/admin/users/'+out1.id+'/numbers',{sessions:['third']})).status,403);
  assert.equal((await call(outsider,'PUT','/admin/users/'+out1.id+'/numbers',{sessions:['second','third']})).status,403);
  assert.equal((await call(boss,'PUT','/admin/users/'+out1.id+'/numbers',{sessions:['realm-main']})).status,400);
  const moved=await call(boss,'PUT','/admin/users/'+out1.id+'/numbers',{sessions:['third']});
  assert.equal(moved.status,200);
  assert.deepEqual(moved.body.numbers.map(n=>n.session),['third']);
  assert.deepEqual(await sessionsOf(outsider),['third']);
  assert.deepEqual(await sessionsOf(sub),[]);
  assert.equal((await call(sub,'GET','/inboxes/second/api/second/chats/overview')).status,403);
  assert.equal((await call(outsider,'GET','/inboxes/second/api/second/chats/overview')).status,403);
  assert.deepEqual(await sessionsOf(sub2),[]);                         // the Sub-Admin held the old number only
  // The returned number is the Super Admin's until he allots it; the number given away leaves his admins.
  assert.deepEqual(await sessionsOf(boss),['realm-main','second']);
  assert.deepEqual(await sessionsOf(hadmin),['realm-main']);
  assert.deepEqual(await sessionsOf(hadmin2),[]);
  assert.deepEqual((await call(boss,'GET','/inboxes/second/api/campaign-grants')).body.grants,[]);
  // The realm's requirements stay the realm's, whatever happens to the number.
  assert.deepEqual(await listedIds(outsider),[theirs.id]);
  assert.deepEqual(await listedIds(boss),[ours.id]);

  // Deleting the Outsider erases the whole realm for good: users, Sub-Admins, requirements, allotments.
  assert.equal((await call(boss,'DELETE','/admin/users/'+out1.id)).status,204);
  for(const who of [outsider,sub,sub2])assert.equal((await call(who,'GET','/auth/me')).status,401);
  for(const id of [out1.id,sub1.id,deputy.id])assert.equal((await call(boss,'GET','/admin/users/'+id)).status,404);
  assert.deepEqual((await call(boss,'GET','/admin/users?scope=outsiders')).body.users,[]);
  const db=await connectDatabase(dbPath);
  try{
    const count=async(sql,params=[])=>(await db.use(s=>s.get('SELECT COUNT(*) AS n FROM '+sql,params))).n;
    assert.equal(await count('users WHERE REALM<>0'),0);
    assert.equal(await count('"offline requirements" WHERE REALM<>0'),0);
    assert.equal(await count('"offline requirements" WHERE ID=?',[ours.id]),1);   // the Super Admin's own stay
    assert.equal(await count('realm_numbers'),0);
    assert.equal(await count('campaign_grants'),0);
    assert.equal(await count('admin_numbers a JOIN users u ON u.ID=a.user_id WHERE u.REALM<>0'),0);
  }finally{await db.close();}
  // The numbers are the Super Admin's again, and still nobody else's.
  assert.deepEqual(await sessionsOf(boss),['realm-main','second','third']);
  assert.deepEqual(await sessionsOf(hadmin),['realm-main']);

  // An Outsider can be given several numbers at once; each number still belongs to one realm.
  assert.equal((await call(boss,'POST','/admin/users',account('multi',{category:'outsider',sessions:[]}))).status,400);
  assert.equal((await call(boss,'POST','/admin/users',account('multi',{category:'outsider',sessions:['second','realm-main']}))).status,400);
  assert.equal((await call(boss,'POST','/admin/users',account('multi',{category:'outsider',sessions:['second','second']}))).status,400);
  const multi=(await call(boss,'POST','/admin/users',account('multi',{category:'outsider',sessions:['second','third']}))).body;
  assert.equal(multi.isOutsider,true);
  await completePasswordSetup(base,'multi',password);
  const many=await signIn('multi');
  assert.deepEqual(await sessionsOf(many),['second','third']);
  assert.deepEqual(await sessionsOf(boss),['realm-main']);
  // No clash: a number one Outsider holds cannot go to another, and the whole registration fails.
  assert.equal((await call(boss,'POST','/admin/users',account('rival',{category:'outsider',sessions:['third']}))).status,409);
  assert.equal((await call(boss,'GET','/admin/username-availability?username=rival')).body.available,true);
  // The Outsider shares their numbers among their own Sub-Admins, never beyond them.
  const helper=(await call(many,'POST','/admin/users',account('helper',{category:'admin',sessions:['third']}))).body;
  assert.equal(helper.realm,multi.id);
  assert.equal((await call(many,'POST','/admin/users',account('helper2',{category:'admin',sessions:['realm-main']}))).status,400);
  // Taking one of several numbers back leaves the others in place.
  const kept=await call(boss,'PUT','/admin/users/'+multi.id+'/numbers',{sessions:['second']});
  assert.deepEqual(kept.body.numbers.map(n=>n.session),['second']);
  assert.deepEqual(await sessionsOf(many),['second']);
  assert.deepEqual((await call(many,'GET','/admin/users/'+helper.id)).body.numbers,[]);   // the Sub-Admin held only the number taken back
  assert.deepEqual(await sessionsOf(boss),['realm-main','third']);
  assert.deepEqual((await call(boss,'GET','/admin/outsider-numbers')).body.numbers.map(n=>[n.name,n.outsider?.username??null]),
    [['second','multi'],['third',null],['realm-main',null]]);
});

test('team chat keeps realms apart, except between the super user and an Outsider', () => {
  const boss={id:1,role:'super_user',realm:0},admin={id:2,role:'admin',realm:0},user={id:3,role:'user',realm:0};
  const outsider={id:10,role:'admin',realm:10,outsider:true},theirs={id:11,role:'user',realm:10},other={id:20,role:'admin',realm:20,outsider:true};
  const deputy={id:12,role:'admin',realm:10};   // a Sub-Admin
  // Inside a realm nothing changes.
  assert.equal(canMessage(admin,user),true);
  assert.equal(canMessage(outsider,theirs),true);
  assert.equal(canMessage(theirs,outsider),true);
  assert.equal(canMessage(deputy,outsider),true);
  assert.equal(canMessage(theirs,deputy),true);
  // The super user and an Outsider are linked.
  assert.equal(canMessage(boss,outsider),true);
  assert.equal(canMessage(outsider,boss),true);
  // Everything else across realms is closed, in both directions.
  for(const [from,to] of [[admin,outsider],[outsider,admin],[admin,theirs],[theirs,admin],[outsider,user],[user,outsider],
    [outsider,other],[other,theirs],[boss,theirs],[theirs,boss],[boss,deputy],[deputy,boss],[deputy,admin]])assert.equal(canMessage(from,to),false);
  // A conversation the super user opened does not reach into an Outsider's realm either.
  assert.equal(canMessage(theirs,boss,new Set([theirs.id])),false);
  assert.equal(canMessage(user,boss,new Set([user.id])),true);
});
