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
import { primeManagers } from '../src/prime-managers.js';
import { campaignStore } from '../src/campaigns.js';
import * as schemas from '../src/sqlite.js';

// The rules on their own: who is prime on each number, the title moving with that number's customers.
test('prime manager per number: the oldest manager allotted it until the owner chooses; the title moves that number only',async t=>{
  const db=await testDatabase(t);
  await db.use(async s=>{
    const add=(id,username,admin,realm=0,banned=0)=>s.run('INSERT INTO users(ID,NAME,USER_NAME,PASSWORD,BAN_LOGIN,IS_ADMIN,REALM) VALUES(?,?,?,?,?,?,?)',[id,username,username,'x',banned,admin,realm]);
    await add(1,'boss',1);await add(2,'m1',1);await add(3,'m2',1);await add(4,'u1',0);await add(5,'m3',1);
    await add(10,'out',1,10);await add(11,'sub',1,10);await add(12,'sub2',1,10,1);
    await s.run("INSERT INTO realm_numbers(session,realm,allotted_at) VALUES('theirs',10,'x')");
    // m1 has both home numbers, m3 only 'two'; m2 none yet. sub has the Outsider's number.
    await s.run("INSERT INTO admin_numbers(user_id,session,allotted_at) VALUES(2,'main','x'),(2,'two','x'),(5,'two','x'),(11,'theirs','x'),(12,'theirs','x')");
  });
  const primes=primeManagers(db,{superUser:'boss'}),campaigns=campaignStore(db);
  assert.deepEqual(await primes.current(0,'main'),{id:2,username:'m1',name:'m1',chosen:false});
  assert.equal((await primes.current(0,'two')).username,'m1');
  assert.equal((await primes.current(10,'theirs')).username,'sub');      // sub2 is banned
  assert.equal(await primes.current(0,'three'),null);                    // a number no manager has
  // A new customer goes to them; one already held does not move; the same one twice is one row.
  const given=await campaigns.claimIfFree('main','15550001111',923000000001,2);
  assert.equal(given.username,'m1');
  assert.equal(await campaigns.claimIfFree('main','15550001111',923000000001,3),null);
  assert.equal(await campaigns.claimIfFree('main','15550001111',923000000001,2),null);
  await db.use(s=>s.run("UPDATE campaign_contacts SET stage='interested' WHERE ID=?",[given.id]));
  await campaigns.claimIfFree('two','15550002222',923000000002,2);
  // Only managers of the realm, not banned, may be chosen; the owner and users may not.
  for(const [realm,id] of [[0,1],[0,4],[0,11],[10,10],[10,12],[0,99]])
    assert.equal(await primes.set(realm,'main',id,1).then(()=>200,error=>error.status),422,realm+'/'+id);
  // The title of 'main' moves to m2: m1's customers on 'main' (with their stage) go to m2,
  // and 'main' is allotted to m2. 'two' and its customer stay with m1.
  const moved=await primes.set(0,'main',3,1);
  assert.deepEqual([moved.moved,moved.allotted,moved.previous.username],[1,true,'m1']);
  assert.deepEqual(await primes.current(0,'main'),{id:3,username:'m2',name:'m2',chosen:true});
  assert.equal((await primes.current(0,'two')).username,'m1');
  const held=await db.use(s=>s.all(`SELECT u.USER_NAME AS username,c.phone_number AS phone,c.stage FROM campaign_contacts c
    JOIN campaign_grants g ON g.ID=c.grant_id JOIN users u ON u.ID=g.user_id ORDER BY c.phone_number`));
  assert.deepEqual(held,[{username:'m2',phone:923000000001,stage:'interested'},{username:'m1',phone:923000000002,stage:'new'}]);
  assert.deepEqual((await db.use(s=>s.all('SELECT session FROM admin_numbers WHERE user_id=3 ORDER BY session'))).map(r=>r.session),['main']);
  // Another number, another choice: m3 for 'two'.
  assert.equal((await primes.set(0,'two',5,1)).allotted,false);
  assert.deepEqual((await primes.list(0,['main','two','three'])).map(row=>[row.session,row.prime?.username??null]),[['main','m2'],['two','m3'],['three',null]]);
  // Banned or deleted, the chosen one is passed over for the oldest manager left on that number.
  await db.use(s=>s.run('UPDATE users SET BAN_LOGIN=1 WHERE ID=3'));primes.touch();
  assert.equal((await primes.current(0,'main')).username,'m1');
  await db.use(s=>s.run('DELETE FROM users WHERE ID=2'));primes.touch();
  assert.equal(await primes.current(0,'main'),null);
  await db.use(s=>s.run('UPDATE users SET BAN_LOGIN=0 WHERE ID=3'));primes.touch();
  assert.deepEqual(await primes.current(0,'main'),{id:3,username:'m2',name:'m2',chosen:true});
  // Deleting the realm's Outsider takes the row with its people.
  await primes.set(10,'theirs',11,10);
  await db.use(s=>s.run('DELETE FROM users WHERE REALM=10'));
  assert.equal((await db.use(s=>s.get('SELECT COUNT(*) AS n FROM prime_managers WHERE realm=10'))).n,0);
});

// Schema 27: a realm-wide choice made before becomes the choice of each number the chosen manager has.
test('upgrading to schema 27 keeps the chosen prime manager on their numbers',async t=>{
  const db=await schemas.connectDatabase(':memory:');
  t.after(()=>db.close());
  const before=['schema','campaignSchema','auditSchema','indexSchema','labelScopeSchema','receivedBySchema','passwordChangeSchema','realmSchema','adminNumberSchema',
    'crmSchema','crmCampaignSchema','crmProgressSchema','taskSchema','impersonationSchema','crmProjectSchema','reminderSharingSchema','crmAssignmentSchema',
    'subscriptionSchema','ownRealmSchema','messageStoreSchema','chatReadSchema','userLimitSchema','renewalRequestSchema','receiptSchema','primeQuickMediaSchema','quickMediaFilesSchema'];
  await db.use(s=>s.exec(before.map(name=>schemas[name]).join('')));
  await db.use(async s=>{
    for(const [id,name] of [[1,'boss'],[2,'m1'],[3,'m2']])await s.run('INSERT INTO users(ID,NAME,USER_NAME,PASSWORD,BAN_LOGIN,IS_ADMIN,REALM) VALUES(?,?,?,?,0,1,0)',[id,name,name,'x']);
    await s.run("INSERT INTO admin_numbers(user_id,session,allotted_at) VALUES(2,'main','x'),(3,'main','x'),(3,'two','x')");
    await s.run("INSERT INTO prime_managers(realm,user_id,set_by,set_at) VALUES(0,3,1,'x')");
    await s.exec(schemas.primePerNumberSchema);
  });
  assert.deepEqual(await db.use(s=>s.all('SELECT realm,session,user_id AS id FROM prime_managers ORDER BY session')),[{realm:0,session:'main',id:3},{realm:0,session:'two',id:3}]);
  const primes=primeManagers(db,{superUser:'boss'});
  assert.equal((await primes.current(0,'main')).username,'m2');   // chosen, though m1 is older
});

// End to end: real server, mock WAHA. New customers go to the prime manager; the
// owner alone sees and moves the title.
test('new customer chats go to the prime manager; only the owner sees and moves the title',{timeout:60000},async t=>{
  const SESSION='prime-test',OWN='15550004444';
  const http=createServer((req,res)=>{
    const url=new URL(req.url,'http://localhost');
    res.setHeader('Content-Type','application/json');
    if(url.pathname==='/api/sessions/'+SESSION)return res.end(JSON.stringify({name:SESSION,status:'WORKING',me:{id:OWN+'@c.us'}}));
    if(url.pathname==='/api/sessions')return res.end(JSON.stringify([{name:SESSION,status:'WORKING',me:{id:OWN+'@c.us'}}]));
    if(url.pathname.endsWith('/chats/overview') || url.pathname.endsWith('/labels'))return res.end('[]');
    // A send is accepted, with a receipt for the chat it went to.
    if(req.method==='POST' && url.pathname==='/api/sendText'){
      let raw='';req.on('data',chunk=>raw+=chunk);
      return req.on('end',()=>{const chatId=JSON.parse(raw).chatId;res.end(JSON.stringify({id:'true_'+chatId+'_'+randomUUID().replaceAll('-',''),fromMe:true,timestamp:Math.floor(Date.now()/1000)}));});
    }
    res.writeHead(404);res.end('{}');
  });
  const waha=new WebSocketServer({server:http});
  http.listen(0,'127.0.0.1');await once(http,'listening');
  t.after(()=>{waha.close();http.close();});
  const directory=await mkdtemp(join(tmpdir(),'wa-prime-'));
  const password=randomUUID();
  const connected=once(waha,'connection');
  const child=spawn(process.execPath,['src/server.js'],{env:{...process.env,PORT:'0',NODE_ENV:'test',WAHA_ALWAYS_LISTEN:'on',ADMIN_USERNAME:'tester',ADMIN_PASSWORD:password,
    USER_WORKBOOK_PATH:join(directory,'users.xlsx'),WHATIX_DB_PATH:join(directory,'whatix.db'),JWT_ACCESS_SECRET:randomUUID(),JWT_REFRESH_SECRET:randomUUID(),
    WAHA_API_KEY:'fixture',WAHA_URL:'http://127.0.0.1:'+http.address().port,WAHA_SESSION:SESSION,OLLAMA_MODEL:'',BUSY_REPLIES_ENABLED:'false'},stdio:['ignore','pipe','inherit']});
  t.after(async()=>{if(child.exitCode===null && child.signalCode===null){const exited=once(child,'exit');child.kill();await exited;}await rm(directory,{recursive:true,force:true});});
  const [line]=await once(createInterface({input:child.stdout}),'line');
  const base='http://127.0.0.1:'+line.match(/listening on (\d+)/)[1]+'/api';
  await connected;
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
  const make=async(username,extra)=>{
    const made=await call(boss,'POST','/admin/users',{username,password,name:username.toUpperCase(),phoneNumber:923001110000+username.length*7+username.charCodeAt(0),...extra});
    assert.equal(made.status,201,'register '+username);
    await completePasswordSetup(base,username,password);
    return made.body;
  };
  const first=await make('firstmgr',{category:'admin',sessions:[SESSION]});
  const second=await make('secondmgr',{category:'admin'});      // no number yet
  const agent=await make('agent1');
  assert.equal((await call(boss,'PUT','/campaign-grants/'+agent.id,{labels:null},OWN)).status,204);
  assert.equal((await call(boss,'POST','/campaign-contacts',{phoneNumber:923007770001,username:'agent1'},OWN)).status,201);
  // The owner sees who is prime on each number, in the users list too; a manager is not told.
  const list=await call(boss,'GET','/admin/prime-managers');
  assert.deepEqual(list.body.numbers.map(n=>[n.session,n.phone,n.main,n.prime?.username]),[[SESSION,OWN,true,'firstmgr']]);
  assert.deepEqual((await call(boss,'GET','/admin/users')).body.users.filter(u=>u.prime).map(u=>[u.username,u.primeOf]),[['firstmgr',[SESSION]]]);
  const manager=await signIn('firstmgr');
  assert.equal((await call(manager,'GET','/admin/prime-managers')).status,403);
  assert.equal((await call(manager,'PUT','/admin/prime-managers/'+SESSION,{userId:second.id})).status,403);
  assert.equal((await call(manager,'GET','/admin/users')).body.users.some(u=>'prime' in u),false);
  // Customers write: a new one goes to the prime manager, a held one stays with its user,
  // a group or our own message changes nothing.
  const send=payload=>{for(const socket of waha.clients)socket.send(JSON.stringify({session:SESSION,event:'message',payload:{type:'chat',body:'hi',timestamp:Math.floor(Date.now()/1000),...payload}}));};
  send({id:'m1',from:'923007770002@c.us',fromMe:false});
  send({id:'m2',from:'923007770001@c.us',fromMe:false});
  send({id:'m3',from:'120363000000000001@g.us',fromMe:false});
  send({id:'m4',from:OWN+'@c.us',to:'923007770003@c.us',fromMe:true});
  const holders=async()=>Object.fromEntries((await call(boss,'GET','/campaign-contacts')).body.assignments.map(a=>[a.phoneNumber,a.username]));
  const until=async ok=>{for(let i=0;i<60;i++){const value=await holders();if(ok(value))return value;await new Promise(r=>setTimeout(r,200));}return holders();};
  assert.deepEqual(await until(v=>v[923007770002]),{923007770001:'agent1',923007770002:'firstmgr'});
  // The owner moves the title of this number: its customers go with it, and the number.
  assert.equal((await call(boss,'PUT','/admin/prime-managers/'+SESSION,{userId:agent.id})).status,422);
  assert.equal((await call(boss,'PUT','/admin/prime-managers/nope',{userId:second.id})).status,404);
  assert.equal((await call(boss,'PUT','/admin/prime-managers/'+SESSION,{userId:'x'})).status,400);
  const moved=await call(boss,'PUT','/admin/prime-managers/'+SESSION,{userId:second.id});
  assert.equal(moved.status,200);
  assert.deepEqual([moved.body.prime.username,moved.body.previous.username,moved.body.moved,moved.body.allotted],['secondmgr','firstmgr',1,true]);
  assert.deepEqual(await holders(),{923007770001:'agent1',923007770002:'secondmgr'});
  send({id:'m5',from:'923007770004@c.us',fromMe:false});
  assert.equal((await until(v=>v[923007770004]))[923007770004],'secondmgr');
  const secondIn=await signIn('secondmgr');
  assert.equal((await call(secondIn,'GET','/chat-reads')).status,200);   // the number is theirs now

  // Customers given to managers (10 December 2026): the owner gives one to a manager, and a
  // manager to another manager; never to the owner, a user, or a manager without the number.
  const third=await make('thirdmgr',{category:'admin'});                // no number allotted
  const pick=(Cookie,body)=>call(Cookie,'PUT','/campaign-contacts/manager',body,OWN);
  assert.deepEqual((await call(boss,'GET','/campaign-contacts/managers')).body.managers.map(m=>m.username),['firstmgr','secondmgr']);
  assert.deepEqual((await call(manager,'GET','/campaign-contacts/managers')).body.managers.map(m=>m.username),['secondmgr']);
  let given=await pick(boss,{phoneNumber:923007770001,userId:first.id});
  assert.equal(given.status,200);
  assert.deepEqual([given.body.username,given.body.removedFrom],['firstmgr',['agent1']]);
  given=await pick(manager,{phoneNumber:923007770001,userId:second.id});
  assert.deepEqual([given.status,given.body.username,given.body.removedFrom],[200,'secondmgr',['firstmgr']]);
  for(const [who,id] of [[manager,third.id],[manager,agent.id],[manager,first.id],[boss,(await call(boss,'GET','/auth/me')).body.id??1]])
    assert.equal((await pick(who,{phoneNumber:923007770001,userId:id})).status,422,'refused '+id);
  assert.equal((await pick(manager,{phoneNumber:923007770001,userId:'x'})).status,400);
  assert.equal((await pick(await signIn('agent1'),{phoneNumber:923007770001,userId:first.id})).status,403);
  assert.equal((await pick(manager,{phoneNumber:923007770001,userId:second.id})).body.username,'secondmgr');   // already theirs: kept
  // The manager given the customer is told in the bell.
  const bell=(await call(secondIn,'GET','/assignment-notices')).body.notices;
  assert.ok(bell.some(n=>n.phoneNumber==='923007770001' && n.assignedBy?.username==='firstmgr'),JSON.stringify(bell));

  // A manager who messages a customer nobody holds takes them (18 December 2026). The head
  // of the realm does not, a customer somebody holds stays theirs, and a manager without
  // the number cannot send at all.
  const text=(Cookie,phone)=>call(Cookie,'POST','/sendText',{session:SESSION,chatId:phone+'@c.us',text:'hello'});
  assert.equal((await text(manager,923007770010)).status,200);
  assert.equal((await until(v=>v[923007770010]))[923007770010],'firstmgr');
  assert.equal((await text(boss,923007770011)).status,200);
  assert.equal((await text(manager,923007770001)).status,200);         // secondmgr's customer
  assert.equal((await text(await signIn('thirdmgr'),923007770012)).status,403);
  await new Promise(r=>setTimeout(r,600));
  let now=await holders();
  assert.deepEqual([now[923007770011],now[923007770001],now[923007770012]],[undefined,'secondmgr',undefined]);
  // The head's message left the customer free, so the manager who writes next takes them;
  // a second message changes nothing, and nobody is told in the bell about their own pick-up.
  assert.equal((await text(manager,923007770011)).status,200);
  assert.equal((await until(v=>v[923007770011]))[923007770011],'firstmgr');
  assert.equal((await text(secondIn,923007770011)).status,200);
  await new Promise(r=>setTimeout(r,600));
  assert.equal((await holders())[923007770011],'firstmgr');
  assert.equal((await call(manager,'GET','/assignment-notices')).body.notices.some(n=>n.phoneNumber==='923007770011'),false);
});
