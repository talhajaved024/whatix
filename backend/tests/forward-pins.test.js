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
import { records } from '../src/sqlite.js';
import { pinnedChats } from '../src/pinned-chats.js';

const status=promise=>promise.then(()=>200,error=>error.status);

test('pinned chats are kept per person, newest first, and capped',async t=>{
  const db=await testDatabase(t);
  const pins=pinnedChats(records(db,'pins:one'),{max:3});
  assert.deepEqual(await pins.list(7),[]);
  assert.deepEqual(await pins.set(7,'923001111111',true),['923001111111']);
  assert.deepEqual(await pins.set(7,'12345@lid',true),['12345@lid','923001111111']);
  assert.deepEqual(await pins.set(7,'12345@lid',true),['12345@lid','923001111111']);          // again: nothing changes
  assert.deepEqual(await pins.set(7,'120363000000000001@g.us',true),['120363000000000001@g.us','12345@lid','923001111111']);
  assert.equal(await status(pins.set(7,'923001111112',true)),409);                             // at the cap
  assert.deepEqual(await pins.set(7,'12345@lid',false),['120363000000000001@g.us','923001111111']);
  assert.deepEqual(await pins.set(7,'923001111112',true),['923001111112','120363000000000001@g.us','923001111111']);
  // Another person, and another number, have their own.
  assert.deepEqual(await pins.list(8),[]);
  assert.deepEqual(await pinnedChats(records(db,'pins:two')).list(7),[]);
  // Kept across a restart.
  assert.deepEqual(await pinnedChats(records(db,'pins:one')).list(7),['923001111112','120363000000000001@g.us','923001111111']);
  for(const id of ['','0123456','abc','92300@c.us','../x','__proto__','1,2',923001111111,null])assert.equal(await status(pins.set(7,id,true)),400,String(id));
  assert.equal(await status(pins.set(7,'923001111111','yes')),400);
  // Several changes at once never overwrite each other.
  const many=pinnedChats(records(db,'pins:many'));
  await Promise.all(['923001111111','923001111112','923001111113','923001111114'].map(id=>many.set(9,id,true)));
  assert.equal((await many.list(9)).length,4);
  // The last pin removed leaves no row behind.
  const solo=pinnedChats(records(db,'pins:solo'));
  await solo.set(1,'923001111111',true);await solo.set(1,'923001111111',false);
  assert.deepEqual(await records(db,'pins:solo').keys(),[]);
});

// Real server, mock WAHA: forwarding and pinning for an admin and for regular users.
test('forwarding and pinning follow the number gate',{timeout:60000},async t=>{
  const forwarded=[];
  let failNext=0,wahaAnswer=null,copyInChat=null,noFilters=false;
  const chatCopies=new Map();   // chat id -> its messages, as WAHA lists them
  const row={name:'fwd-test',status:'WORKING',me:{id:'15550003333@c.us'}};
  const waha=createServer(async(req,res)=>{
    const path=req.url.split('?')[0];
    if(req.url==='/api/sessions?all=true')return res.end(JSON.stringify([row]));
    if(path==='/api/sessions/fwd-test')return res.end(JSON.stringify(row));
    if(req.method==='POST' && path==='/api/forwardMessage'){
      let data='';for await(const chunk of req)data+=chunk;
      if(failNext){res.writeHead(failNext);failNext=0;return res.end('{}');}
      forwarded.push(JSON.parse(data));
      res.setHeader('Content-Type','application/json');
      // WAHA's WEBJS engine answers a forward with {sent:...}, not the new message.
      if(wahaAnswer){
        const answer=wahaAnswer;wahaAnswer=null;
        // The copy shows up in the destination chat, as on WhatsApp.
        if(copyInChat){const {chatId}=JSON.parse(data);chatCopies.set(chatId,[...(chatCopies.get(chatId)??[]),copyInChat(chatId)]);copyInChat=null;}
        return res.end(JSON.stringify(answer));
      }
      return res.end(JSON.stringify({id:'true_'+JSON.parse(data).chatId+'_FWD'+forwarded.length,fromMe:true,timestamp:1765000000+forwarded.length,body:'copy'}));
    }
    const listed=/^\/api\/fwd-test\/chats\/([^/]+)\/messages$/.exec(path);
    if(req.method==='GET' && listed){
      const query=new URL(req.url,'http://x').searchParams;
      const filtered=query.get('filter.fromMe')==='true';
      // A gateway that does not take the filters (noFilters) refuses them; the server then reads without.
      if(filtered && noFilters){res.writeHead(500);return res.end('{}');}
      const since=filtered?Number(query.get('filter.timestamp.gte')):0;
      return res.end(JSON.stringify((chatCopies.get(decodeURIComponent(listed[1]))??[]).filter(m=>(m.timestamp??m._data?.t)>=since).sort((a,b)=>(b.timestamp??b._data?.t)-(a.timestamp??a._data?.t))));
    }
    // One group and one customer: the Forward dialog's groups come from this list.
    if(path.endsWith('/chats/overview'))return res.end(Number(new URL(req.url,'http://x').searchParams.get('offset')||0)>0?'[]':JSON.stringify([
      {id:'120363000000000001@g.us',name:'Team',lastMessage:{id:'g1',body:'hi',type:'chat',timestamp:1765000000}},
      {id:'923009990001@c.us',name:'Someone',lastMessage:{id:'c1',body:'yo',type:'chat',timestamp:1765000001}}]));
    res.writeHead(404);res.end('{}');
  });
  waha.listen(0,'127.0.0.1');await once(waha,'listening');
  t.after(()=>waha.close());
  const directory=await mkdtemp(join(tmpdir(),'wa-forward-'));
  const password=randomUUID();
  const child=spawn(process.execPath,['src/server.js'],{env:{...process.env,PORT:'0',NODE_ENV:'test',AWAY_REPLIES_ENABLED:'false',BUSY_REPLIES_ENABLED:'false',
    ADMIN_USERNAME:'tester',ADMIN_PASSWORD:password,USER_WORKBOOK_PATH:join(directory,'users.xlsx'),WHATIX_DB_PATH:join(directory,'whatix.db'),
    APP_USERS_JSON:JSON.stringify(['alice','bob'].map(username=>({username,password}))),JWT_ACCESS_SECRET:randomUUID(),JWT_REFRESH_SECRET:randomUUID(),
    WAHA_API_KEY:'fixture',WAHA_URL:'http://127.0.0.1:'+waha.address().port,WAHA_SESSION:'fwd-test'},stdio:['ignore','pipe','inherit']});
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
  const phone={'X-Campaign-Phone':'15550003333'};
  for(const name of ['alice','bob'])assert.equal((await call(admin,'PUT','/campaign-grants/'+users[name],{labels:null},phone)).status,204);
  const A1='923001111111',A2='923001111112',B1='923002222221';
  for(const [phoneNumber,username] of [[A1,'alice'],[A2,'alice'],[B1,'bob']])
    assert.equal((await call(admin,'POST','/campaign-contacts',{phoneNumber:Number(phoneNumber),username},phone)).status,201);
  const alice=await login('alice'),bob=await login('bob');
  const forward=(Cookie,chatId,messageId,session='fwd-test')=>call(Cookie,'POST','/forwardMessage',{session,chatId,messageId});
  const from=(chat,mine=false)=>(mine?'true_':'false_')+chat+'@c.us_3EB0AAAA';

  // An admin forwards between any two chats of the number, also to a group and from a linked-ID chat.
  let sent=await forward(admin,B1+'@c.us',from(A1));
  assert.equal(sent.status,200);
  assert.deepEqual(sent.body,{id:'true_'+B1+'@c.us_FWD1',chatId:B1+'@c.us'});
  assert.deepEqual(forwarded.at(-1),{session:'fwd-test',chatId:B1+'@c.us',messageId:from(A1)});          // rebuilt: nothing else reaches WhatsApp
  assert.equal((await forward(admin,'120363000000000001@g.us','false_77777@lid_3EB0BBBB')).status,200);
  assert.equal((await forward(admin,A1+'@s.whatsapp.net',from(B1,true))).status,200);
  assert.equal(forwarded.at(-1).chatId,A1+'@c.us');
  assert.equal(forwarded.length,3);
  // The copy belongs to whoever forwarded it.
  const state=async(Cookie,id)=>(await call(Cookie,'POST','/messages/deletion-state',{ids:[id]})).body.messages[0].mine;
  assert.equal(await state(admin,'true_'+B1+'@c.us_FWD1'),true);
  assert.equal(await state(bob,'true_'+B1+'@c.us_FWD1'),false);
  // Refused before anything reaches WhatsApp.
  for(const [chat,id,session] of [[B1+'@c.us',from(A1),'other'],['',from(A1)],['status@broadcast',from(A1)],[B1,from(A1)],[B1+'@c.us',''],[B1+'@c.us','3EB0AAAA'],
    [B1+'@c.us','false_'+A1+'@c.us_../x'],[B1+'@c.us','false_../other_3EB0'],[B1+'@c.us',{id:1}],[['x'],from(A1)]])
    assert.equal((await forward(admin,chat,id,session)).status,400,JSON.stringify([chat,id,session]));
  assert.equal((await call('', 'POST','/forwardMessage',{session:'fwd-test',chatId:B1+'@c.us',messageId:from(A1)})).status,401);
  assert.equal(forwarded.length,3);
  // WhatsApp no longer has the message, or fails: said plainly, nothing recorded.
  failNext=404;
  const gone=await forward(admin,B1+'@c.us',from(A1));
  assert.equal(gone.status,502);assert.match(gone.body.error,/could not find this message/);
  failNext=500;
  assert.equal((await forward(admin,B1+'@c.us',from(A1))).status,502);

  // The Forward dialog's groups: every group of the number, for admins only.
  const groups=await call(admin,'GET','/chat-groups');
  assert.equal(groups.status,200,JSON.stringify(groups.body));
  assert.deepEqual(groups.body,{groups:[{id:'120363000000000001@g.us',name:'Team'}]});
  // A regular user: only between their own customers.
  assert.equal((await forward(alice,A2+'@c.us',from(A1))).status,200);
  assert.equal((await forward(alice,A1+'@c.us',from(A2,true))).status,200);
  assert.equal(forwarded.length,5);
  assert.equal((await forward(alice,B1+'@c.us',from(A1))).status,403);            // to someone else's customer
  assert.equal((await forward(alice,A1+'@c.us',from(B1))).status,403);            // a message of someone else's customer
  assert.equal((await forward(alice,A1+'@c.us','false_120363000000000001@g.us_3EB0_'+A1+'@c.us')).status,403);
  assert.equal((await forward(alice,'120363000000000001@g.us',from(A1))).status,403);
  assert.equal((await call(alice,'GET','/chat-groups')).status,403);
  assert.equal((await forward(bob,B1+'@c.us',from(A1))).status,403);
  assert.equal(forwarded.length,5);

  // Photos, videos, files and voice notes forward exactly like text: the server sends WhatsApp
  // only the message's ID. Messages inside a group carry their author at the end of the ID
  // (a phone or a linked ID; "true_" for this number's own); they go to contacts and groups.
  const team='120363000000000001@g.us',before=forwarded.length;
  for(const [target,messageId] of [
    [B1+'@c.us','false_'+team+'_3EB0IMAGE01_'+A1+'@c.us'],
    ['120363000000000002@g.us','false_'+team+'_3EB0VIDEO01_77777@lid'],
    [team,'true_'+team+'_3EB0DOC0001_15550003333@c.us'],
    [team,'false_'+A1+'@c.us_3EB0VOICE01'],
    ['77777@lid','true_'+B1+'@c.us_3EB0IMAGE02']]){
    const answer=await forward(admin,target,messageId);
    assert.equal(answer.status,200,JSON.stringify([target,messageId,answer.body]));
    assert.deepEqual(forwarded.at(-1),{session:'fwd-test',chatId:target,messageId});
  }
  assert.equal(forwarded.length,before+5);
  // WEBJS: the answer has no ID, so the copy is found in the chat and becomes the sender's,
  // to delete like any message they sent. An older message, one sent from the phone
  // (not forwarded) and one already someone's are passed over.
  const now=Math.floor(Date.now()/1000);
  chatCopies.set(A2+'@c.us',[
    {id:'true_'+A2+'@c.us_OLD',fromMe:true,timestamp:now-600,_data:{isForwarded:true}},
    {id:'true_'+A2+'@c.us_TYPED',fromMe:true,timestamp:now+1,_data:{isForwarded:false}}]);
  wahaAnswer={sent:true};
  copyInChat=chatId=>({id:'true_'+chatId+'_WEBJS1',fromMe:true,timestamp:now,body:'copy',_data:{isForwarded:true}});
  const webjs=await forward(alice,A2+'@c.us','false_'+A1+'@c.us_3EB0TEXT01');
  assert.equal(webjs.status,200);
  assert.deepEqual(webjs.body,{id:'true_'+A2+'@c.us_WEBJS1',chatId:A2+'@c.us'});
  assert.equal(await state(alice,'true_'+A2+'@c.us_WEBJS1'),true);
  assert.equal(await state(admin,'true_'+A2+'@c.us_WEBJS1'),false);
  assert.equal(await state(alice,'true_'+A2+'@c.us_OLD'),false);
  assert.equal(await state(alice,'true_'+A2+'@c.us_TYPED'),false);
  // The same chat again: the first copy is Alice's already, so only the new one is taken.
  wahaAnswer={sent:true};
  copyInChat=chatId=>({id:'true_'+chatId+'_WEBJS2',fromMe:true,timestamp:now+1,body:'copy',_data:{isForwarded:true}});
  assert.equal((await forward(admin,A2+'@c.us','false_'+A1+'@c.us_3EB0TEXT02')).body.id,'true_'+A2+'@c.us_WEBJS2');
  assert.equal(await state(admin,'true_'+A2+'@c.us_WEBJS2'),true);
  assert.equal(await state(alice,'true_'+A2+'@c.us_WEBJS1'),true);
  // The customer was forwarded to by phone, but WhatsApp keeps the chat under a linked ID,
  // so the copy's ID names that linked ID: still found, and deletable by the forwarder.
  wahaAnswer={sent:true};
  copyInChat=()=>({id:'true_88888@lid_WEBJS3',fromMe:true,timestamp:now+2,body:'copy',_data:{isForwarded:true}});
  assert.equal((await forward(alice,A2+'@c.us','false_'+A1+'@c.us_3EB0TEXT04')).body.id,'true_88888@lid_WEBJS3');
  assert.equal(await state(alice,'true_88888@lid_WEBJS3'),true);
  // A gateway that refuses the filters is read without them; only the new copy is taken
  // (the old one is too old, the typed one is not a forward).
  noFilters=true;
  wahaAnswer={sent:true};
  copyInChat=chatId=>({id:'true_'+chatId+'_WEBJS4',fromMe:true,_data:{isForwarded:true,t:now+3}});
  assert.equal((await forward(alice,A2+'@c.us','false_'+A1+'@c.us_3EB0TEXT05')).body.id,'true_'+A2+'@c.us_WEBJS4');
  assert.equal(await state(alice,'true_'+A2+'@c.us_OLD'),false);
  noFilters=false;
  // A copy that shows only after the answer: the forward answers with no ID, and the copy
  // still becomes the forwarder's a moment later.
  wahaAnswer={sent:true};
  const slow=await forward(alice,A1+'@c.us','false_'+A2+'@c.us_3EB0TEXT06');
  assert.deepEqual(slow.body,{id:null,chatId:A1+'@c.us'});
  chatCopies.set(A1+'@c.us',[{id:'true_'+A1+'@c.us_LATE1',fromMe:true,timestamp:now+4,_data:{isForwarded:true}}]);
  let late=false;
  for(let i=0;i<40 && !late;i++){await new Promise(r=>setTimeout(r,250));late=await state(alice,'true_'+A1+'@c.us_LATE1');}
  assert.equal(late,true);
  // Not found (the engine was slow, or the copy never showed): still a success, with no ID.
  wahaAnswer={sent:true};
  assert.deepEqual((await forward(admin,B1+'@c.us','false_'+A1+'@c.us_3EB0TEXT03')).body,{id:null,chatId:B1+'@c.us'});
  // WAHA's WEBJS answer carries no message ID: still a success; the chat list looks for the copy.
  for(const answer of [{sent:false},{sent:true},{}]){
    wahaAnswer=answer;
    const reply=await forward(admin,team,'false_'+A1+'@c.us_3EB0IMAGE03');
    assert.equal(reply.status,200,JSON.stringify(answer));
    assert.deepEqual(reply.body,{id:null,chatId:team});
  }
  // Only the ID is sent on: no media, captions or other fields from the browser reach WhatsApp.
  assert.equal((await call(admin,'POST','/forwardMessage',{session:'fwd-test',chatId:team,messageId:from(A1),file:{url:'http://x'},caption:'x'})).status,200);
  assert.deepEqual(forwarded.at(-1),{session:'fwd-test',chatId:team,messageId:from(A1)});

  // Pins: each person's own, in this number; a regular user only their customers.
  const pin=(Cookie,id,pinned=true)=>call(Cookie,'PUT','/pinned-chats/'+encodeURIComponent(id),{pinned});
  const pinned=async Cookie=>(await call(Cookie,'GET','/pinned-chats')).body.pinned;
  assert.deepEqual(await pinned(alice),[]);
  assert.deepEqual((await pin(alice,A1)).body,{pinned:[A1]});
  assert.deepEqual((await pin(alice,A2)).body,{pinned:[A2,A1]});
  assert.equal((await pin(alice,B1)).status,403);
  assert.equal((await pin(alice,'77777@lid')).status,403);
  assert.equal((await pin(alice,'120363000000000001@g.us')).status,403);
  assert.deepEqual(await pinned(alice),[A2,A1]);
  assert.deepEqual(await pinned(bob),[]);
  assert.deepEqual(await pinned(admin),[]);
  assert.deepEqual((await pin(admin,B1)).body,{pinned:[B1]});
  assert.deepEqual((await pin(admin,'77777@lid')).body,{pinned:['77777@lid',B1]});
  assert.deepEqual((await pin(admin,'120363000000000001@g.us')).body,{pinned:['120363000000000001@g.us','77777@lid',B1]});
  assert.deepEqual((await pin(admin,'77777@lid',false)).body,{pinned:['120363000000000001@g.us',B1]});
  for(const id of ['abc','0123456','12@c.us','x'.repeat(80)])assert.equal((await pin(admin,id)).status,400,id);
  assert.equal((await call(admin,'PUT','/pinned-chats/'+A1,{})).status,400);
  assert.equal((await call('','GET','/pinned-chats')).status,401);
  assert.deepEqual((await pin(alice,A1,false)).body,{pinned:[A2]});
  // The same list through the number's own address.
  assert.deepEqual((await call(alice,'GET','/inboxes/fwd-test/api/pinned-chats')).body,{pinned:[A2]});
  // A customer taken away from alice is no longer in her pins, and she can still unpin it.
  const mine=(await call(admin,'GET','/campaign-contacts?username=alice')).body.assignments.find(item=>String(item.phoneNumber)===A2);
  assert.equal((await call(admin,'DELETE','/campaign-contacts/'+mine.id,undefined,phone)).status,204);
  assert.deepEqual(await pinned(alice),[]);
  assert.equal((await pin(alice,A2)).status,403);
  assert.equal((await pin(alice,A2,false)).status,200);
  // Unread state: each person's own; a regular user reads or marks only their own customers.
  const reads=async Cookie=>(await call(Cookie,'GET','/chat-reads'));
  const answer=await reads(alice);
  assert.equal(answer.status,200);
  assert.deepEqual([answer.body.enabled,answer.body.chats],[true,{}]);
  for(const [Cookie,chatId,want] of [[alice,A1,204],[alice,A1+'@c.us',204],[alice,B1,403],[alice,'120363000000000001@g.us',403],[alice,'77777@lid',403],
    [admin,B1,204],[admin,'120363000000000001@g.us',204],[admin,'abc',400],[admin,'status@broadcast',400]]){
    assert.equal((await call(Cookie,'POST','/chat-reads/read',{chatId,upTo:Date.now()})).status,want,'read '+chatId);
    assert.equal((await call(Cookie,'POST','/chat-reads/unread',{chatId})).status,want,'unread '+chatId);
  }
  assert.equal((await call(admin,'GET','/chat-reads')).body.chats[B1].marked,true);
  assert.deepEqual(Object.keys((await reads(alice)).body.chats),[A1]);          // her own mark only, never the admin's
  assert.deepEqual((await reads(bob)).body.chats,{});
  assert.equal((await call('','GET','/chat-reads')).status,401);
  // Up to 20 pins.
  for(let i=0;i<18;i++)assert.equal((await pin(admin,'9230055500'+String(i).padStart(2,'0'))).status,200);
  assert.equal((await pin(admin,'923005550099')).status,409);
  // A deleted account's pins go with it.
  assert.equal((await pin(bob,B1)).status,200);
  assert.equal((await call(admin,'DELETE','/admin/users/'+users.bob)).status,204);
});
