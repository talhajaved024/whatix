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
import { connectDatabase } from '../src/sqlite.js';
import { completePasswordSetup } from './test-database.js';

// A reminder an admin writes about a client is shared with the regular users
// that client is assigned to: they are told at once who added, changed,
// completed, reopened or removed it, see it on their calendar, and get it in
// their bell when it comes due, as the admin who wrote it does. Each marks it
// seen for themselves. Nothing crosses realms, and a user's own reminders stay private.
test('an admin\'s reminder about a client reaches the users that client is assigned to', {timeout:90000}, async t => {
  const numbers={'realm-main':'15550001111','o-num':'15550009999'};
  const row=name=>({name,status:'WORKING',me:{id:numbers[name]+'@c.us'}});
  const waha=createServer((req,res)=>{
    const path=req.url.split('?')[0];
    res.setHeader('Content-Type','application/json');
    if(path==='/api/sessions')return res.end(JSON.stringify(Object.keys(numbers).map(row)));
    const session=/^\/api\/sessions\/([\w-]+)(\/me)?$/.exec(path);
    if(session && numbers[session[1]])return res.end(JSON.stringify(session[2]?row(session[1]).me:row(session[1])));
    if(/^\/api\/[\w-]+\/labels$/.test(path))return res.end('[]');
    res.writeHead(404);res.end('{}');
  });
  waha.listen(0,'127.0.0.1');await once(waha,'listening');
  t.after(()=>waha.close());
  const directory=await mkdtemp(join(tmpdir(),'wa-reminder-sharing-'));
  const password=randomUUID(),dbPath=join(directory,'whatix.db');
  const child=spawn(process.execPath,['src/server.js'],{env:{...process.env,PORT:'0',NODE_ENV:'test',AWAY_REPLIES_ENABLED:'false',BUSY_REPLIES_ENABLED:'false',
    ADMIN_USERNAME:'super_user',ADMIN_PASSWORD:password,USER_WORKBOOK_PATH:join(directory,'users.xlsx'),WHATIX_DB_PATH:dbPath,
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
    return {name:username,Cookie:response.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ')};
  }
  const call=async(who,method,path,body,phone)=>{
    const response=await fetch(base+path,{method,headers:{Cookie:who.Cookie,'Content-Type':'application/json',...(phone?{'X-Campaign-Phone':phone}:{})},body:body===undefined?undefined:JSON.stringify(body)});
    const text=await response.text();
    let json=null;try{json=JSON.parse(text);}catch{ /* no body */ }
    return {status:response.status,body:json};
  };
  const ok=async(...args)=>{const r=await call(...args);assert.ok(r.status<300,args[1]+' '+args[2]+': '+r.status+' '+JSON.stringify(r.body));return r.body;};
  let seed=0;
  const make=async(who,username,extra)=>{
    const made=await ok(who,'POST','/admin/users',{username,password,name:username.split('.').map(w=>w[0].toUpperCase()+w.slice(1)).join(' '),phoneNumber:923001110000+(++seed),...extra});
    await completePasswordSetup(base,username,password);
    return made;
  };
  const boss=await signIn('super_user');
  await make(boss,'talha.javed',{category:'admin',sessions:['realm-main']});
  const simpleRow=await make(boss,'simple.user'),otherRow=await make(boss,'other.user');
  await make(boss,'out.side',{category:'outsider',sessions:['o-num']});
  const outsider=await signIn('out.side');
  const ouRow=await make(outsider,'o.user');
  const main=numbers['realm-main'];
  for(const user of [simpleRow,otherRow])await ok(boss,'PUT','/campaign-grants/'+user.id,{labels:null},main);
  await ok(outsider,'PUT','/inboxes/o-num/api/campaign-grants/'+ouRow.id,{labels:null},numbers['o-num']);
  const client=923000000555,second=923000000666;
  await ok(boss,'POST','/campaign-contacts',{phoneNumber:client,username:'simple.user'},main);
  await ok(boss,'POST','/campaign-contacts',{phoneNumber:second,username:'other.user'},main);
  await ok(outsider,'POST','/inboxes/o-num/api/campaign-contacts',{phoneNumber:client,username:'o.user'},numbers['o-num']);   // the same customer, another realm
  const talha=await signIn('talha.javed'),simple=await signIn('simple.user'),other=await signIn('other.user'),ou=await signIn('o.user');

  // The bell's "assigned to you" notices, as stored for each user.
  const db=await connectDatabase(dbPath);
  const bell=async username=>{
    const saved=await db.use(s=>s.get("SELECT value FROM app_records WHERE namespace='assignment-notices' AND record_key=?",[username]));
    return JSON.parse(saved?.value||'[]').filter(n=>n.type==='reminder.shared')
      .map(n=>[n.reminder.id,n.reminder.change,n.assignedBy.username,n.assignedBy.name,n.assignedBy.role,n.phoneNumber,n.session]);
  };
  const now=new Date(),today=now.toISOString().slice(0,10),clock=now.toISOString().slice(11,16);
  const day=offset=>new Date(now.getTime()+offset*86400000).toISOString().slice(0,10);
  const due=async who=>(await ok(who,'GET','/crm/reminders/due?at='+today+'T'+clock)).reminders.map(r=>r.id);
  const month=async who=>(await ok(who,'GET','/crm/reminders?from='+day(-3)+'&to='+day(10))).reminders;

  // Added: the user the client is assigned to is told who added it, at once. Nobody else is.
  const note=await ok(talha,'POST','/crm/reminders',{phoneNumber:client,action:'call',note:'Confirm the order',dueDate:today});
  assert.deepEqual(await bell('simple.user'),[[note.id,'added','talha.javed','Talha Javed','admin',String(client),'realm-main']]);
  for(const username of ['other.user','o.user','talha.javed','super_user'])assert.deepEqual(await bell(username),[],username+' is not told');
  // It is on the user's calendar (read-only, with who wrote it), not on anyone else's.
  const onCalendar=(await month(simple)).find(r=>r.id===note.id);
  assert.deepEqual([onCalendar.mine,onCalendar.shared,onCalendar.username,onCalendar.name],[false,true,'talha.javed','Talha Javed']);
  assert.ok(!(await month(other)).some(r=>r.id===note.id));
  assert.ok(!(await month(ou)).some(r=>r.id===note.id));
  assert.equal((await call(simple,'PATCH','/crm/reminders/'+note.id,{note:'x'})).status,404,'only its writer changes it');
  assert.equal((await call(simple,'DELETE','/crm/reminders/'+note.id)).status,404);
  // Due: the writer and the client's user both get it in the bell, and each marks it seen for themselves.
  assert.ok((await due(talha)).includes(note.id));
  assert.ok((await due(simple)).includes(note.id));
  assert.ok(!(await due(other)).includes(note.id));
  await ok(simple,'POST','/crm/reminders/'+note.id+'/seen');
  assert.ok(!(await due(simple)).includes(note.id),'seen by the user');
  assert.ok((await due(talha)).includes(note.id),'still announced to its writer');
  assert.equal((await call(other,'POST','/crm/reminders/'+note.id+'/seen')).status,404);
  // Updated: the notice says so (one notice per reminder), and moving it announces it again.
  await ok(talha,'PATCH','/crm/reminders/'+note.id,{note:'Confirm the order and the advance'});
  assert.deepEqual((await bell('simple.user')).map(n=>n.slice(0,3)),[[note.id,'updated','talha.javed']]);
  assert.ok(!(await due(simple)).includes(note.id),'a note change does not re-announce');
  await ok(talha,'PATCH','/crm/reminders/'+note.id,{dueTime:'00:00'});
  assert.ok((await due(simple)).includes(note.id),'a new time is announced again');
  // Completed and reopened.
  await ok(talha,'PATCH','/crm/reminders/'+note.id,{done:true});
  assert.deepEqual((await bell('simple.user')).map(n=>n[1]),['done']);
  assert.ok(!(await due(simple)).includes(note.id) && !(await due(talha)).includes(note.id));
  await ok(talha,'PATCH','/crm/reminders/'+note.id,{done:false});
  assert.deepEqual((await bell('simple.user')).map(n=>n[1]),['reopened']);
  // The Super Admin's reminder names the Super Admin.
  const bossNote=await ok(boss,'POST','/crm/reminders',{phoneNumber:client,note:'Check payment',dueDate:day(2)});
  assert.deepEqual((await bell('simple.user'))[0],[bossNote.id,'added','super_user','super_user','super_user',String(client),'realm-main']);
  // A regular user's own reminder stays private: nobody is told.
  await ok(simple,'POST','/crm/reminders',{phoneNumber:client,note:'My own note',dueDate:today});
  assert.equal((await bell('simple.user')).length,2);
  assert.ok(!(await month(other)).some(r=>r.note==='My own note'));
  // Moved to another client: the first client's user loses it, the new one is told.
  await ok(talha,'PATCH','/crm/reminders/'+note.id,{phoneNumber:second});
  assert.deepEqual((await bell('simple.user')).map(n=>n[0]),[bossNote.id]);
  assert.deepEqual((await bell('other.user')).map(n=>n.slice(0,3)),[[note.id,'updated','talha.javed']]);
  assert.ok(!(await month(simple)).some(r=>r.id===note.id));
  // Removed: its notice goes too.
  await ok(talha,'DELETE','/crm/reminders/'+note.id);
  assert.deepEqual(await bell('other.user'),[]);
  // Another realm: the Outsider's reminder about the same customer reaches their own user only.
  const theirs=await ok(outsider,'POST','/crm/reminders',{phoneNumber:client,note:'Their note',dueDate:today});
  assert.deepEqual((await bell('o.user')).map(n=>n.slice(0,3)),[[theirs.id,'added','out.side']]);
  assert.ok(!(await bell('simple.user')).some(n=>n[0]===theirs.id));
  assert.ok(!(await month(simple)).some(r=>r.id===theirs.id));
  assert.ok((await due(ou)).includes(theirs.id));
  await db.close();   // before the temporary folder is removed (Windows keeps open files locked)
});
