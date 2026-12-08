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
import { completePasswordSetup, testDatabase } from './test-database.js';
import { addMonths, state, subscriptionStore, DEMO_DAYS } from '../src/subscriptions.js';
import { connectDatabase } from '../src/sqlite.js';

const DAY=86400000;
test('a subscription: the demo, renewals by the month, more demo days and ending', async t => {
  const db=await testDatabase(t);
  let now=Date.parse('2026-01-31T10:00:00.000Z');
  const store=subscriptionStore(db,{clock:()=>now});
  const id=await db.use(async s=>{
    const made=await s.run("INSERT INTO users(NAME,USER_NAME,PASSWORD,BAN_LOGIN,IS_ADMIN) VALUES('Out','out','x',0,1)");
    await s.run('UPDATE users SET REALM=ID WHERE ID=?',[made.id]);
    return made.id;
  });
  await db.transaction(s=>store.startIn(s,id,'boss'));
  let row=await store.get(id);
  assert.deepEqual([row.plan,Date.parse(row.endsAt)-now],['demo',DEMO_DAYS*DAY]);
  assert.deepEqual((({status,daysLeft,endingSoon})=>[status,daysLeft,endingSoon])(state(row,now)),['demo',15,false]);
  assert.equal(state(row,now+11*DAY).endingSoon,true);
  // Due (the realm's notice and the Super Admin's bell): 2 days or less left, not yet over.
  assert.deepEqual([12,13,14.5].map(d=>state(row,now+d*DAY).due),[false,true,true]);
  assert.equal(state(row,now+15*DAY).due,false);
  assert.equal(state(row,now+15*DAY).status,'expired');
  assert.equal(state(null).status,'none');
  // Months are calendar months, ending on the last day when the month is shorter.
  assert.equal(new Date(addMonths(Date.parse('2026-01-31T10:00:00Z'),1)).toISOString(),'2026-02-28T10:00:00.000Z');
  assert.equal(new Date(addMonths(Date.parse('2026-11-15T10:00:00Z'),3)).toISOString(),'2027-02-15T10:00:00.000Z');
  // More demo days are added to the end; paying during the demo keeps the days that were left.
  row=await store.extendDemo(id,{days:5,note:'asked'},'boss');
  assert.equal(Date.parse(row.endsAt)-now,20*DAY);
  const demoEnd=Date.parse(row.endsAt);
  row=await store.renew(id,{months:1,amount:'5000 PKR',note:null},'boss');
  assert.deepEqual([row.plan,Date.parse(row.endsAt)],['monthly',addMonths(demoEnd,1)]);
  await assert.rejects(store.extendDemo(id,{days:5},'boss'),{status:409});
  // Renewed after it ran out: the new period starts now, not at the old end.
  now=Date.parse(row.endsAt)+10*DAY;
  assert.equal(state(row,now).status,'expired');
  row=await store.renew(id,{months:2},'boss');
  assert.deepEqual([Date.parse(row.endsAt),row.startedAt],[addMonths(now,2),new Date(now).toISOString()]);
  row=await store.end(id,{note:'left'},'boss');
  assert.equal(Date.parse(row.endsAt),now);
  await assert.rejects(store.end(id,{},'boss'),{status:409});
  await assert.rejects(store.renew(id+99,{months:1},'boss'),{status:404});
  assert.deepEqual((await store.history(id)).map(e=>e.kind),['ended','renewed','renewed','demo_extended','demo_started']);
  assert.equal((await store.history(id))[2].amount,'5000 PKR');
  // Our own realm: outside the subscription. It never ends and cannot be renewed, extended or ended.
  row=await store.setOwn(id,{own:true,note:'Ours'},'boss');
  assert.deepEqual((({status,own,endsAt,daysLeft})=>[status,own,endsAt,daysLeft])(state(row,now+900*DAY)),['own',true,null,null]);
  await assert.rejects(store.setOwn(id,{own:true},'boss'),{status:409});
  for(const act of [()=>store.renew(id,{months:1},'boss'),()=>store.extendDemo(id,{days:1},'boss'),()=>store.end(id,{},'boss')])await assert.rejects(act(),{status:409});
  // The tag taken off after the old period ran out: a fresh demo, not an instant cut-off.
  row=await store.setOwn(id,{own:false},'boss');
  assert.deepEqual([row.own,row.plan,Date.parse(row.endsAt)-now],[0,'demo',DEMO_DAYS*DAY]);
  // Taken off while the period still runs: back on exactly what it had.
  row=await store.renew(id,{months:1},'boss');
  const kept=row.endsAt;
  await store.setOwn(id,{own:true},'boss');
  row=await store.setOwn(id,{own:false},'boss');
  assert.deepEqual([row.plan,row.endsAt],['monthly',kept]);
  await db.use(s=>s.run('DELETE FROM subscription_events WHERE realm=? AND ID>5',[id]));
  // The history and the subscription go with the Outsider.
  await db.use(s=>s.run('DELETE FROM users WHERE ID=?',[id]));
  assert.deepEqual([await store.get(id),await store.history(id)],[undefined,[]]);
});

test('subscriptions: only the Super Admin manages them, and a realm whose period is over cannot sign in', {timeout:60000}, async t => {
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
  const directory=await mkdtemp(join(tmpdir(),'wa-subs-'));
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
  const login=async username=>{
    const response=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({credentials:Buffer.from(JSON.stringify({username,password})).toString('base64')})});
    return {status:response.status,body:await response.json().catch(()=>null)};
  };
  const hadmin=await make(boss,'hadmin',{category:'admin',sessions:['realm-main']});
  await make(boss,'huser');
  // Registering an Outsider starts the demo.
  const out=await make(boss,'out1',{category:'outsider',sessions:['second']});
  let outS=await signIn('out1');
  const sub=await make(outS,'osub',{category:'admin',sessions:['second']});
  await make(outS,'oscar');
  let subS=await signIn('osub'),oscarS=await signIn('oscar');
  const adminS=await signIn('hadmin'),userS=await signIn('huser');
  const listed=(await call(boss,'GET','/admin/subscriptions')).body;
  assert.deepEqual(listed.subscriptions.map(s=>[s.username,s.plan,s.status,s.daysLeft,s.users]),[['out1','demo','demo',15,2]]);
  assert.deepEqual(listed.summary,{total:1,own:0,demo:1,active:0,expired:0,endingSoon:0,due:0,usersRequests:0});
  assert.equal(listed.noticeDays,2);
  // No notice with 15 days left. The Outsiders grid carries each realm's payment status.
  assert.equal((await login('oscar')).body.subscription,null);
  oscarS=await signIn('oscar');
  const grid=(await call(boss,'GET','/admin/users?scope=outsiders')).body.users;
  assert.deepEqual(grid.map(g=>[g.username,g.subscription.status,g.subscription.daysLeft,g.members.some(m=>'subscription' in m)]),[['out1','demo',15,false]]);
  assert.equal((await call(outS,'GET','/admin/users')).body.users.some(u=>'subscription' in u),false);
  const one=(await call(boss,'GET','/admin/subscriptions/'+out.id)).body;
  assert.deepEqual(one.history.map(e=>[e.kind,e.days,e.actor]),[['demo_started',15,'tester']]);
  // The realm's owner sees its own subscription (read-only); nobody else has the tab or the answer.
  assert.equal((await call(outS,'GET','/auth/me')).body.subscriptionTab,true);
  for(const who of [subS,oscarS,adminS,userS,boss])assert.equal((await call(who,'GET','/auth/me')).body.subscriptionTab,false);
  const mine=await call(outS,'GET','/my-subscription');
  assert.equal(mine.status,200);
  assert.deepEqual((({plan,status,daysLeft,own})=>[plan,status,daysLeft,own])(mine.body.subscription),['demo','demo',15,false]);
  assert.deepEqual(mine.body.subscription.history.map(e=>[e.kind,e.days,'actor' in e,'note' in e]),[['demo_started',15,false,false]]);
  for(const who of [subS,oscarS,adminS,userS,boss])assert.equal((await call(who,'GET','/my-subscription')).status,403);
  assert.equal((await call({Cookie:''},'GET','/my-subscription')).status,401);

  // Nobody else sees or changes it: the Outsider, their people, and the Super Admin's own admins and users.
  for(const who of [outS,subS,oscarS,adminS,userS]){
    assert.equal((await call(who,'GET','/admin/subscriptions')).status,403);
    assert.equal((await call(who,'GET','/admin/subscriptions/'+out.id)).status,403);
    for(const [path,body] of [['renew',{months:12}],['demo',{days:30}],['end',{}]])
      assert.equal((await call(who,'POST','/admin/subscriptions/'+out.id+'/'+path,body)).status,403);
  }
  assert.equal((await fetch(base+'/admin/subscriptions')).status,401);
  // Only an Outsider has one; bad input is refused.
  for(const id of [hadmin.id,sub.id,999999,'x'])assert.equal((await call(boss,'POST','/admin/subscriptions/'+id+'/renew',{months:1})).status,404);
  for(const months of [0,25,1.5,'3',null])assert.equal((await call(boss,'POST','/admin/subscriptions/'+out.id+'/renew',{months})).status,400);
  for(const days of [0,91,'7'])assert.equal((await call(boss,'POST','/admin/subscriptions/'+out.id+'/demo',{days})).status,400);
  assert.equal((await call(boss,'POST','/admin/subscriptions/'+out.id+'/renew',{months:1,note:'x'.repeat(301)})).status,400);
  assert.equal((await call(boss,'POST','/admin/subscriptions/'+out.id+'/demo',{days:5,note:'More time'})).body.daysLeft,20);

  // 36 hours left: every person of the realm is told at sign-in, refresh and /me; nobody else is.
  // (The end is moved in the database, then a tag on and off makes the server read it again.)
  const direct=await connectDatabase(dbPath);
  await direct.use(s=>s.run('UPDATE subscriptions SET ends_at=? WHERE realm=?',[new Date(Date.now()+36*3600000).toISOString(),out.id]));
  await direct.close();
  for(const own of [true,false])assert.equal((await call(boss,'POST','/admin/subscriptions/'+out.id+'/own',{own})).status,200);
  for(const name of ['out1','osub','oscar']){
    const signed=await login(name);
    assert.deepEqual([signed.status,signed.body.subscription?.plan,signed.body.subscription?.daysLeft],[200,'demo',2],name);
    assert.ok(Number.isFinite(signed.body.signedInAt));
  }
  outS=await signIn('out1');subS=await signIn('osub');oscarS=await signIn('oscar');
  assert.equal((await call(oscarS,'GET','/auth/me')).body.subscription.daysLeft,2);
  for(const who of [boss,adminS,userS])assert.equal((await call(who,'GET','/auth/me')).body.subscription,null);
  const due=(await call(boss,'GET','/admin/subscriptions')).body;
  assert.deepEqual([due.summary.due,due.subscriptions[0].due],[1,true]);
  assert.equal((await call(boss,'GET','/admin/users?scope=outsiders')).body.users[0].subscription.due,true);

  // Ended: the whole realm is signed out at once and cannot sign in. The home realm is untouched.
  const ended=await call(boss,'POST','/admin/subscriptions/'+out.id+'/end',{note:'Demo over'});
  assert.deepEqual([ended.status,ended.body.status,ended.body.daysLeft],[200,'expired',0]);
  for(const who of [outS,subS,oscarS])assert.equal((await call(who,'GET','/auth/me')).status,401);
  for(const name of ['out1','osub','oscar']){
    const refused=await login(name);
    assert.equal(refused.status,403);
    assert.match(refused.body.error,/subscription has ended/i);
  }
  // A wrong password learns nothing about the subscription.
  const wrong=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({credentials:Buffer.from(JSON.stringify({username:'out1',password:'nope-'+password})).toString('base64')})});
  assert.equal(wrong.status,401);
  assert.equal((await call(adminS,'GET','/auth/me')).status,200);
  assert.equal((await call(userS,'GET','/auth/me')).status,200);
  assert.equal((await call(boss,'POST','/admin/subscriptions/'+out.id+'/end',{})).status,409);
  assert.equal((await call(boss,'GET','/admin/subscriptions')).body.summary.expired,1);

  // Marked as our own while it is over: everyone is back without a renewal, and it cannot be ended.
  for(const who of [adminS,userS])assert.equal((await call(who,'POST','/admin/subscriptions/'+out.id+'/own',{own:true})).status,403);
  assert.equal((await call(boss,'POST','/admin/subscriptions/'+out.id+'/own',{own:'yes'})).status,400);
  const ours=await call(boss,'POST','/admin/subscriptions/'+out.id+'/own',{own:true,note:'Our second office'});
  assert.deepEqual([ours.status,ours.body.status,ours.body.own,ours.body.endsAt],[200,'own',true,null]);
  assert.deepEqual([(await login('oscar')).status,(await call(boss,'GET','/admin/subscriptions')).body.summary.own],[200,1]);
  // A realm of our own has no subscription to show its owner.
  outS=await signIn('out1');
  assert.equal((await call(outS,'GET','/auth/me')).body.subscriptionTab,false);
  assert.deepEqual((await call(outS,'GET','/my-subscription')).body,{subscription:null});
  for(const [path,body] of [['renew',{months:1}],['demo',{days:5}],['end',{}],['own',{own:true}]])
    assert.equal((await call(boss,'POST','/admin/subscriptions/'+out.id+'/'+path,body)).status,409);
  // The tag taken off: the old period was over, so a fresh demo starts instead of a cut-off.
  const back=await call(boss,'POST','/admin/subscriptions/'+out.id+'/own',{own:false});
  assert.deepEqual([back.body.status,back.body.daysLeft,back.body.own],['demo',15,false]);
  assert.equal((await call(boss,'POST','/admin/subscriptions/'+out.id+'/end',{})).status,200);
  assert.equal((await login('oscar')).status,403);

  // Renewed: everyone is back, with what they had.
  const renewed=await call(boss,'POST','/admin/subscriptions/'+out.id+'/renew',{months:3,amount:'15000 PKR',note:'Bank transfer'});
  assert.deepEqual([renewed.status,renewed.body.plan,renewed.body.status],[200,'monthly','active']);
  assert.ok(renewed.body.daysLeft>=89 && renewed.body.daysLeft<=92);
  assert.deepEqual(renewed.body.history.map(e=>e.kind),['renewed','ended','own_cleared','own_set','ended','own_cleared','own_set','demo_extended','demo_started']);
  assert.deepEqual([renewed.body.history[0].months,renewed.body.history[0].amount,renewed.body.history[0].note],[3,'15000 PKR','Bank transfer']);
  outS=await signIn('out1');subS=await signIn('osub');oscarS=await signIn('oscar');
  assert.deepEqual((await call(outS,'GET','/admin/users')).body.users.map(u=>u.username).sort(),['oscar','osub','out1']);
  // The owner sees the payment (months and amount), never the Super Admin's note.
  const paid=(await call(outS,'GET','/my-subscription')).body.subscription;
  assert.deepEqual([paid.plan,paid.status,paid.history[0].kind,paid.history[0].months,paid.history[0].amount,paid.history[0].note],['monthly','active','renewed',3,'15000 PKR',undefined]);
  assert.deepEqual(paid.history.map(e=>e.kind),['renewed','ended','ended','demo_extended','demo_started']);   // the "our own" tag is the provider's bookkeeping
  assert.equal((await call(boss,'POST','/admin/subscriptions/'+out.id+'/demo',{days:5})).status,409);   // no demo after paying
  // People per realm: 20 by default (owner included), checked when one more is added.
  assert.deepEqual((await call(outS,'GET','/admin/user-limit')).body,{limit:20,used:3});
  assert.deepEqual((await call(subS,'GET','/admin/user-limit')).body,{limit:20,used:3});
  assert.deepEqual((await call(boss,'GET','/admin/user-limit')).body,{limit:null});   // the Super Admin's own organisation
  for(const who of [subS,oscarS])assert.equal((await call(who,'POST','/admin/subscriptions/'+out.id+'/users',{limit:50})).status,403);
  for(const limit of [0,10001,'5',null,2.5])assert.equal((await call(boss,'POST','/admin/subscriptions/'+out.id+'/users',{limit})).status,400,String(limit));
  const four=await call(boss,'POST','/admin/subscriptions/'+out.id+'/users',{limit:4});
  assert.deepEqual([four.status,four.body.userLimit,four.body.usedUsers,four.body.history[0].kind,four.body.history[0].users],[200,4,3,'users_limit',4]);
  await make(outS,'agent4');                                                          // the 4th: allowed
  const full=account=>call(outS,'POST','/admin/users',account);
  const refused=await full(account('agent5'));
  assert.deepEqual([refused.status,refused.body.code,refused.body.limit,refused.body.used,refused.body.owner,refused.body.requested],[409,'user_limit',4,4,true,true]);
  assert.match(refused.body.error,/limit of 4 users.*Contact your Whatix provider/);
  assert.equal((await call(boss,'GET','/admin/users')).body.users.some(u=>u.username==='agent5'),false);   // not kept
  assert.equal((await full(account('agent5',{category:'admin',sessions:[]}))).status,409);                  // a Manager neither
  const byManager=await call(subS,'POST','/admin/users',account('agent6'));
  assert.deepEqual([byManager.status,byManager.body.owner,byManager.body.requested],[409,false,undefined]);
  assert.match(byManager.body.error,/Contact your admin/);
  // The Super Admin sees the owner's request (asked twice, kept from the first time).
  let listed2=(await call(boss,'GET','/admin/subscriptions')).body;
  assert.equal(listed2.summary.usersRequests,1);
  assert.deepEqual([listed2.subscriptions.find(s=>s.id===out.id).usersRequest.tries,listed2.defaultUsers],[2,20]);
  // Paid for two more: the request is answered and two more can be added.
  const six=await call(boss,'POST','/admin/subscriptions/'+out.id+'/users',{limit:6,amount:'2000 PKR',note:'2 extra users'});
  assert.deepEqual([six.body.userLimit,six.body.usersRequest],[6,null]);
  await make(subS,'agent6');await make(outS,'agent7');
  assert.equal((await full(account('agent8'))).status,409);
  const seen=(await call(outS,'GET','/my-subscription')).body.subscription;
  assert.deepEqual([seen.users,seen.history[0].kind,seen.history[0].users,seen.history[0].amount],[{limit:6,used:6},'users_limit',6,'2000 PKR']);
  // Dismissed without a change; nothing to dismiss after that.
  assert.equal((await call(boss,'DELETE','/admin/subscriptions/'+out.id+'/users-request')).body.usersRequest,null);
  assert.equal((await call(boss,'DELETE','/admin/subscriptions/'+out.id+'/users-request')).status,409);
  // A realm of our own has no limit; back on the subscription, the limit holds again.
  assert.equal((await call(boss,'POST','/admin/subscriptions/'+out.id+'/own',{own:true})).status,200);
  assert.deepEqual((await call(outS,'GET','/admin/user-limit')).body,{limit:null});
  await make(outS,'agent8');
  assert.equal((await call(boss,'POST','/admin/subscriptions/'+out.id+'/users',{limit:30})).status,409);
  assert.equal((await call(boss,'POST','/admin/subscriptions/'+out.id+'/own',{own:false})).status,200);
  assert.deepEqual((await call(outS,'GET','/admin/user-limit')).body,{limit:6,used:7});
  assert.equal((await full(account('agent9'))).status,409);
  // One place left and two people registered at the same moment: exactly one is kept.
  assert.equal((await call(boss,'POST','/admin/subscriptions/'+out.id+'/users',{limit:8})).status,200);
  const both=await Promise.all([full(account('agent9')),call(subS,'POST','/admin/users',account('agentx'))]);
  assert.deepEqual(both.map(r=>r.status).sort(),[201,409]);
  assert.deepEqual((await call(outS,'GET','/admin/user-limit')).body,{limit:8,used:8});
  // Deleting the Outsider removes the subscription with the realm.
  assert.equal((await call(boss,'DELETE','/admin/users/'+out.id)).status,204);
  assert.deepEqual((await call(boss,'GET','/admin/subscriptions')).body.subscriptions,[]);
});
