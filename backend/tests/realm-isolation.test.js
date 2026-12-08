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
import { completePasswordSetup } from './test-database.js';

// Three realms side by side: the Super Admin's own organisation (home) and two
// Outsiders, A and B. Each holds its own WhatsApp numbers, people and records;
// the features are the same everywhere, the data never crosses. The same
// customer phone and the same project and campaign names exist in all three,
// so a leak would show. Every role of every realm tries every area against the
// other two. The one way across is the Super Admin's supervision of an Outsider
// (the account itself, the Outsiders list, and impersonation, which is logged).
test('realms share features, never numbers, people or records', {timeout:90000}, async t => {
  const numbers={'realm-main':'15550001111','home-two':'15550001112','a-one':'15550002221','a-two':'15550002222','b-one':'15550003331'};
  const row=name=>({name,status:'WORKING',me:{id:numbers[name]+'@c.us'}});
  const waha=createServer((req,res)=>{
    const path=req.url.split('?')[0];
    res.setHeader('Content-Type','application/json');
    if(path==='/api/sessions')return res.end(JSON.stringify(Object.keys(numbers).map(row)));
    const session=/^\/api\/sessions\/([\w-]+)(\/me)?$/.exec(path);
    if(session && numbers[session[1]])return res.end(JSON.stringify(session[2]?row(session[1]).me:row(session[1])));
    const chats=/^\/api\/([\w-]+)\/chats\/overview$/.exec(path)?.[1];
    if(chats && numbers[chats])return res.end(JSON.stringify([{id:chats+'-customer@c.us'}]));
    if(/^\/api\/[\w-]+\/labels$/.test(path))return res.end('[]');
    res.writeHead(404);res.end('{}');
  });
  waha.listen(0,'127.0.0.1');await once(waha,'listening');
  t.after(()=>waha.close());
  const directory=await mkdtemp(join(tmpdir(),'wa-isolation-'));
  const password=randomUUID();
  const child=spawn(process.execPath,['src/server.js'],{env:{...process.env,PORT:'0',NODE_ENV:'test',AWAY_REPLIES_ENABLED:'false',BUSY_REPLIES_ENABLED:'false',
    ADMIN_USERNAME:'tester',ADMIN_PASSWORD:password,USER_WORKBOOK_PATH:join(directory,'users.xlsx'),WHATIX_DB_PATH:join(directory,'whatix.db'),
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
    return {name:username,Cookie:response.headers.getSetCookie().map(c=>c.split(';')[0]).join('; '),identity:await response.json()};
  }
  const call=async(who,method,path,body,phone)=>{
    const headers={'Content-Type':'application/json',...(phone?{'X-Campaign-Phone':phone}:{})};
    if(who.Cookie)headers.Cookie=who.Cookie;else headers.Authorization='Bearer '+who.token;
    const response=await fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
    const text=await response.text();
    let json=null;try{json=JSON.parse(text);}catch{ /* no body */ }
    return {status:response.status,body:json};
  };
  const ok=async(...args)=>{const r=await call(...args);assert.ok(r.status<300,args[1]+' '+args[2]+' as '+args[0].name+': '+r.status+' '+JSON.stringify(r.body));return r.body;};
  let phoneSeed=0;
  const make=async(who,username,extra)=>{
    const made=await ok(who,'POST','/admin/users',{username,password,name:username.toUpperCase(),phoneNumber:923001110000+(++phoneSeed),...extra});
    await completePasswordSetup(base,username,password);
    return made;
  };

  // --- Three realms.
  const boss=await signIn('tester');
  const hadminRow=await make(boss,'hadmin',{category:'admin',sessions:['realm-main']});
  const huserRow=await make(boss,'huser');
  const outARow=await make(boss,'outa',{category:'outsider',sessions:['a-one','a-two']});
  const outBRow=await make(boss,'outb',{category:'outsider',sessions:['b-one']});
  const outA=await signIn('outa'),outB=await signIn('outb'),hadmin=await signIn('hadmin');
  const asubRow=await make(outA,'asub',{category:'admin',sessions:['a-one']});
  const auserRow=await make(outA,'auser');
  const buserRow=await make(outB,'buser');
  const asub=await signIn('asub');
  // Each realm gives its own regular user its own number.
  await ok(boss,'PUT','/campaign-grants/'+huserRow.id,{labels:null},numbers['realm-main']);
  await ok(outA,'PUT','/inboxes/a-one/api/campaign-grants/'+auserRow.id,{labels:null},numbers['a-one']);
  await ok(outB,'PUT','/inboxes/b-one/api/campaign-grants/'+buserRow.id,{labels:null},numbers['b-one']);
  const huser=await signIn('huser'),auser=await signIn('auser'),buser=await signIn('buser');

  // The same customer phone, the same project name and the same campaign code in every realm.
  const customer=923000000555;
  const realms={
    home:{owner:boss,admin:hadmin,user:huser,userRow:huserRow,session:'realm-main',inbox:'',sessions:['home-two','realm-main'],people:['hadmin','huser','tester']},
    a:{owner:outA,admin:asub,user:auser,userRow:auserRow,session:'a-one',inbox:'/inboxes/a-one/api',sessions:['a-one','a-two'],people:['asub','auser','outa']},
    b:{owner:outB,admin:outB,user:buser,userRow:buserRow,session:'b-one',inbox:'/inboxes/b-one/api',sessions:['b-one'],people:['buser','outb']}
  };
  for(const [key,r] of Object.entries(realms)){
    r.key=key;
    r.client=await ok(r.owner,'POST',r.inbox+'/campaign-contacts',{phoneNumber:customer,username:r.user.name},numbers[r.session]);
    r.project=await ok(r.owner,'POST','/crm/projects',{name:'Shared Project'});
    r.campaign=await ok(r.owner,'POST','/crm/campaigns',{code:'SHARED'});
    await ok(r.user,'PATCH','/crm/clients/'+r.client.id,{stage:'interested'});
    await ok(r.owner,'PATCH','/crm/clients/'+r.client.id,{projectId:r.project.id,campaignId:r.campaign.id});
    // Each realm's project and campaign are assigned to its own regular user.
    await ok(r.owner,'PUT','/crm/projects/'+r.project.id+'/users',{userIds:[r.userRow.id]});
    await ok(r.owner,'PUT','/crm/campaigns/'+r.campaign.id+'/users',{userIds:[r.userRow.id]});
    r.reminder=await ok(r.user,'POST','/crm/reminders',{phoneNumber:customer,note:key+' note',dueDate:receivedDate(Date.now())});   // takes its client's project and campaign
    assert.deepEqual([r.reminder.projectId,r.reminder.campaignId],[r.project.id,r.campaign.id],key+': the reminder has the tags of its client');
    r.followUps=await ok(r.user,'POST','/crm/followups',{session:r.session,phoneNumber:customer,action:'call',note:key+' call'});
    r.task=await ok(r.owner,'POST','/tasks',{title:key+' task',assigneeId:r.userRow.id});
    r.requirement=(await ok(r.owner,'POST','/admin/offline-requirements',{name:key+' client',phone:customer,query:key+' needs',dateReceived:receivedDate(Date.now()),receivedSession:r.session})).requirement;
  }
  const list=Object.values(realms);
  const others=r=>list.filter(o=>o!==r);
  const roles=r=>[...new Set([r.owner,r.admin,r.user])];

  // The bell (GET /assignment-notices, also used when no number is open): each
  // account reads only its own notices, all from its own realm's people about its
  // own realm's numbers. Each realm's owner shares a reminder about the same
  // customer phone; only that realm's user is told.
  for(const r of list)r.shared=await ok(r.owner,'POST','/crm/reminders',{phoneNumber:customer,note:r.key+' shared',dueDate:receivedDate(Date.now())});
  for(const r of list){
    for(const who of roles(r)){
      const label=who.name+' ('+r.key+') bell';
      const notices=(await ok(who,'GET','/assignment-notices')).notices;
      assert.ok(notices.every(n=>r.sessions.includes(n.session)),label+': only numbers of their realm');
      assert.ok(notices.every(n=>r.people.includes(n.assignedBy.username)),label+': only from people of their realm');
      for(const o of others(r))assert.ok(!notices.some(n=>n.reminder?.id===o.shared.id),label+': never a reminder of another realm');
    }
    const userNotices=(await ok(r.user,'GET','/assignment-notices')).notices;
    assert.ok(userNotices.some(n=>n.type==='contact.assigned' && n.phoneNumber===String(customer)),r.key+': the user is told of their customer');
    assert.ok(userNotices.some(n=>n.type==='reminder.shared' && n.reminder.id===r.shared.id),r.key+': the user is told of the reminder their admin shared');
  }
  // Removed again (the checks below count one reminder per realm); its notice goes with it.
  for(const r of list){
    assert.equal((await call(r.owner,'DELETE','/crm/reminders/'+r.shared.id)).status,204);
    assert.ok(!(await ok(r.user,'GET','/assignment-notices')).notices.some(n=>n.reminder?.id===r.shared.id),r.key+': the notice of a removed reminder is gone');
  }

  for(const r of list){
    for(const who of roles(r)){
      const admin=who!==r.user,label=who.name+' ('+r.key+')';
      // Numbers: only their own realm's ever appear, and another realm's inbox is closed.
      const sessions=(await ok(who,'GET','/my-campaigns')).sessions.map(s=>s.name);
      assert.ok(sessions.every(s=>r.sessions.includes(s)),label+' sees only their realm\'s numbers: '+sessions);
      for(const o of others(r))for(const s of o.sessions){
        const path=s==='realm-main'?'/realm-main/chats/overview':'/inboxes/'+s+'/api/'+s+'/chats/overview';
        assert.equal((await call(who,'GET',path)).status,403,label+' is refused '+s);
        assert.equal((await call(who,'GET',(s==='realm-main'?'':'/inboxes/'+s+'/api')+'/chat-list')).status,403,label+' is refused the chat list of '+s);
      }
      // Client records: their own realm's customer only, with their own realm's project and follow-ups.
      const clients=(await ok(who,'GET','/crm/clients')).clients;
      assert.deepEqual(clients.map(c=>c.id),[r.client.id],label+' sees only their realm\'s client');
      assert.deepEqual([clients[0].projectId,clients[0].campaignId,clients[0].followUps],[r.project.id,r.campaign.id,1],label+': their own tags and follow-up count');
      assert.equal((await ok(who,'GET','/crm/summary')).totals.total,1,label+' summary');
      assert.deepEqual((await ok(who,'GET','/crm/projects')).projects.map(p=>p.id),[r.project.id],label+' projects');
      assert.deepEqual((await ok(who,'GET','/crm/campaigns')).campaigns.map(c=>c.id),[r.campaign.id],label+' campaigns');
      const day=receivedDate(Date.now());
      assert.deepEqual((await ok(who,'GET','/crm/reminders?from='+day+'&to='+day)).reminders.map(x=>x.id),admin||who===r.user?[r.reminder.id]:[],label+' reminders');
      const tasks=(await ok(who,'GET','/tasks')).tasks.map(x=>x.id);
      assert.deepEqual(tasks,[r.task.id],label+' tasks');
      if(admin)assert.deepEqual((await ok(who,'GET','/admin/offline-requirements')).requirements.map(x=>x.id),[r.requirement.id],label+' requirements');
      for(const o of others(r)){
        const against=label+' against realm '+o.key;
        // Another realm's records cannot be read or changed, even knowing their IDs.
        assert.equal((await call(who,'PATCH','/crm/clients/'+o.client.id,{stage:'waste'})).status,404,against+': client');
        assert.equal((await call(who,'PATCH','/crm/clients/'+r.client.id,{projectId:o.project.id})).status,admin?422:403,against+': project');
        assert.equal((await call(who,'POST','/crm/reminders',{note:'x',dueDate:day,campaignId:o.campaign.id})).status,admin?422:403,against+': campaign tag');
        assert.equal((await call(who,'DELETE','/crm/projects/'+o.project.id)).status,admin?404:403,against+': remove project');
        assert.equal((await call(who,'PATCH','/crm/reminders/'+o.reminder.id,{note:'x'})).status,404,against+': reminder');
        assert.equal((await call(who,'GET','/crm/followups?session='+o.session+'&phone='+customer)).status,404,against+': follow-ups');
        assert.equal((await call(who,'POST','/crm/followups',{session:o.session,phoneNumber:customer,action:'call'})).status,404,against+': log follow-up');
        assert.equal((await call(who,'GET','/tasks/'+o.task.id)).status,404,against+': task');
        if(admin){
          assert.equal((await call(who,'PUT','/crm/projects/'+r.project.id+'/users',{userIds:[o.userRow.id]})).status,400,against+': assign a project to their user');
          assert.equal((await call(who,'PUT','/crm/projects/'+o.project.id+'/users',{userIds:[r.userRow.id]})).status,404,against+': assign their project');
          assert.equal((await call(who,'PATCH','/admin/offline-requirements/'+o.requirement.id,{name:'x',phone:customer,query:'x',dateReceived:day,receivedSession:o.session})).status,404,against+': requirement');
          assert.equal((await call(who,'POST','/tasks',{title:'x',assigneeId:o.userRow.id})).status,422,against+': task for their user');
          // Nobody gives their number to another realm's user.
          assert.equal((await call(who,'PUT',r.inbox+'/campaign-grants/'+o.userRow.id,{labels:null},numbers[r.session])).status,who===r.admin&&r.admin!==r.owner&&r.key==='a'?422:422,against+': grant');
        }
      }
    }
    // People: each realm's directory lists its own people only (an Outsider is hidden from their own Sub-Admins).
    assert.deepEqual((await ok(r.owner,'GET','/admin/users')).users.map(u=>u.username).sort(),r.key==='home'?['hadmin','huser','tester']:r.people,r.key+' owner directory');
    for(const o of others(r))for(const row of [o.userRow])
      assert.equal((await call(r.owner,'GET','/admin/users/'+row.id)).status,r.key==='home'?200:404,r.key+' owner reads '+o.key+' user profile');
  }
  assert.deepEqual((await ok(asub,'GET','/admin/users')).users.map(u=>u.username).sort(),['asub','auser'],'a Sub-Admin does not see their Outsider');
  assert.equal((await call(asub,'GET','/admin/users/'+outARow.id)).status,404);
  // The CRM user filter follows the hierarchy: an Outsider is offered their Sub-Admin and users
  // (and can filter to the Sub-Admin); a Sub-Admin only themselves and the users.
  assert.deepEqual((await ok(outA,'GET','/crm/clients')).users.map(u=>u.username),['outa','asub','auser']);
  assert.deepEqual((await ok(outA,'GET','/crm/summary')).users.map(u=>u.username),['outa','asub','auser']);
  await ok(outA,'GET','/crm/clients?user='+asubRow.id);
  assert.deepEqual((await ok(asub,'GET','/crm/clients')).users.map(u=>u.username),['asub','auser']);
  assert.equal((await call(outA,'GET','/admin/users/'+outBRow.id)).status,404,'one Outsider cannot see another');
  assert.equal((await call(outA,'GET','/admin/users/'+hadminRow.id)).status,404,'an Outsider cannot see the home realm');
  // The same customer has a separate follow-up trail in each realm.
  await ok(auser,'POST','/crm/followups',{session:'a-one',phoneNumber:customer,action:'meeting',note:'Met at the site'});
  assert.deepEqual([(await ok(huser,'GET','/crm/followups?session=realm-main&phone='+customer)).count,(await ok(auser,'GET','/crm/followups?session=a-one&phone='+customer)).count,
    (await ok(buser,'GET','/crm/followups?session=b-one&phone='+customer)).count],[1,2,1]);

  // --- The Super Admin's supervision of an Outsider. He manages the Outsider's
  // own account and sees the people they created (Outsiders list), but cannot
  // change those people, and none of the realm's records show in his own screens.
  const outsiders=(await ok(boss,'GET','/admin/users?scope=outsiders')).users;
  assert.deepEqual(outsiders.map(u=>[u.username,(u.members??[]).map(m=>m.username).sort()]).sort(),[['outa',['asub','auser']],['outb',['buser']]]);
  assert.equal((await call(boss,'PATCH','/admin/users/'+outARow.id,{name:'Outsider A'})).status,200,'the Super Admin manages the Outsider');
  assert.equal((await call(boss,'PATCH','/admin/users/'+auserRow.id,{name:'x'})).status,403,'but not the people they created');
  assert.equal((await call(boss,'DELETE','/admin/users/'+asubRow.id)).status,403);
  assert.equal((await call(boss,'POST','/admin/users/'+buserRow.id+'/ban',{banLogin:true})).status,403);
  assert.equal((await call(hadmin,'GET','/admin/users?scope=outsiders')).status,403,'only the Super Admin supervises Outsiders');
  // Impersonating the Outsider: the tab works inside realm A only, as A, and the start is logged.
  // The Outsider's own session carries on untouched.
  const started=await ok(boss,'POST','/admin/users/'+outARow.id+'/impersonate');
  const claimed=await (await fetch(base+'/auth/impersonation/claim',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:started.code})})).json();
  const asA={name:'impersonating outa',token:claimed.access};
  assert.deepEqual([claimed.username,claimed.realm,claimed.realmOwner,claimed.actor],['outa',outARow.id,true,'tester']);
  assert.deepEqual((await ok(asA,'GET','/crm/clients')).clients.map(c=>c.id),[realms.a.client.id]);
  assert.deepEqual((await ok(asA,'GET','/admin/users')).users.map(u=>u.username).sort(),['asub','auser','outa']);
  assert.ok((await ok(asA,'GET','/my-campaigns')).sessions.every(s=>realms.a.sessions.includes(s.name)));
  assert.equal((await call(asA,'GET','/realm-main/chats/overview')).status,403,'impersonating A never opens home numbers');
  // The tab treats A's own account as A does: listed, and never edited, banned or
  // deleted from inside (deleting an Outsider would erase their whole realm).
  // These once compared with the session key ("imp <uuid>") and got it wrong.
  assert.equal((await call(asA,'GET','/admin/users/'+outARow.id)).status,200);
  for(const [method,path,body] of [['PATCH','/admin/users/'+outARow.id,{name:'x'}],['POST','/admin/users/'+outARow.id+'/ban',{banLogin:true}],['DELETE','/admin/users/'+outARow.id]]){
    const own=(await call(outA,method,path,body)).status,impersonated=(await call(asA,method,path,body)).status;
    assert.ok(own>=400,'an Outsider cannot '+method+' their own account ('+own+')');
    assert.equal(impersonated,own,'nor can an impersonation of them: '+method);
  }
  assert.equal((await call(asA,'GET','/admin/impersonation-log')).status,403);
  assert.equal((await call(outA,'GET','/auth/me')).status,200,'the Outsider\'s own session is untouched');
  const log=(await ok(boss,'GET','/admin/impersonation-log')).log;
  assert.deepEqual([log[0].targetName,log[0].actorName,log[0].targetRealm],['outa','tester',outARow.id]);
  await ok(asA,'POST','/auth/impersonation/stop');
  // Outsiders and their people never get these powers.
  for(const who of [outA,asub,outB,hadmin]){
    assert.equal((await call(who,'POST','/admin/users/'+huserRow.id+'/impersonate')).status,403,who.name+' cannot impersonate');
    assert.equal((await call(who,'GET','/admin/impersonation-log')).status,403,who.name+' cannot read the log');
  }
  // The Super Admin's own screens still show only home records after all of this.
  assert.deepEqual((await ok(boss,'GET','/crm/clients')).clients.map(c=>c.id),[realms.home.client.id]);
  assert.deepEqual((await ok(boss,'GET','/tasks')).tasks.map(x=>x.id),[realms.home.task.id]);
});
