// The Super Admin opens an account as that user (impersonation). These checks
// cover the guarantees that matter: only the Super Admin may start it; the new
// bearer session is the TARGET (right identity, realm and role) and never the
// Super Admin; the target's own live session is never disturbed; the handoff
// code is single-use; the session is hidden from the active-users list; and
// every start is written to the audit log and stamped when it ends.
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

test('impersonation: Super Admin only, bearer is the target, target undisturbed, logged', {timeout:15000}, async t => {
  const password='Secret-impersonation-1';
  // A minimal WAHA: one linked number, empty session list, 200 for the rest.
  const waha=createServer((req,res)=>{
    const url=new URL(req.url,'http://localhost');
    if(url.pathname==='/api/sessions')return res.end(JSON.stringify([{name:'main-test',status:'WORKING',me:{id:'15551112222@c.us'}}]));
    if(url.pathname.startsWith('/api/sessions/'))return res.end(JSON.stringify({name:'main-test',status:'WORKING',me:{id:'15551112222@c.us'}}));
    res.setHeader('Content-Type','application/json');res.end('{}');
  });
  await new Promise(resolve=>waha.listen(0,resolve));
  const directory=await mkdtemp(join(tmpdir(),'imp-'));
  const child=spawn(process.execPath,['src/server.js'],{env:{
    ...process.env, PORT:'0', NODE_ENV:'test', ADMIN_USERNAME:'tester', ADMIN_PASSWORD:password,
    USER_WORKBOOK_PATH:join(directory,'users.xlsx'), WHATIX_DB_PATH:join(directory,'whatix.db'),
    APP_USERS_JSON:JSON.stringify([{username:'alice',password},{username:'bob',password}]),
    AWAY_REPLIES_ENABLED:'false', BUSY_REPLIES_ENABLED:'false',
    JWT_ACCESS_SECRET:randomUUID(), JWT_REFRESH_SECRET:randomUUID(), WAHA_API_KEY:'fixture',
    WAHA_URL:'http://127.0.0.1:'+waha.address().port, WAHA_SESSION:'main-test'
  },stdio:['ignore','pipe','inherit','ipc']});
  t.after(async()=>{
    if(child.exitCode===null && child.signalCode===null){const exited=once(child,'exit');child.kill();await exited;}
    waha.close();
    await rm(directory,{recursive:true,force:true});
  });
  const lines=createInterface({input:child.stdout});
  const [line]=await once(lines,'line');
  const base='http://127.0.0.1:'+line.match(/listening on (\d+)/)[1]+'/api';
  const cookie=response=>response.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
  const login=(username,pass=password)=>fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({credentials:Buffer.from(JSON.stringify({username,password:pass})).toString('base64')})});
  const me=Cookie=>fetch(base+'/auth/me',{headers:Cookie?{Cookie}:{}});
  const meBearer=token=>fetch(base+'/auth/me',{headers:{Authorization:'Bearer '+token}});
  const get=(path,Cookie)=>fetch(base+path,{headers:Cookie?{Cookie}:{}});
  const impersonate=(id,Cookie)=>fetch(base+'/admin/users/'+id+'/impersonate',{method:'POST',headers:{Cookie}});
  const claim=code=>fetch(base+'/auth/impersonation/claim',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code})});

  // Sign the Super Admin in and read the account directory to find alice's id.
  const admin=cookie(await login('tester'));
  const {users}=await (await get('/admin/users',admin)).json();
  const alice=users.find(u=>u.username==='alice');
  assert.ok(alice,'alice is listed');
  const superRow=users.find(u=>u.isSuperUser);

  // alice signs in on her own browser (a separate cookie session).
  const aliceLogin=await login('alice');
  assert.equal(aliceLogin.status,200);
  const aliceCookie=cookie(aliceLogin);
  assert.equal((await me(aliceCookie)).status,200);

  // A regular user may NOT start impersonation.
  assert.equal((await impersonate(alice.id,aliceCookie)).status,403);
  // The Super Admin may not impersonate their own account.
  assert.equal((await impersonate(superRow.id,admin)).status,400);

  // The Super Admin impersonates alice.
  const started=await impersonate(alice.id,admin);
  assert.equal(started.status,200);
  const {code}=await started.json();
  assert.ok(typeof code==='string' && code.length>=20);

  // The impersonation start set NO cookies (bearer only).
  assert.equal(started.headers.getSetCookie().length,0,'impersonation sets no cookies');

  // The tab claims the code: identity is alice, flagged as impersonation.
  const claimed=await claim(code);
  assert.equal(claimed.status,200);
  const session=await claimed.json();
  assert.equal(session.username,'alice');
  assert.equal(session.impersonating,true);
  assert.equal(session.actor,'tester');
  assert.equal(session.role,'user');     // alice's role, never super_user
  assert.equal(session.realm,0);
  const token=session.access;
  assert.ok(token,'claim returns a bearer token');

  // The bearer acts as alice on a normal route.
  const whoami=await meBearer(token);
  assert.equal(whoami.status,200);
  assert.equal((await whoami.json()).username,'alice');
  assert.equal((await get('/contact-aliases',undefined).then(r=>r.status)),401); // no creds → unauthorized
  assert.equal((await fetch(base+'/contact-aliases',{headers:{Authorization:'Bearer '+token}})).status,200);

  // The code is single-use: a second claim fails.
  assert.equal((await claim(code)).status,401);

  // Activity in the impersonation tab keeps the Super Admin's own session alive
  // too, so it does not idle out while they work in the other tab.
  const adminDeadline=async()=>(await (await me(admin)).json()).idleExpiresAt;
  const before=await adminDeadline();
  await new Promise(resolve=>setTimeout(resolve,30));
  assert.equal((await fetch(base+'/auth/activity',{method:'POST',headers:{Authorization:'Bearer '+token}})).status,200);
  assert.ok(await adminDeadline()>before,'the Super Admin idle deadline moved on');

  // alice's OWN session is untouched — she keeps working.
  assert.equal((await me(aliceCookie)).status,200);

  // The impersonation session is NOT listed among active users...
  const active=await (await get('/admin/active-users',admin)).json();
  assert.ok(active.users.some(u=>u.username==='alice'),'alice (her real session) is listed');
  assert.ok(!active.users.some(u=>u.username.startsWith('imp ')),'the impersonation session is hidden');
  assert.equal(active.users.filter(u=>u.username==='alice').length,1,'alice is listed once, not doubled');

  // ...and the impersonation session cannot itself start another impersonation.
  assert.equal((await fetch(base+'/admin/users/'+alice.id+'/impersonate',{method:'POST',headers:{Authorization:'Bearer '+token}})).status,403);

  // The audit log has the open row.
  const log1=await (await get('/admin/impersonation-log',admin)).json();
  assert.equal(log1.total,1);
  const row=log1.log[0];
  assert.equal(row.targetName,'alice');
  assert.equal(row.actorName,'tester');
  assert.ok(row.startedAt);
  assert.equal(row.endedAt,null,'still open');

  // Stopping the impersonation ends it and stamps the audit row.
  const stopped=await fetch(base+'/auth/impersonation/stop',{method:'POST',headers:{Authorization:'Bearer '+token}});
  assert.equal(stopped.status,200);
  assert.equal((await meBearer(token)).status,401,'the bearer no longer works after stop');
  const log2=await (await get('/admin/impersonation-log',admin)).json();
  assert.ok(log2.log[0].endedAt,'the audit row is stamped with an end time');

  // alice is STILL signed in after the impersonation ended.
  assert.equal((await me(aliceCookie)).status,200);
});
