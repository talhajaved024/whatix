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

// The number lookup on the Dashboard, Board and Calendar (?session=): it narrows
// clients, figures and reminders to one WhatsApp number, only among the numbers
// the person may open, and never reaches another realm's number.
test('the CRM narrows to one WhatsApp number, within the realm', {timeout:60000}, async t => {
  const numbers={'realm-main':'15550001111',home2:'15550003333',second:'15550002222'};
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
  const directory=await mkdtemp(join(tmpdir(),'wa-crm-numbers-'));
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
  const ali=await make(boss,'ali');
  await make(boss,'hadmin',{category:'admin',sessions:['realm-main']});      // allotted the main number only
  await make(boss,'out1',{category:'outsider',sessions:['second']});
  const outsider=await signIn('out1');
  const oscar=await make(outsider,'oscar');
  const grant=async(who,prefix,user,phone)=>assert.equal((await call(who,'PUT',prefix+'/campaign-grants/'+user.id,{labels:null},phone)).status,204);
  await grant(boss,'',ali,numbers['realm-main']);
  await grant(boss,'/inboxes/home2/api',ali,numbers.home2);
  await grant(outsider,'/inboxes/second/api',oscar,numbers.second);
  const assign=async(who,prefix,phoneNumber,username,phone)=>{
    const made=await call(who,'POST',prefix+'/campaign-contacts',{phoneNumber,username},phone);
    assert.equal(made.status,201);
    return made.body;
  };
  const onMain=await assign(boss,'',923000000001,'ali',numbers['realm-main']);
  const onHome2=await assign(boss,'/inboxes/home2/api',923000000002,'ali',numbers.home2);
  const theirs=await assign(outsider,'/inboxes/second/api',923000000009,'oscar',numbers.second);
  const aliS=await signIn('ali'),adminS=await signIn('hadmin'),oscarS=await signIn('oscar');
  const ids=async(who,query='')=>{
    const answer=await call(who,'GET','/crm/clients'+query);
    assert.equal(answer.status,200,'clients '+query);
    return answer.body.clients.map(c=>c.id).sort();
  };

  // Clients: every number, or one.
  assert.deepEqual(await ids(boss),[onMain.id,onHome2.id].sort());
  assert.deepEqual(await ids(boss,'?session=realm-main'),[onMain.id]);
  assert.deepEqual(await ids(boss,'?session=home2'),[onHome2.id]);
  assert.deepEqual(await ids(aliS,'?session=home2'),[onHome2.id]);
  assert.deepEqual(await ids(adminS,'?session=realm-main'),[onMain.id]);
  assert.deepEqual(await ids(outsider,'?session=second'),[theirs.id]);
  assert.deepEqual(await ids(oscarS,'?session=second'),[theirs.id]);
  // A number outside the realm, or not allotted to this admin, is refused, never shown.
  for(const [who,session] of [[boss,'second'],[aliS,'second'],[adminS,'home2'],[adminS,'second'],[outsider,'realm-main'],[outsider,'home2'],[oscarS,'realm-main']]){
    for(const path of ['/crm/clients','/crm/summary','/crm/reminders?from=2026-12-01&to=2026-12-31'])
      assert.equal((await call(who,'GET',path+(path.includes('?')?'&':'?')+'session='+session)).status,400,path+' '+session);
  }
  assert.equal((await call(boss,'GET','/crm/clients?session=../x')).status,400);
  assert.deepEqual(await ids(boss,'?session=nope'),[]);   // no such number (unknown names belong to home): nothing
  // One customer (the chat's Campaign and Project pickers): only narrows what the caller sees.
  assert.deepEqual(await ids(boss,'?session=realm-main&phone=923000000001'),[onMain.id]);
  assert.deepEqual(await ids(aliS,'?phone=923000000002'),[onHome2.id]);
  assert.deepEqual(await ids(boss,'?session=home2&phone=923000000001'),[]);
  assert.deepEqual(await ids(boss,'?phone=923000000009'),[]);            // another realm's customer: never shown
  assert.deepEqual(await ids(oscarS,'?phone=923000000001'),[]);
  for(const phone of ['abc','0923000000001','12','9'.repeat(16)])assert.equal((await call(boss,'GET','/crm/clients?phone='+phone)).status,400,phone);

  // The dashboard's figures follow the number.
  const figures=async(who,query)=>(await call(who,'GET','/crm/summary'+query)).body;
  assert.equal((await figures(boss,'')).totals.total,2);
  const home2=await figures(boss,'?session=home2');
  assert.equal(home2.totals.total,1);
  assert.deepEqual(home2.byNumber.map(n=>[n.session,n.phone]),[['home2',numbers.home2]]);
  assert.equal((await figures(aliS,'?session=realm-main')).totals.total,1);
  assert.equal((await figures(outsider,'?session=second')).totals.total,1);

  // Reminders: tied to a number, about a client on it, or about no number at all.
  const remind=async(who,body)=>{
    const made=await call(who,'POST','/crm/reminders',{action:'call',dueDate:'2026-12-10',...body});
    assert.equal(made.status,201);
    return made.body.id;
  };
  const aliMain=await remind(aliS,{phoneNumber:923000000001});            // ali's own client on the main number
  const aliHome2=await remind(aliS,{phoneNumber:923000000002});           // ali's own client on home2
  const aliNote=await remind(aliS,{note:'Team meeting'});                  // about no client
  const bossMain=await remind(boss,{phoneNumber:923000000001});            // an admin's, tied to no number
  const bossStranger=await remind(boss,{phoneNumber:923009999999});        // a phone nobody holds
  const oscarOwn=await remind(oscarS,{phoneNumber:923000000009});
  const seen=async(who,query='')=>{
    const answer=await call(who,'GET','/crm/reminders?from=2026-12-01&to=2026-12-31'+query);
    assert.equal(answer.status,200);
    return answer.body.reminders.map(r=>r.id).sort((a,b)=>a-b);
  };
  const sorted=list=>[...list].sort((a,b)=>a-b);
  assert.deepEqual(await seen(boss),sorted([aliMain,aliHome2,aliNote,bossMain,bossStranger]));
  assert.deepEqual(await seen(boss,'&session=realm-main'),sorted([aliMain,aliNote,bossMain,bossStranger]));
  assert.deepEqual(await seen(boss,'&session=home2'),sorted([aliHome2,aliNote,bossStranger]));
  // ali: her own, and the admin's reminder about her client, shared with her.
  assert.deepEqual(await seen(aliS),sorted([aliMain,aliHome2,aliNote,bossMain]));
  assert.deepEqual(await seen(aliS,'&session=realm-main'),sorted([aliMain,aliNote,bossMain]));
  assert.deepEqual(await seen(aliS,'&session=home2'),sorted([aliHome2,aliNote]));
  // The Outsider's realm sees only its own, whatever number is asked.
  assert.deepEqual(await seen(outsider,'&session=second'),[oscarOwn]);
  assert.deepEqual(await seen(oscarS,'&session=second'),[oscarOwn]);
  // The user and project filters still combine with the number.
  assert.deepEqual(await seen(boss,'&session=home2&user='+ali.id),sorted([aliHome2,aliNote]));
});
