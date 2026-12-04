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

// Chats, messages and media between realms (realm-isolation.test.js covers the
// people and the CRM records). Three realms: the Super Admin's own organisation
// (home) and Outsiders A and B, each with its own WhatsApp numbers and the same
// customer phone, so a leak would show.
//
// 1. Every person of every realm tries every chat-level action on every number of
//    the other realms: read the chat list and messages, open media, send, mark
//    seen, react, delete, broadcast, labels, assignments, contacts, live events,
//    calls. Each must meet the number gate ("not available to you").
// 2. Control: the same requests on their own numbers pass that gate, so a route
//    that does not exist cannot pass for a refusal.
// 3. Smuggling: from their own number, nobody can name another realm's number in
//    a send body, a ?session=, a file path or an encoded path. The mock WhatsApp
//    server records every request; none may reach another realm's number.
test('realms never reach each other\'s chats, messages, media or live events', {timeout:180000}, async t => {
  const numbers={'realm-main':'15550001111','home-two':'15550001112','a-one':'15550002221','a-two':'15550002222','b-one':'15550003331'};
  const realmOf={'realm-main':'home','home-two':'home','a-one':'a','a-two':'a','b-one':'b'};
  const row=name=>({name,status:'WORKING',me:{id:numbers[name]+'@c.us',pushName:name}});
  const seen=[]; // every path the WhatsApp server was asked for
  const waha=createServer((req,res)=>{
    const path=req.url.split('?')[0];
    seen.push(req.method+' '+req.url);
    res.setHeader('Content-Type','application/json');
    if(path==='/api/sessions')return res.end(JSON.stringify(Object.keys(numbers).map(row)));
    const session=/^\/api\/sessions\/([\w-]+)(\/me)?$/.exec(path);
    if(session && numbers[session[1]])return res.end(JSON.stringify(session[2]?row(session[1]).me:row(session[1])));
    if(/^\/api\/[\w-]+\/chats\/overview$/.test(path))return res.end(JSON.stringify([{id:customer+'@c.us',name:'Customer'}]));
    if(/\/messages/.test(path) && req.method==='GET')return res.end('[]');
    if(/^\/api\/files\//.test(path)){res.setHeader('Content-Type','image/jpeg');return res.end('jpeg');}
    if(/^\/api\/send/.test(path))return res.end(JSON.stringify({id:'true_'+customer+'@c.us_'+randomUUID().slice(0,8)}));
    if(/\/labels/.test(path))return res.end('[]');
    if(/^\/api\/contacts/.test(path))return res.end('{}');
    res.end('{}');
  });
  const customer=923000000555;
  waha.listen(0,'127.0.0.1');await once(waha,'listening');
  t.after(()=>waha.close());
  const directory=await mkdtemp(join(tmpdir(),'wa-chat-isolation-'));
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
    return {name:username,Cookie:response.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ')};
  }
  const call=async(who,method,path,body,phone)=>{
    const headers={'Content-Type':'application/json',...(phone?{'X-Campaign-Phone':phone}:{}),Cookie:who.Cookie};
    // Live events never end: read the status and headers, then let go.
    const controller=new AbortController();
    const response=await fetch(base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),signal:controller.signal});
    if((response.headers.get('content-type')||'').includes('text/event-stream')){controller.abort();return {status:response.status,stream:true,body:null};}
    const text=await response.text();
    let json=null;try{json=JSON.parse(text);}catch{ /* no body */ }
    return {status:response.status,body:json};
  };
  const ok=async(...args)=>{const r=await call(...args);assert.ok(r.status<300,args[1]+' '+args[2]+' as '+args[0].name+': '+r.status+' '+JSON.stringify(r.body));return r.body;};

  // ---- Three realms.
  const boss=await signIn('tester');
  let phoneSeed=0;
  const make=async(who,username,extra={})=>{
    const made=await ok(who,'POST','/admin/users',{username,password,name:username.toUpperCase(),phoneNumber:923001120000+(++phoneSeed),...extra});
    await completePasswordSetup(base,username,password);
    return made;
  };
  const hadminRow=await make(boss,'hadmin',{category:'admin',sessions:['realm-main','home-two']});
  const huserRow=await make(boss,'huser');
  await make(boss,'outa',{category:'outsider',sessions:['a-one','a-two']});
  await make(boss,'outb',{category:'outsider',sessions:['b-one']});
  const outA=await signIn('outa'),outB=await signIn('outb'),hadmin=await signIn('hadmin');
  await make(outA,'asub',{category:'admin',sessions:['a-one']});
  const auserRow=await make(outA,'auser'),buserRow=await make(outB,'buser');
  const asub=await signIn('asub');
  // Each realm's user holds one of its numbers and the same customer phone on it.
  const inbox=s=>s==='realm-main'?'':'/inboxes/'+s+'/api';
  await ok(boss,'PUT','/campaign-grants/'+huserRow.id,{labels:null},numbers['realm-main']);
  await ok(outA,'PUT',inbox('a-one')+'/campaign-grants/'+auserRow.id,{labels:null},numbers['a-one']);
  await ok(outB,'PUT',inbox('b-one')+'/campaign-grants/'+buserRow.id,{labels:null},numbers['b-one']);
  await ok(boss,'POST','/campaign-contacts',{phoneNumber:customer,username:'huser'},numbers['realm-main']);
  await ok(outA,'POST',inbox('a-one')+'/campaign-contacts',{phoneNumber:customer,username:'auser'},numbers['a-one']);
  await ok(outB,'POST',inbox('b-one')+'/campaign-contacts',{phoneNumber:customer,username:'buser'},numbers['b-one']);
  const huser=await signIn('huser'),auser=await signIn('auser'),buser=await signIn('buser');
  void hadminRow;

  // Who works in which realm, and which numbers each person holds there.
  const people=[
    {who:boss,realm:'home',holds:['realm-main','home-two'],admin:true},
    {who:hadmin,realm:'home',holds:['realm-main','home-two'],admin:true},
    {who:huser,realm:'home',holds:['realm-main'],admin:false},
    {who:outA,realm:'a',holds:['a-one','a-two'],admin:true},
    {who:asub,realm:'a',holds:['a-one'],admin:true},
    {who:auser,realm:'a',holds:['a-one'],admin:false},
    {who:outB,realm:'b',holds:['b-one'],admin:true},
    {who:buser,realm:'b',holds:['b-one'],admin:false},
  ];

  // ---- Every chat-level action on one number.
  const chat=customer+'@c.us',enc=encodeURIComponent(chat);
  const actions=s=>{
    const p=inbox(s),phone=numbers[s];
    return [
      ['chat overview','GET',p+'/'+s+'/chats/overview'],
      ['read messages','GET',p+'/'+s+'/chats/'+enc+'/messages?limit=20'],
      ['read one message','GET',p+'/'+s+'/chats/'+enc+'/messages/true_'+enc+'_ABC'],
      ['open media','GET',p+'/files/'+s+'/photo.jpeg'],
      ['send text','POST',p+'/sendText',{session:s,chatId:chat,text:'hello from another realm'}],
      ['send image','POST',p+'/sendImage',{session:s,chatId:chat,file:{url:'https://example.com/a.jpg'}}],
      ['mark seen','POST',p+'/sendSeen',{session:s,chatId:chat}],
      ['react','PUT',p+'/reaction',{messageId:'true_'+chat+'_ABC',reaction:'👍'}],
      ['delete message','DELETE',p+'/messages/true_'+enc+'_ABC'],
      ['deletion state','POST',p+'/messages/deletion-state',{ids:['true_'+chat+'_ABC']}],
      ['chat list','GET',p+'/chat-list'],
      ['chat list page','GET',p+'/chat-list?limit=20&offset=0&phones=1'],
      ['labels','GET',p+'/'+s+'/labels'],
      ['business labels','GET',p+'/business-labels'],
      ['label a contact','POST',p+'/business-labels/1/contacts',{phoneNumber:String(customer)}],
      ['broadcasts','GET',p+'/broadcasts'],
      ['start broadcast','POST',p+'/broadcasts',{recipients:[String(customer)],text:'hi'}],
      ['assigned customers','GET',p+'/campaign-contacts',undefined,phone],
      ['assign a customer','POST',p+'/campaign-contacts',{phoneNumber:customer,username:'huser'},phone],
      ['number grants','GET',p+'/campaign-grants',undefined,phone],
      ['contact name','GET',p+'/contacts/name?contactId='+enc],
      ['profile picture','GET',p+'/contacts/profile-picture?contactId='+enc],
      ['mark attended','POST',p+'/chats/attended',{chatId:chat}],
      ['remove from list','DELETE',p+'/chats/'+enc+'/from-my-list'],
      ['decline call','POST',p+'/calls/decline',{callId:'x',from:chat}],
      ['availability','GET',p+'/inbox-availability'],
      ['number identity','GET',p+'/session-identity'],
      ['live events','GET',p+'/incoming-text'],
    ];
  };
  const GATE=/not available to you/;
  const gated=r=>r.status===403 && GATE.test(r.body?.error??'');

  // 1. Refused everywhere outside one's own realm.
  let refusals=0;
  for(const person of people){
    for(const s of Object.keys(numbers).filter(s=>realmOf[s]!==person.realm)){
      const before=seen.length;
      for(const [label,method,path,body,phone] of actions(s)){
        const r=await call(person.who,method,path,body,phone);
        assert.ok(gated(r),person.who.name+' ('+person.realm+') must be refused "'+label+'" on '+s+' ('+realmOf[s]+'): got '+r.status+' '+JSON.stringify(r.body));
        refusals++;
      }
      // Nothing of it reached that number on the WhatsApp server.
      assert.deepEqual(seen.slice(before).filter(line=>line.includes(s)),[],person.who.name+': no request reached '+s);
    }
  }

  // 2. Control: on their own numbers the same requests pass the number gate.
  let passed=0;
  for(const person of people){
    for(const s of person.holds){
      for(const [label,method,path,body,phone] of actions(s)){
        const r=await call(person.who,method,path,body,phone);
        assert.ok(!gated(r),person.who.name+' must pass the number gate for "'+label+'" on their own '+s+': got '+r.status+' '+JSON.stringify(r.body));
        passed++;
      }
    }
  }
  // And the essentials actually work for them: the chat, its messages and live events.
  for(const person of people){
    const s=person.holds[0];
    assert.ok(Array.isArray(await ok(person.who,'GET',inbox(s)+'/'+s+'/chats/'+enc+'/messages?limit=20')),person.who.name+' reads their own customer\'s messages on '+s);
    assert.equal((await call(person.who,'GET',inbox(s)+'/incoming-text')).stream,true,person.who.name+' receives live events on '+s);
  }
  // The chat tab's paged list (admins): one page and where to continue; bad paging is refused.
  for(const person of people.filter(person=>person.admin)){
    const p=inbox(person.holds[0]);
    const page=await ok(person.who,'GET',p+'/chat-list?limit=20&offset=0');
    assert.deepEqual(page.chats.map(chat=>chat.id),[chat],person.who.name+' gets their own number\'s first page');
    assert.equal(page.next,null,person.who.name+': the end of a one-chat list');
    for(const bad of ['limit=0','limit=51','limit=x','limit=20&offset=-1','limit=20&offset=1.5','limit=20&offset=10001'])
      assert.equal((await call(person.who,'GET',p+'/chat-list?'+bad)).status,400,person.who.name+': '+bad+' is refused');
  }
  // A regular user holds one number of their realm, not every number of it.
  // (refused by the per-user check inside the realm, not the number gate between realms)
  for(const [who,s] of [[huser,'home-two'],[auser,'a-two']]){
    const r=await call(who,'GET',inbox(s)+'/'+s+'/chats/'+enc+'/messages?limit=20');
    assert.equal(r.status,403,who.name+' does not hold '+s+': got '+r.status+' '+JSON.stringify(r.body));
  }

  // 3. Smuggling another realm's number through one's own.
  for(const person of people){
    const own=person.holds[0],p=inbox(own);
    for(const other of Object.keys(numbers).filter(s=>realmOf[s]!==person.realm)){
      const before=seen.length;
      const attempts=[
        ['send with another number in the body','POST',p+'/sendText',{session:other,chatId:chat,text:'x'}],
        ['?session= of another number','GET',p+'/'+own+'/chats/overview?session='+other],
        ['media path of another number','GET',p+'/files/'+other+'/photo.jpeg'],
        ['another number in the path','GET',p+'/'+other+'/chats/overview'],
        ['encoded climb to another number','GET',p+'/'+own+'/chats/'+enc+'/messages/..%2F..%2F..%2F'+other+'%2Fchats%2Foverview'],
        ['dotted climb to another number','GET',p+'/'+own+'/chats/'+enc+'/messages/../../../'+other+'/chats/overview'],
        ['another number on the main inbox','GET','/'+other+'/chats/'+enc+'/messages'],
      ];
      for(const [label,method,path,body] of attempts){
        const r=await call(person.who,method,path,body);
        // A regular user's chat overview is answered by the server from their own
        // assigned customers, without asking WhatsApp, so ?session= is just ignored.
        if(!person.admin && label==='?session= of another number'){
          assert.deepEqual(r.body,[{id:chat}],person.who.name+': only their own customer, whatever ?session= says');
          continue;
        }
        assert.ok(r.status>=400,person.who.name+': "'+label+'" ('+other+') must fail: got '+r.status);
      }
      assert.deepEqual(seen.slice(before).filter(line=>line.includes(other)),[],person.who.name+': nothing reached '+other+' through '+own);
    }
  }
  t.diagnostic(refusals+' cross-realm attempts refused, '+passed+' own-realm requests passed the number gate');
});
