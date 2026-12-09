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

// Client progress (Dashboard, Kanban) and reminders (Calendar): each user their
// own, admins their realm's, and nothing across realms.
test('client stages and reminders stay with their user and realm', {timeout:60000}, async t => {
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
  const directory=await mkdtemp(join(tmpdir(),'wa-crm-'));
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
  await make(boss,'hadmin',{category:'admin',sessions:['realm-main']});
  await make(boss,'out1',{category:'outsider',sessions:['second']});
  const outsider=await signIn('out1');
  const oscar=await make(outsider,'oscar');
  const main='15550001111',theirs='15550002222';
  for(const user of [ali,bea])assert.equal((await call(boss,'PUT','/campaign-grants/'+user.id,{labels:null},main)).status,204);
  assert.equal((await call(outsider,'PUT','/inboxes/second/api/campaign-grants/'+oscar.id,{labels:null},theirs)).status,204);
  const assign=async(who,path,phoneNumber,username,phone)=>{
    const made=await call(who,'POST',path+'/campaign-contacts',{phoneNumber,username},phone);
    assert.equal(made.status,201);
    return made.body;
  };
  const a1=await assign(boss,'',923000000001,'ali',main),a2=await assign(boss,'',923000000002,'ali',main),b1=await assign(boss,'',923000000003,'bea',main);
  const o1=await assign(outsider,'/inboxes/second/api',923000000009,'oscar',theirs);
  const aliS=await signIn('ali'),beaS=await signIn('bea'),adminS=await signIn('hadmin'),oscarS=await signIn('oscar');
  const ids=async(who,query='')=>(await call(who,'GET','/crm/clients'+query)).body.clients.map(c=>c.id).sort();

  // Who sees which clients.
  assert.deepEqual(await ids(aliS),[a1.id,a2.id]);
  assert.deepEqual(await ids(aliS,'?user='+bea.id),[a1.id,a2.id]);              // a regular user's filter is ignored
  assert.deepEqual(await ids(boss),[a1.id,a2.id,b1.id]);
  assert.deepEqual(await ids(adminS,'?user='+bea.id),[b1.id]);
  assert.equal((await call(adminS,'GET','/crm/clients?user='+oscar.id)).status,400);
  assert.deepEqual(await ids(outsider),[o1.id]);
  // The user filter: the admin themselves (the clients they took), for the head of the realm
  // the admins under them, then the regular users. Another admin is not offered fellow admins.
  assert.deepEqual((await call(boss,'GET','/crm/clients')).body.users.map(u=>u.username),['tester','hadmin','ali','bea']);
  assert.deepEqual((await call(boss,'GET','/crm/summary')).body.users.filter(u=>u.isAdmin).map(u=>u.username),['hadmin']);
  assert.deepEqual((await call(adminS,'GET','/crm/clients')).body.users.map(u=>u.username),['hadmin','ali','bea']);

  // An admin or manager takes a customer themselves (the assignee menu's "me").
  {
    const before=await ids(boss);
    const mine=await call(adminS,'PUT','/campaign-contacts/self',{phoneNumber:923000000055},main);
    assert.equal(mine.status,200);
    assert.deepEqual([mine.body.username,mine.body.removedFrom],['hadmin',[]]);
    assert.equal((await call(aliS,'PUT','/campaign-contacts/self',{phoneNumber:923000000078},main)).status,403);   // regular users cannot
    const me=(await call(adminS,'GET','/crm/clients')).body.users.find(u=>u.username==='hadmin');
    assert.match(me.name,/\(me\)$/);
    assert.deepEqual(await ids(adminS,'?user='+me.id),[mine.body.id]);                 // it is their client on the board
    assert.deepEqual(await ids(boss),[...before,mine.body.id].sort());                 // and their realm's admins see it
    assert.equal((await call(adminS,'PATCH','/crm/clients/'+mine.body.id,{stage:'interested'})).body.stage,'interested');
    // It makes them nobody's choice of holder: not in the number's grants, not assignable by name.
    assert.deepEqual((await call(boss,'GET','/campaign-grants')).body.grants.map(g=>g.userId).sort(),[ali.id,bea.id].sort());
    assert.equal((await call(boss,'POST','/campaign-contacts',{phoneNumber:923000000079,username:'hadmin'},main)).status,422);
    // Taking one a user holds moves it; giving it to a user takes it from the admin, progress kept.
    const taken=await call(adminS,'PUT','/campaign-contacts/self',{phoneNumber:923000000055},main);
    assert.equal(taken.body.id,mine.body.id);
    const given=await call(boss,'PUT','/campaign-contacts/reassign',{phoneNumber:923000000055,username:'ali'},main);
    assert.deepEqual([given.body.username,given.body.removedFrom],['ali',['hadmin']]);
    assert.deepEqual(await ids(adminS,'?user='+me.id),[]);
    assert.equal((await call(boss,'GET','/crm/clients')).body.clients.find(c=>c.id===given.body.id).stage,'interested');
    assert.equal((await call(boss,'DELETE','/campaign-contacts/'+given.body.id,undefined,main)).status,204);
    assert.deepEqual(await ids(boss),before);
  }
  assert.equal((await call(aliS,'GET','/crm/clients')).body.users,undefined);

  // Moving a client between stages.
  assert.equal((await call(aliS,'PATCH','/crm/clients/'+a1.id,{stage:'interested'})).body.stage,'interested');
  assert.equal((await call(aliS,'PATCH','/crm/clients/'+a1.id,{stage:'done'})).status,400);
  assert.equal((await call(aliS,'PATCH','/crm/clients/'+b1.id,{stage:'closed'})).status,404);     // not theirs
  assert.equal((await call(adminS,'PATCH','/crm/clients/'+b1.id,{stage:'closed'})).status,200);
  assert.equal((await call(boss,'PATCH','/crm/clients/'+o1.id,{stage:'waste'})).status,404);      // another realm
  assert.equal((await call(outsider,'PATCH','/crm/clients/'+a1.id,{stage:'waste'})).status,404);
  assert.equal((await call(oscarS,'PATCH','/crm/clients/'+o1.id,{stage:'waste'})).status,200);
  const summary=(await call(boss,'GET','/crm/summary')).body;
  assert.deepEqual(summary.totals,{total:3,new:1,interested:1,closed:1,waste:0});
  assert.deepEqual(summary.byUser.map(u=>[u.username,u.total,u.interested,u.closed]),[['ali',2,1,0],['bea',1,0,1]]);
  assert.deepEqual(summary.byNumber.map(n=>[n.session,n.phone,n.total]),[['realm-main',main,3]]);
  assert.deepEqual((await call(aliS,'GET','/crm/summary')).body.totals,{total:2,new:1,interested:1,closed:0,waste:0});
  assert.deepEqual((await call(outsider,'GET','/crm/summary')).body.totals,{total:1,new:0,interested:0,closed:0,waste:1});
  // Campaign codes: admins add them for their realm; anyone files their own clients under one.
  assert.equal((await call(aliS,'POST','/crm/campaigns',{code:'EID-26'})).status,403);
  assert.equal((await call(boss,'POST','/crm/campaigns',{code:'  '})).status,400);
  const eid=(await call(adminS,'POST','/crm/campaigns',{code:' EID-26 ',description:'Eid offer'})).body;
  assert.deepEqual([eid.code,eid.description,eid.clients,eid.createdBy],['EID-26','Eid offer',0,'hadmin']);
  assert.equal((await call(boss,'POST','/crm/campaigns',{code:'eid-26'})).status,409);                // same code, whatever the case
  const winter=(await call(boss,'POST','/crm/campaigns',{code:'WINTER'})).body;
  const theirCode=(await call(outsider,'POST','/crm/campaigns',{code:'EID-26'})).body;                 // each realm has its own codes
  // Renaming (9 December 2026): admins of the realm only, same rules as adding, unique per realm.
  const renamed=await call(boss,'PATCH','/crm/campaigns/'+winter.id,{code:' WINTER-26 ',description:' Cold season '});
  assert.deepEqual([renamed.status,renamed.body.code,renamed.body.description,renamed.body.users],[200,'WINTER-26','Cold season',[]]);
  assert.equal((await call(boss,'PATCH','/crm/campaigns/'+winter.id,{code:'eid-26'})).status,409);
  assert.equal((await call(boss,'PATCH','/crm/campaigns/'+winter.id,{code:'<b>'})).status,400);
  assert.equal((await call(boss,'PATCH','/crm/campaigns/'+winter.id,{})).status,400);
  assert.equal((await call(aliS,'PATCH','/crm/campaigns/'+winter.id,{code:'X'})).status,403);
  assert.equal((await call(outsider,'PATCH','/crm/campaigns/'+winter.id,{code:'X'})).status,404);   // another realm's code
  assert.equal((await call(boss,'PATCH','/crm/campaigns/'+winter.id,{code:'WINTER'})).body.description,'Cold season');   // description kept
  const project=(await call(boss,'POST','/crm/projects',{name:'Tower A'})).body;
  assert.equal((await call(adminS,'PATCH','/crm/projects/'+project.id,{name:'Tower A & B'})).body.name,'Tower A & B');
  assert.equal((await call(boss,'DELETE','/crm/projects/'+project.id)).status,204);
  assert.equal((await call(boss,'PATCH','/crm/projects/'+project.id,{name:'Gone'})).status,404);
  // Admins see every code of their realm with who it is assigned to; a regular user sees only theirs.
  assert.deepEqual((await call(boss,'GET','/crm/campaigns')).body.campaigns.map(c=>[c.code,c.users]),[['EID-26',[]],['WINTER',[]]]);
  assert.deepEqual((await call(aliS,'GET','/crm/campaigns')).body.campaigns,[]);
  assert.deepEqual((await call(outsider,'GET','/crm/campaigns')).body.campaigns.map(c=>c.id),[theirCode.id]);
  assert.deepEqual((await call(oscarS,'GET','/crm/campaigns')).body.campaigns,[]);
  // Admins assign a code to regular users of their own realm.
  assert.equal((await call(aliS,'PUT','/crm/campaigns/'+eid.id+'/users',{userIds:[ali.id]})).status,403);
  assert.equal((await call(adminS,'PUT','/crm/campaigns/'+eid.id+'/users',{userIds:[oscar.id]})).status,400);    // another realm's user
  assert.equal((await call(adminS,'PUT','/crm/campaigns/'+eid.id+'/users',{userIds:'x'})).status,400);
  assert.equal((await call(adminS,'PUT','/crm/campaigns/'+theirCode.id+'/users',{userIds:[ali.id]})).status,404); // another realm's code
  const shared=(await call(adminS,'PUT','/crm/campaigns/'+eid.id+'/users',{userIds:[ali.id,bea.id,ali.id]})).body;
  assert.deepEqual(shared.users.map(u=>u.username),['ali','bea']);
  assert.deepEqual((await call(aliS,'GET','/crm/campaigns')).body.campaigns.map(c=>c.code),['EID-26']);
  assert.deepEqual((await call(boss,'GET','/crm/campaigns')).body.campaigns.find(c=>c.id===eid.id).users.map(u=>u.username),['ali','bea']);
  // A regular user files their own client only under a code assigned to them.
  assert.equal((await call(aliS,'PATCH','/crm/clients/'+a1.id,{campaignId:winter.id})).status,403);   // WINTER is not assigned to ali
  assert.equal((await call(aliS,'PATCH','/crm/clients/'+b1.id,{campaignId:eid.id})).status,404);      // not theirs at all
  const filed=(await call(aliS,'PATCH','/crm/clients/'+a1.id,{campaignId:eid.id})).body;
  assert.deepEqual([filed.campaignCode,filed.stage],['EID-26','interested']);
  assert.equal((await call(adminS,'PATCH','/crm/clients/'+a2.id,{campaignId:theirCode.id})).status,422);   // another realm's code
  assert.equal((await call(aliS,'PATCH','/crm/clients/'+a2.id,{})).status,400);
  assert.equal((await call(adminS,'PATCH','/crm/clients/'+b1.id,{campaignId:winter.id,stage:'closed'})).body.campaignCode,'WINTER');
  assert.deepEqual(await ids(boss,'?campaign='+eid.id),[a1.id]);
  assert.deepEqual(await ids(boss,'?campaign=none'),[a2.id]);
  assert.deepEqual((await call(boss,'GET','/crm/summary?campaign='+winter.id)).body.totals,{total:1,new:0,interested:0,closed:1,waste:0});
  assert.equal((await call(boss,'GET','/crm/summary?campaign=x')).status,400);
  assert.equal((await call(boss,'GET','/crm/campaigns')).body.campaigns.find(c=>c.id===eid.id).clients,1);
  // A client moved to another user keeps its stage and its campaign.
  const moved=(await call(boss,'PUT','/campaign-contacts/reassign',{phoneNumber:923000000001,username:'bea'},main)).body;
  const kept=(await call(beaS,'GET','/crm/clients')).body.clients.find(c=>c.id===moved.id);
  assert.deepEqual([kept.stage,kept.campaignCode],['interested','EID-26']);
  // Removing a code leaves its clients under no campaign.
  assert.equal((await call(aliS,'DELETE','/crm/campaigns/'+eid.id)).status,403);
  assert.equal((await call(outsider,'DELETE','/crm/campaigns/'+eid.id)).status,404);
  assert.equal((await call(boss,'DELETE','/crm/campaigns/'+eid.id)).status,204);
  assert.equal((await call(beaS,'GET','/crm/clients')).body.clients.find(c=>c.id===moved.id).campaignId,null);

  // Reminders: a user's own; admins read their realm's.
  const now=new Date(),today=now.toISOString().slice(0,10),clock=now.toISOString().slice(11,16);
  const day=offset=>new Date(now.getTime()+offset*86400000).toISOString().slice(0,10);
  assert.equal((await call(aliS,'POST','/crm/reminders',{dueDate:today})).status,400);            // nothing written on it
  assert.equal((await call(aliS,'POST','/crm/reminders',{note:'x',dueDate:'2026-02-30'})).status,400);
  const call1=(await call(aliS,'POST','/crm/reminders',{phoneNumber:923000000002,clientDetails:'Wants 2 units',action:'call',note:'Call back',dueDate:today})).body;
  assert.deepEqual([call1.session,call1.mine,call1.done,call1.action],['realm-main',true,false,'call']);
  const later=(await call(aliS,'POST','/crm/reminders',{note:'Send catalogue',action:'message',dueDate:day(3)})).body;
  const theirsNote=(await call(oscarS,'POST','/crm/reminders',{note:'Realm note',dueDate:today})).body;
  const month=(who,extra='')=>call(who,'GET','/crm/reminders?from='+day(-5)+'&to='+day(10)+extra);
  assert.deepEqual((await month(aliS)).body.reminders.map(r=>r.id),[call1.id,later.id]);
  assert.deepEqual((await month(beaS)).body.reminders,[]);
  assert.deepEqual((await month(boss)).body.reminders.map(r=>[r.id,r.username,r.mine]),[[call1.id,'ali',false],[later.id,'ali',false]]);
  assert.deepEqual((await month(outsider)).body.reminders.map(r=>r.id),[theirsNote.id]);
  assert.deepEqual((await month(adminS,'&user='+bea.id)).body.reminders,[]);
  // Its writer edits it; so does the head of the realm (9 December 2026), any time,
  // and it stays the writer's. Another admin, another realm's head and other users cannot.
  assert.deepEqual((await month(boss)).body.reminders.map(r=>r.editable),[true,true]);
  assert.equal((await month(adminS)).body.reminders.some(r=>r.editable),false);
  assert.equal((await call(adminS,'PATCH','/crm/reminders/'+call1.id,{note:'Changed'})).status,404);
  assert.equal((await call(outsider,'PATCH','/crm/reminders/'+call1.id,{note:'Changed'})).status,404);
  assert.equal((await call(boss,'PATCH','/crm/reminders/'+call1.id,{projectId:null})).status,200);  // ignored for a user's reminder
  const byHead=(await call(boss,'PATCH','/crm/reminders/'+call1.id,{note:'Changed',done:true})).body;
  assert.deepEqual([byHead.username,byHead.mine,byHead.editable,byHead.note,byHead.done,byHead.session],['ali',false,true,'Changed',true,'realm-main']);
  assert.equal((await call(boss,'PATCH','/crm/reminders/'+call1.id,{note:'Call back',done:false,dueDate:day(-2)})).status,200);
  assert.equal((await call(aliS,'PATCH','/crm/reminders/'+call1.id,{dueDate:today})).body.mine,true);   // done or past, still its writer's to edit
  assert.equal((await call(beaS,'DELETE','/crm/reminders/'+call1.id)).status,404);
  // The bell: due today and not yet looked at.
  const due=who=>call(who,'GET','/crm/reminders/due?at='+today+'T'+clock);
  assert.deepEqual((await due(aliS)).body.reminders.map(r=>r.id),[call1.id]);
  assert.deepEqual((await due(boss)).body.reminders,[]);
  assert.equal((await call(aliS,'GET','/crm/reminders/due?at=2020-01-01T10:00')).status,400);
  assert.equal((await call(aliS,'POST','/crm/reminders/'+call1.id+'/seen')).status,204);
  assert.deepEqual((await due(aliS)).body.reminders,[]);
  // Moved to today, it is announced again; done, it is not.
  assert.equal((await call(aliS,'PATCH','/crm/reminders/'+later.id,{dueDate:today})).body.dueDate,today);
  assert.deepEqual((await due(aliS)).body.reminders.map(r=>r.id),[later.id]);
  assert.equal((await call(aliS,'PATCH','/crm/reminders/'+later.id,{done:true})).body.done,true);
  assert.deepEqual((await due(aliS)).body.reminders,[]);
  assert.equal((await call(aliS,'DELETE','/crm/reminders/'+later.id)).status,204);
  // Progress outlives the assignment. Taking the number away from a user hides
  // their clients; giving it back with the same clients restores each stage and
  // campaign code, and their reminders were never touched.
  assert.equal((await call(adminS,'PATCH','/crm/clients/'+moved.id,{campaignId:winter.id})).body.campaignCode,'WINTER');
  const beaNote=(await call(beaS,'POST','/crm/reminders',{phoneNumber:923000000001,note:'Follow up',dueDate:day(2)})).body;
  assert.equal(beaNote.session,'realm-main');
  assert.equal((await call(boss,'DELETE','/campaign-grants/'+bea.id,undefined,main)).status,204);
  assert.deepEqual(await ids(beaS),[]);
  assert.deepEqual((await call(boss,'GET','/crm/summary?user='+bea.id)).body.totals,{total:0,new:0,interested:0,closed:0,waste:0});
  assert.deepEqual((await month(beaS)).body.reminders.map(r=>r.id),[beaNote.id]);
  assert.equal((await call(boss,'PUT','/campaign-grants/'+bea.id,{labels:null},main)).status,204);
  await assign(boss,'',923000000001,'bea',main);await assign(boss,'',923000000003,'bea',main);
  const fresh=await assign(boss,'',923000000077,'bea',main);
  const back=(await call(beaS,'GET','/crm/clients')).body.clients;
  const seen=number=>{const c=back.find(c=>c.phoneNumber===number);return [c.stage,c.campaignCode];};
  assert.deepEqual([seen(923000000001),seen(923000000003),seen(923000000077)],[['interested','WINTER'],['closed','WINTER'],['new',null]]);
  assert.deepEqual((await month(beaS)).body.reminders.map(r=>r.id),[beaNote.id]);
  // Unassigning one client and assigning it to someone else: the progress follows.
  assert.equal((await call(boss,'DELETE','/campaign-contacts/'+back.find(c=>c.phoneNumber===923000000003).id,undefined,main)).status,204);
  await assign(boss,'',923000000003,'ali',main);
  assert.deepEqual((await call(aliS,'GET','/crm/clients')).body.clients.filter(c=>c.phoneNumber===923000000003).map(c=>[c.stage,c.campaignCode]),[['closed','WINTER']]);
  // Swapping two clients between users in Assign Contacts: each keeps its own progress.
  const held=async who=>(await call(who,'GET','/crm/clients')).body.clients;
  const mineOf=async(who,number)=>(await held(who)).find(c=>c.phoneNumber===number);
  const x=await mineOf(beaS,923000000001),y=await mineOf(aliS,923000000003);
  assert.equal((await call(boss,'PATCH','/campaign-contacts/'+x.id,{username:'ali'},main)).status,200);
  assert.equal((await call(boss,'PATCH','/campaign-contacts/'+y.id,{username:'bea'},main)).status,200);
  const swapped=async(who,number)=>{const c=await mineOf(who,number);return [c.stage,c.campaignCode];};
  assert.deepEqual([await swapped(aliS,923000000001),await swapped(beaS,923000000003)],[['interested','WINTER'],['closed','WINTER']]);
  // An assignment edited to another customer does not hand that customer the old one's progress.
  const other=(await call(boss,'PATCH','/campaign-contacts/'+y.id,{phoneNumber:923000000088},main)).body;
  assert.deepEqual(await swapped(beaS,923000000088),['new',null]);
  assert.equal((await call(boss,'PATCH','/campaign-contacts/'+other.id,{phoneNumber:923000000003},main)).status,200);
  assert.deepEqual(await swapped(beaS,923000000003),['closed','WINTER']);
  // An untouched client leaves nothing behind.
  assert.equal((await call(boss,'DELETE','/campaign-contacts/'+fresh.id,undefined,main)).status,204);
  assert.equal((await assign(boss,'',923000000077,'ali',main)).username,'ali');
  assert.equal((await call(aliS,'GET','/crm/clients')).body.clients.find(c=>c.phoneNumber===923000000077).stage,'new');
  // Projects: like campaign codes, a list per realm; a client can be filed under one.
  assert.equal((await call(aliS,'POST','/crm/projects',{name:'Water'})).status,403);
  assert.equal((await call(boss,'POST','/crm/projects',{name:'  '})).status,400);
  const water=(await call(adminS,'POST','/crm/projects',{name:' Gaza  Water ',description:'Tanks'})).body;
  assert.deepEqual([water.name,water.description,water.clients,water.reminders,water.createdBy],['Gaza Water','Tanks',0,0,'hadmin']);
  assert.equal((await call(boss,'POST','/crm/projects',{name:'gaza water'})).status,409);              // same name, whatever the case
  const food=(await call(boss,'POST','/crm/projects',{name:'Food (Ramadan)'})).body;
  const theirProject=(await call(outsider,'POST','/crm/projects',{name:'Gaza Water'})).body;          // each realm has its own
  assert.deepEqual((await call(boss,'GET','/crm/projects')).body.projects.map(p=>p.name),['Food (Ramadan)','Gaza Water']);
  assert.deepEqual((await call(aliS,'GET','/crm/projects')).body.projects,[]);   // none assigned to her yet
  assert.deepEqual((await call(outsider,'GET','/crm/projects')).body.projects.map(p=>p.id),[theirProject.id]);   // each realm its own
  assert.deepEqual((await call(oscarS,'GET','/crm/projects')).body.projects,[]);                                 // none assigned to oscar
  assert.equal((await call(aliS,'PATCH','/crm/clients/'+a2.id,{projectId:water.id})).status,403);   // a regular user cannot
  const inWater=(await call(adminS,'PATCH','/crm/clients/'+a2.id,{projectId:water.id})).body;
  // Filed by an admin under a project not assigned to ali: she cannot take it out; once it is hers she can.
  assert.equal((await call(aliS,'PATCH','/crm/clients/'+a2.id,{projectId:null})).status,403);
  assert.deepEqual((await call(adminS,'PUT','/crm/projects/'+water.id+'/users',{userIds:[ali.id]})).body.users.map(u=>u.username),['ali']);
  assert.deepEqual((await call(aliS,'GET','/crm/projects')).body.projects.map(p=>p.name),['Gaza Water']);
  assert.equal((await call(aliS,'PATCH','/crm/clients/'+a2.id,{projectId:null})).body.projectId,null);
  assert.equal((await call(aliS,'PATCH','/crm/clients/'+a2.id,{projectId:water.id})).body.projectName,'Gaza Water');
  assert.equal((await call(aliS,'PATCH','/crm/clients/'+a2.id,{projectId:food.id})).status,403);      // not hers
  assert.deepEqual([inWater.projectName,inWater.campaignCode,inWater.stage],['Gaza Water',null,'new']);
  assert.equal((await call(adminS,'PATCH','/crm/clients/'+a2.id,{projectId:theirProject.id})).status,422);  // another realm's project
  assert.equal((await call(adminS,'PATCH','/crm/clients/'+a2.id,{projectId:'x'})).status,400);
  assert.deepEqual(await ids(aliS,'?project='+water.id),[a2.id]);
  assert.ok(!(await ids(aliS,'?project=none')).includes(a2.id));
  assert.deepEqual((await call(boss,'GET','/crm/summary?project='+water.id+'&campaign=none')).body.totals,{total:1,new:1,interested:0,closed:0,waste:0});
  assert.equal((await call(boss,'GET','/crm/summary?project='+food.id)).body.totals.total,0);
  assert.equal((await call(boss,'GET','/crm/clients?project=x')).status,400);
  // The project outlives the assignment, like the stage and campaign.
  assert.equal((await call(boss,'DELETE','/campaign-contacts/'+a2.id,undefined,main)).status,204);
  const a2back=await assign(boss,'',923000000002,'ali',main);
  assert.equal((await mineOf(aliS,923000000002)).projectName,'Gaza Water');
  // Reminders carry a project and a campaign, and the calendar filters by them.
  // A regular user's reminder has its client's (only admins choose them) and follows the client.
  const taggedNote=(await call(aliS,'POST','/crm/reminders',{phoneNumber:923000000002,note:'Send the quote',dueDate:day(1)})).body;
  assert.deepEqual([taggedNote.projectName,taggedNote.campaignCode],['Gaza Water',null]);           // the client's project, no campaign
  assert.equal((await call(aliS,'POST','/crm/reminders',{note:'x',dueDate:day(1),projectId:water.id})).status,403);
  assert.equal((await call(aliS,'PATCH','/crm/reminders/'+taggedNote.id,{campaignId:null})).status,403);
  const noClient=(await call(aliS,'POST','/crm/reminders',{note:'Team meeting',dueDate:day(1)})).body;
  assert.deepEqual([noClient.projectId,noClient.campaignId],[null,null]);                            // no client, nothing to take
  assert.equal((await call(adminS,'PATCH','/crm/clients/'+a2back.id,{campaignId:winter.id})).status,200);
  const follows=(await call(aliS,'GET','/crm/reminders/client?phone=923000000002')).body.reminders.find(r=>r.id===taggedNote.id);
  assert.deepEqual([follows.projectName,follows.campaignCode],['Gaza Water','WINTER'],'the reminder follows its client');
  // An admin chooses a reminder's own (and it is shared with ali, the client's user).
  const adminNote=(await call(adminS,'POST','/crm/reminders',{phoneNumber:923000000002,note:'Quote check',dueDate:day(1),projectId:food.id,campaignId:null})).body;
  assert.deepEqual([adminNote.projectName,adminNote.campaignCode],['Food (Ramadan)',null]);
  assert.equal((await call(adminS,'POST','/crm/reminders',{note:'x',dueDate:day(1),projectId:theirProject.id})).status,422);
  // ali's earlier reminder about the same client (call1) has the client's tags too.
  assert.deepEqual((await month(aliS,'&project='+water.id)).body.reminders.map(r=>r.id),[call1.id,taggedNote.id]);
  assert.deepEqual((await month(aliS,'&project='+food.id)).body.reminders.map(r=>r.id),[adminNote.id]);
  assert.deepEqual((await month(aliS,'&campaign='+winter.id)).body.reminders.map(r=>r.id),[call1.id,taggedNote.id]);
  assert.deepEqual((await month(aliS,'&campaign='+winter.id+'&project='+food.id)).body.reminders,[]);
  assert.ok((await month(aliS,'&project=none')).body.reminders.some(r=>r.id===noClient.id));
  // The Add Project list counts both kinds.
  const counts=Object.fromEntries((await call(boss,'GET','/crm/projects')).body.projects.map(p=>[p.name,p.reminders]));
  assert.deepEqual([counts['Gaza Water'],counts['Food (Ramadan)']],[2,1]);
  // A user's reminders about one client, whatever their date (the board's reminder window).
  assert.deepEqual((await call(aliS,'GET','/crm/reminders/client?phone=923000000002')).body.reminders.map(r=>r.id),[call1.id,taggedNote.id]);   // her own only
  assert.deepEqual((await call(beaS,'GET','/crm/reminders/client?phone=923000000002')).body.reminders,[]);
  assert.equal((await call(aliS,'GET','/crm/reminders/client?phone=abc')).status,400);
  // Follow-ups: counted per client; whoever sees the client logs them, each removes only their own.
  const followUp=(who,body)=>call(who,'POST','/crm/followups',body);
  const client2={session:'realm-main',phoneNumber:923000000002};
  const first=(await followUp(aliS,{...client2,action:'call',note:'Talked about the price'})).body;
  assert.deepEqual([first.count,first.followUps[0].mine,first.followUps[0].by.username,first.followUps[0].note],[1,true,'ali','Talked about the price']);
  assert.equal((await followUp(boss,{...client2,action:'meeting',note:'Visited the site'})).body.count,2);   // an admin of the realm sees ali's client
  assert.equal((await followUp(aliS,{...client2,action:'call'})).status,400);                           // what happened is required
  assert.equal((await followUp(aliS,{...client2,action:'call',note:'   '})).status,400);
  assert.equal((await followUp(beaS,{...client2,action:'call'})).status,404);                          // not bea's client
  assert.equal((await followUp(outsider,{...client2,action:'call'})).status,404);                      // another realm
  assert.equal((await followUp(aliS,{...client2,action:'visit'})).status,400);
  assert.equal((await followUp(aliS,{...client2,action:'call',note:'x'.repeat(501)})).status,400);
  assert.equal((await mineOf(aliS,923000000002)).followUps,2);
  const thread=(await call(aliS,'GET','/crm/followups?session=realm-main&phone=923000000002')).body;
  assert.deepEqual(thread.followUps.map(f=>[f.action,f.mine]),[['meeting',false],['call',true]]);   // newest first
  assert.equal((await call(aliS,'DELETE','/crm/followups/'+thread.followUps[0].id)).status,404);
  assert.equal((await call(aliS,'DELETE','/crm/followups/'+thread.followUps[1].id)).status,204);
  assert.equal((await call(aliS,'GET','/crm/followups?session=realm-main&phone=923000000002')).body.count,1);
  // Removing a project leaves its clients and reminders under none.
  assert.equal((await call(boss,'DELETE','/crm/projects/'+water.id)).status,204);
  assert.equal((await mineOf(aliS,923000000002)).projectId,null);
  assert.equal((await call(aliS,'GET','/crm/reminders/client?phone=923000000002')).body.reminders.find(r=>r.id===taggedNote.id).projectId,null);
  assert.equal(a2back.username,'ali');
  // Deleting the account removes its reminders.
  assert.equal((await call(boss,'DELETE','/admin/users/'+ali.id)).status,204);
  assert.deepEqual((await month(boss)).body.reminders.map(r=>r.username),['hadmin','bea']);   // ali's are gone; the admin's own stays
});
