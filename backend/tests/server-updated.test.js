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
import jwt from 'jsonwebtoken';

// A deploy restarts the server and every sign-in (kept in memory) is lost (10 December
// 2026). A refresh token issued before the restart is told why (reason server_updated),
// so the apps can say a newer version was deployed; anything else is refused as before.
test('after a restart, a sign-in from before it is told the server was updated',{timeout:60000},async t=>{
  const waha=createServer((req,res)=>{
    res.setHeader('Content-Type','application/json');
    if(req.url.startsWith('/api/sessions'))return res.end(JSON.stringify(req.url==='/api/sessions/upd-test'?{name:'upd-test',status:'WORKING'}:[{name:'upd-test',status:'WORKING'}]));
    res.writeHead(404);res.end('{}');
  });
  waha.listen(0,'127.0.0.1');await once(waha,'listening');
  t.after(()=>waha.close());
  const directory=await mkdtemp(join(tmpdir(),'wa-updated-'));
  const password=randomUUID(),refreshSecret=randomUUID();
  const env={...process.env,PORT:'0',NODE_ENV:'test',AWAY_REPLIES_ENABLED:'false',BUSY_REPLIES_ENABLED:'false',ADMIN_USERNAME:'tester',ADMIN_PASSWORD:password,
    USER_WORKBOOK_PATH:join(directory,'users.xlsx'),WHATIX_DB_PATH:join(directory,'whatix.db'),APP_USERS_JSON:'[]',JWT_ACCESS_SECRET:randomUUID(),
    JWT_REFRESH_SECRET:refreshSecret,WAHA_API_KEY:'fixture',WAHA_URL:'http://127.0.0.1:'+waha.address().port,WAHA_SESSION:'upd-test'};
  const children=[];
  t.after(async()=>{
    for(const child of children)if(child.exitCode===null && child.signalCode===null){const exited=once(child,'exit');child.kill();await exited;}
    await rm(directory,{recursive:true,force:true});
  });
  const start=async()=>{
    const child=spawn(process.execPath,['src/server.js'],{env,stdio:['ignore','pipe','inherit']});
    children.push(child);
    const [line]=await once(createInterface({input:child.stdout}),'line');
    return {child,base:'http://127.0.0.1:'+line.match(/listening on (\d+)/)[1]+'/api'};
  };
  const stop=async child=>{const exited=once(child,'exit');child.kill();await exited;};
  const signIn=async base=>{
    const response=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({credentials:Buffer.from(JSON.stringify({username:'tester',password})).toString('base64')})});
    assert.equal(response.status,200);
    return response.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
  };
  const refresh=async(base,Cookie)=>{
    const response=await fetch(base+'/auth/refresh',{method:'POST',headers:Cookie?{Cookie}:{}});
    return {status:response.status,body:await response.json().catch(()=>null)};
  };
  const refreshOf=cookie=>/wa_refresh=([^;]+)/.exec(cookie)[1];

  let server=await start();
  const before=await signIn(server.base);
  await new Promise(resolve=>setTimeout(resolve,1100));   // token times are in whole seconds
  await stop(server.child);
  server=await start();
  // The sign-in from before the restart: refused, with the reason.
  assert.deepEqual(await refresh(server.base,before),{status:401,body:{error:'Session expired',reason:'server_updated'}});
  // A page opened after the deploy asks /auth/me first: told too.
  const me=async(base,Cookie)=>{const response=await fetch(base+'/auth/me',{headers:Cookie?{Cookie}:{}});return {status:response.status,body:await response.json().catch(()=>null)};};
  assert.deepEqual(await me(server.base,before),{status:401,body:{error:'Authentication required',refreshable:false,reason:'server_updated'}});
  assert.deepEqual(await me(server.base,''),{status:401,body:{error:'Authentication required',refreshable:false}});
  // Anyone else: refused exactly as before, with no reason.
  assert.deepEqual(await refresh(server.base,''),{status:401,body:{error:'Session expired'}});
  assert.deepEqual(await refresh(server.base,'wa_refresh=not-a-token'),{status:401,body:{error:'Session expired'}});
  const sub=jwt.decode(refreshOf(before));
  const forged=jwt.sign({sub:sub.sub,typ:'refresh',sid:sub.sid,jti:randomUUID(),iat:1},'some-other-secret',{algorithm:'HS256',issuer:'wa-bulk'});
  assert.deepEqual(await refresh(server.base,'wa_refresh='+forged),{status:401,body:{error:'Session expired'}});
  const expired=jwt.sign({sub:sub.sub,typ:'refresh',sid:sub.sid,jti:randomUUID(),iat:1,exp:2},refreshSecret,{algorithm:'HS256',issuer:'wa-bulk'});
  assert.deepEqual(await refresh(server.base,'wa_refresh='+expired),{status:401,body:{error:'Session expired'}});
  // A sign-in made since the restart and then ended (logged out) gets no reason.
  const after=await signIn(server.base);
  assert.equal((await fetch(server.base+'/auth/logout',{method:'POST',headers:{Cookie:after}})).status<300,true);
  assert.deepEqual(await refresh(server.base,after),{status:401,body:{error:'Session expired'}});
  // Signing in again works as usual.
  assert.equal((await refresh(server.base,await signIn(server.base))).status,200);
});
