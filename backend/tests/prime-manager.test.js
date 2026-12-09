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

// The rules on their own: who is prime, the title moving with the customers and numbers.
test('prime manager: the oldest manager until the owner chooses; the title moves customers and numbers',async t=>{
  const db=await testDatabase(t);
  await db.use(async s=>{
    const add=(id,username,admin,realm=0,banned=0)=>s.run('INSERT INTO users(ID,NAME,USER_NAME,PASSWORD,BAN_LOGIN,IS_ADMIN,REALM) VALUES(?,?,?,?,?,?,?)',[id,username,username,'x',banned,admin,realm]);
    await add(1,'boss',1);await add(2,'m1',1);await add(3,'m2',1);await add(4,'u1',0);
    await add(10,'out',1,10);await add(11,'sub',1,10);await add(12,'sub2',1,10,1);
    await s.run("INSERT INTO realm_numbers(session,realm,allotted_at) VALUES('theirs',10,'x')");
    await s.run("INSERT INTO admin_numbers(user_id,session,allotted_at) VALUES(2,'main','x'),(2,'two','x')");
  });
  const primes=primeManagers(db,{superUser:'boss'}),campaigns=campaignStore(db);
  assert.deepEqual(await primes.current(0),{id:2,username:'m1',name:'m1',chosen:false});
  assert.equal((await primes.current(10)).username,'sub');
  assert.equal(await primes.current(99),null);                       // a realm with no manager
  // A new customer goes to them; one already held does not move; the same one twice is one row.
  const given=await campaigns.claimIfFree('main','15550001111',923000000001,2);
  assert.equal(given.username,'m1');
  assert.equal(await campaigns.claimIfFree('main','15550001111',923000000001,3),null);
  assert.equal(await campaigns.claimIfFree('main','15550001111',923000000001,2),null);
  await db.use(s=>s.run("UPDATE campaign_contacts SET stage='interested' WHERE ID=?",[given.id]));
  await campaigns.claimIfFree('two','15550002222',923000000002,2);
  // Only managers of the realm, not banned, may be chosen; the owner and users may not.
  for(const [realm,id] of [[0,1],[0,4],[0,11],[10,10],[10,12],[0,99]])
    assert.equal(await primes.set(realm,id,1).then(()=>200,error=>error.status),422,realm+'/'+id);
  // The title moves: m1's customers (with their stage) and numbers go to m2.
  const moved=await primes.set(0,3,1);
  assert.equal(moved.moved,2);
  assert.deepEqual(moved.numbers.sort(),['main','two']);
  assert.deepEqual(await primes.current(0),{id:3,username:'m2',name:'m2',chosen:true});
  const held=await db.use(s=>s.all(`SELECT u.USER_NAME AS username,c.phone_number AS phone,c.stage FROM campaign_contacts c
    JOIN campaign_grants g ON g.ID=c.grant_id JOIN users u ON u.ID=g.user_id ORDER BY c.phone_number`));
  assert.deepEqual(held,[{username:'m2',phone:923000000001,stage:'interested'},{username:'m2',phone:923000000002,stage:'new'}]);
  assert.deepEqual((await db.use(s=>s.all('SELECT session FROM admin_numbers WHERE user_id=3 ORDER BY session'))).map(r=>r.session),['main','two']);
  // Banned or deleted, the chosen one is passed over for the oldest manager left.
  await db.use(s=>s.run('UPDATE users SET BAN_LOGIN=1 WHERE ID=3'));primes.touch();
  assert.equal((await primes.current(0)).username,'m1');
  await db.use(s=>s.run('DELETE FROM users WHERE ID=2'));primes.touch();
  assert.equal(await primes.current(0),null);
  await db.use(s=>s.run('UPDATE users SET BAN_LOGIN=0 WHERE ID=3'));primes.touch();
  assert.deepEqual(await primes.current(0),{id:3,username:'m2',name:'m2',chosen:true});
  // Deleting the realm's Outsider takes the row with its people.
  await primes.set(10,11,10);
  await db.use(s=>s.run('DELETE FROM users WHERE REALM=10'));
  assert.equal((await db.use(s=>s.get('SELECT COUNT(*) AS n FROM prime_managers WHERE realm=10'))).n,0);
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
  // The owner sees who is prime, in the users list too; a manager is not told.
  assert.equal((await call(boss,'GET','/admin/prime-manager')).body.prime.username,'firstmgr');
  assert.deepEqual((await call(boss,'GET','/admin/users')).body.users.filter(u=>u.prime).map(u=>u.username),['firstmgr']);
  const manager=await signIn('firstmgr');
  assert.equal((await call(manager,'GET','/admin/prime-manager')).status,403);
  assert.equal((await call(manager,'PUT','/admin/prime-manager',{userId:second.id})).status,403);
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
  // The owner moves the title: the customers and the number go with it.
  const bad=await call(boss,'PUT','/admin/prime-manager',{userId:agent.id});
  assert.equal(bad.status,422);
  const moved=await call(boss,'PUT','/admin/prime-manager',{userId:second.id});
  assert.equal(moved.status,200);
  assert.deepEqual([moved.body.prime.username,moved.body.previous.username,moved.body.moved,moved.body.numbers.map(n=>n.session)],['secondmgr','firstmgr',1,[SESSION]]);
  assert.deepEqual(await holders(),{923007770001:'agent1',923007770002:'secondmgr'});
  send({id:'m5',from:'923007770004@c.us',fromMe:false});
  assert.equal((await until(v=>v[923007770004]))[923007770004],'secondmgr');
  assert.equal((await call(await signIn('secondmgr'),'GET','/chat-reads')).status,200);   // the number is theirs now
});
