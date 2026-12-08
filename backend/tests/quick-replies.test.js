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
import { testDatabase } from './test-database.js';
import { connectDatabase, records } from '../src/sqlite.js';
import { quickReplies } from '../src/quick-replies.js';

const status=promise=>promise.then(()=>200,error=>error.status);

test('quick replies: one list per number, unique shortcuts, capped',async t=>{
  const db=await testDatabase(t);
  const quick=quickReplies(records(db,'quick:one'),{max:3,clock:()=>Date.parse('2026-12-08T10:00:00Z')});
  assert.deepEqual(await quick.list(),[]);
  const thanks=await quick.add({shortcut:'/thanks',message:'  Thank you for contacting us!  '},'boss');
  assert.deepEqual(thanks,{id:thanks.id,shortcut:'thanks',message:'Thank you for contacting us!',by:'boss',updatedAt:'2026-12-08T10:00:00.000Z'});
  await quick.add({shortcut:'Address',message:'Office 4, Main Boulevard'},'boss');
  await quick.add({shortcut:'شکریہ',message:'آپ کا شکریہ'},'boss');           // any script
  assert.deepEqual((await quick.list()).map(row=>row.shortcut),['Address','thanks','شکریہ']);
  assert.equal(await status(quick.add({shortcut:'more',message:'x'},'boss')),409);   // at the cap
  assert.equal(await status(quick.add({shortcut:'THANKS',message:'x'},'boss')),409);
  for(const shortcut of ['','two words','a/b','x'.repeat(26),'<b>',null,7])
    assert.equal(await status(quick.update(thanks.id,{shortcut,message:'x'},'boss')),400,String(shortcut));
  for(const message of ['','   ',null,'x'.repeat(2001)])assert.equal(await status(quick.update(thanks.id,{shortcut:'thanks',message},'boss')),400);
  // Renamed to its own shortcut in another case: allowed. To another's: refused.
  assert.equal((await quick.update(thanks.id,{shortcut:'Thanks',message:'Thanks!'},'amy')).by,'amy');
  assert.equal(await status(quick.update(thanks.id,{shortcut:'address',message:'x'},'amy')),409);
  for(const id of ['nope','0000000000000000','../x',undefined])assert.equal(await status(quick.update(id,{shortcut:'a',message:'b'},'amy')),404);
  await quick.remove(thanks.id);
  assert.equal(await status(quick.remove(thanks.id)),404);
  // Another number has its own list; two admins saving the same shortcut at once get one.
  const other=quickReplies(records(db,'quick:two'));
  assert.deepEqual(await other.list(),[]);
  const both=await Promise.allSettled([other.add({shortcut:'hi',message:'Hello'},'a'),other.add({shortcut:'HI',message:'Hey'},'b')]);
  assert.deepEqual(both.map(r=>r.status).sort(),['fulfilled','rejected']);
  assert.equal((await other.list()).length,1);
});

test('quick replies follow the number gate and go with the number',{timeout:60000},async t=>{
  const rows={'qr-main':{name:'qr-main',status:'WORKING',me:{id:'15550007777@c.us'}},'qr-two':{name:'qr-two',status:'WORKING',me:{id:'15550008888@c.us'}}};
  const waha=createServer(async(req,res)=>{
    const path=req.url.split('?')[0];
    if(req.url==='/api/sessions?all=true')return res.end(JSON.stringify(Object.values(rows)));
    const name=/^\/api\/sessions\/([\w-]+)$/.exec(path)?.[1];
    if(name && req.method==='DELETE'){delete rows[name];return res.end();}
    if(name && rows[name])return res.end(JSON.stringify(rows[name]));
    if(path.endsWith('/chats/overview') || path.endsWith('/labels'))return res.end('[]');
    res.writeHead(404);res.end('{}');
  });
  waha.listen(0,'127.0.0.1');await once(waha,'listening');
  t.after(()=>waha.close());
  const directory=await mkdtemp(join(tmpdir(),'wa-quick-'));
  const password=randomUUID(),dbPath=join(directory,'whatix.db');
  const child=spawn(process.execPath,['src/server.js'],{env:{...process.env,PORT:'0',NODE_ENV:'test',AWAY_REPLIES_ENABLED:'false',BUSY_REPLIES_ENABLED:'false',
    ADMIN_USERNAME:'tester',ADMIN_PASSWORD:password,USER_WORKBOOK_PATH:join(directory,'users.xlsx'),WHATIX_DB_PATH:dbPath,
    APP_USERS_JSON:JSON.stringify(['alice','bob'].map(username=>({username,password}))),JWT_ACCESS_SECRET:randomUUID(),JWT_REFRESH_SECRET:randomUUID(),
    WAHA_API_KEY:'fixture',WAHA_URL:'http://127.0.0.1:'+waha.address().port,WAHA_SESSION:'qr-main'},stdio:['ignore','pipe','inherit']});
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
  const call=async(Cookie,method,path,body,headers={})=>{
    const response=await fetch(base+path,{method,headers:{Cookie,...(body===undefined?{}:{'Content-Type':'application/json'}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:response.status,body:await response.json().catch(()=>null)};
  };
  const admin=await login('tester');
  const users=Object.fromEntries((await call(admin,'GET','/admin/users')).body.users.map(u=>[u.username,u.id]));
  // alice holds the main number; bob holds nothing.
  assert.equal((await call(admin,'PUT','/campaign-grants/'+users.alice,{labels:null},{'X-Campaign-Phone':'15550007777'})).status,204);
  const alice=await login('alice'),bob=await login('bob');
  const list=async(Cookie,inbox='')=>call(Cookie,'GET',(inbox?'/inboxes/'+inbox+'/api':'')+'/quick-replies');

  // An admin manages the main number's list.
  const made=await call(admin,'POST','/quick-replies',{shortcut:'thanks',message:'Thank you!'});
  assert.equal(made.status,201);
  assert.deepEqual([made.body.shortcut,made.body.message,made.body.by],['thanks','Thank you!','tester']);
  assert.equal((await call(admin,'POST','/quick-replies',{shortcut:'Thanks',message:'x'})).status,409);
  assert.equal((await call(admin,'POST','/quick-replies',{shortcut:'two words',message:'x'})).status,400);
  assert.equal((await call(admin,'PUT','/quick-replies/'+made.body.id,{shortcut:'thanks',message:'Thank you very much!'})).body.message,'Thank you very much!');
  assert.equal((await call(admin,'PUT','/quick-replies/abc',{shortcut:'a',message:'b'})).status,404);
  // Everyone who holds the number reads it; only admins change it.
  assert.deepEqual((await list(alice)).body.replies.map(r=>r.message),['Thank you very much!']);
  assert.equal((await list(alice,'qr-main')).status,200);
  assert.equal((await call(alice,'POST','/quick-replies',{shortcut:'mine',message:'x'})).status,403);
  assert.equal((await call(alice,'PUT','/quick-replies/'+made.body.id,{shortcut:'x',message:'x'})).status,403);
  assert.equal((await call(alice,'DELETE','/quick-replies/'+made.body.id)).status,403);
  assert.equal((await list(bob)).status,403);
  assert.equal((await list(alice,'qr-two')).status,403);
  assert.equal((await list('')).status,401);
  // Each number has its own list.
  assert.deepEqual((await list(admin,'qr-two')).body.replies,[]);
  assert.equal((await call(admin,'POST','/inboxes/qr-two/api/quick-replies',{shortcut:'hello',message:'Hello from two'})).status,201);
  assert.deepEqual((await list(admin)).body.replies.map(r=>r.shortcut),['thanks']);
  assert.equal((await call(admin,'DELETE','/quick-replies/'+made.body.id)).status,204);
  assert.deepEqual((await list(admin)).body.replies,[]);

  // A number deleted on the Add Number tab takes its quick replies with it.
  const quickRows=async()=>{const db=await connectDatabase(dbPath);try{return (await db.use(s=>s.get("SELECT COUNT(*) AS n FROM app_records WHERE namespace LIKE 'quick:%'"))).n;}finally{await db.close();}};
  assert.equal(await quickRows(),1);
  assert.equal((await fetch(base+'/admin/waha-worker/api/sessions/qr-two',{method:'DELETE',headers:{Cookie:admin}})).status,200);
  let left=1;
  for(let i=0;i<40 && left;i++){left=await quickRows();if(left)await new Promise(done=>setTimeout(done,100));}
  assert.equal(left,0);
});
