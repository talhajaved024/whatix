import assert from 'node:assert/strict';
import test from 'node:test';
import {connectDatabase,messageStoreSchema,chatReadSchema} from '../src/sqlite.js';
import {messageStore} from '../src/message-store.js';
import {messageCatchup} from '../src/message-catchup.js';
import {chatReads} from '../src/chat-reads.js';

const PHONE='15550001111';
async function database(t){
  const db=await connectDatabase(':memory:');
  t.after(()=>db.close());
  await db.use(s=>s.exec('CREATE TABLE users(ID INTEGER PRIMARY KEY);'+messageStoreSchema+chatReadSchema+'INSERT INTO users VALUES(1);'));
  return db;
}
const msg=(id,chat,ts,extra={})=>({id,from:chat,to:PHONE+'@c.us',fromMe:false,timestamp:ts,body:'text '+id,type:'chat',...extra});
// A mock WAHA: chats with their messages; records every request.
function waha(chats){
  const asked=[];
  const request=async url=>{
    const u=new URL(url);asked.push(u.pathname+u.search);
    if(u.pathname.endsWith('/chats/overview')){
      const limit=Number(u.searchParams.get('limit')),offset=Number(u.searchParams.get('offset'));
      const rows=chats.map(c=>({id:c.id,_chat:{t:Math.max(0,...c.messages.map(m=>m.timestamp))},lastMessage:c.messages.at(-1)}))
        .sort((a,b)=>b._chat.t-a._chat.t).slice(offset,offset+limit);
      return Response.json(rows);
    }
    const m=/\/chats\/([^/]+)\/messages$/.exec(u.pathname);
    if(m){
      const chat=chats.find(c=>c.id===decodeURIComponent(m[1]));
      if(!chat)return new Response('no',{status:404});
      if(chat.fail)return new Response('busy',{status:500});
      const gte=Number(u.searchParams.get('filter.timestamp.gte')??0);
      return Response.json(chat.messages.filter(x=>x.timestamp>=gte).sort((a,b)=>b.timestamp-a.timestamp).slice(0,Number(u.searchParams.get('limit'))));
    }
    return new Response('?',{status:404});
  };
  return {asked,request};
}
const manual={setTimer:()=>({unref(){}})};
const never=()=>()=>{};   // retry timers never fire on their own

test('messages that came while nobody listened are read back and counted as unread',async t=>{
  const db=await database(t);
  let clock=100_000*1000;
  const store=messageStore({db,session:'S',account:async()=>PHONE,...manual});
  const reads=chatReads({db,session:'S',account:async()=>PHONE,clock:()=>clock});
  // Before the night: one message seen live, and the person has looked at their counts.
  store.observe({event:'message',payload:msg('old','923001111111@c.us',99_000)});
  await store.flush();
  await reads.unread(1);
  await reads.read(1,'923001111111@c.us',clock);
  // Overnight, with the socket closed: 3 messages from A, 1 from B, and an
  // auto reply sent from the phone to A. C has not written since long before.
  const night=[
    {id:'923001111111@c.us',messages:[msg('old','923001111111@c.us',99_000),msg('a1','923001111111@c.us',100_100),msg('a2','923001111111@c.us',100_200),
      msg('a3','923001111111@c.us',100_300),{...msg('auto','923001111111@c.us',100_400),fromMe:true,from:PHONE+'@c.us',to:'923001111111@c.us'}]},
    {id:'923002222222@c.us',messages:[msg('b1','923002222222@c.us',100_250)]},
    {id:'923003333333@c.us',messages:[msg('c1','923003333333@c.us',50_000)]}];
  const {asked,request}=waha(night);
  clock=100_500*1000;
  const catchup=messageCatchup({base:'http://waha',session:'S',headers:()=>({}),store,account:async()=>PHONE,request,now:()=>clock,later:never});
  catchup.state(true);        // the server starts; the socket opens
  await catchup.idle();
  // C was not active in the gap, so its messages were not asked for.
  assert.ok(!asked.some(path=>path.includes('923003333333')));
  assert.ok(asked.some(path=>path.includes('filter.timestamp.gte=')));
  const {chats}=await reads.unread(1);
  assert.deepEqual([chats['923001111111']?.count,chats['923002222222']?.count,chats['923003333333']],[3,1,undefined]);
  assert.equal(catchup.status().lastError,null);
});

test('a gap while running is read from when the socket closed, and only once',async t=>{
  const db=await database(t);
  let clock=200_000*1000;
  const store=messageStore({db,session:'S',account:async()=>PHONE,...manual});
  const chats=[{id:'923001111111@c.us',messages:[msg('x1','923001111111@c.us',199_000)]}];
  const {asked,request}=waha(chats);
  const catchup=messageCatchup({base:'http://waha',session:'S',headers:()=>({}),store,account:async()=>PHONE,request,now:()=>clock,later:never,overlapSec:0});
  catchup.state(true);await catchup.idle();
  assert.equal(asked.length,0);   // nothing kept yet: nothing to catch up
  clock=201_000*1000;catchup.state(false);   // WAHA restarts
  chats[0].messages.push(msg('x2','923001111111@c.us',201_500));
  clock=202_000*1000;catchup.state(true);await catchup.idle();
  assert.ok(asked.some(path=>path.includes('filter.timestamp.gte=201000')));
  const before=asked.length;
  catchup.trigger();await catchup.idle();     // no new gap: nothing more is read
  assert.equal(asked.length,before);
  assert.equal(catchup.status().gapFrom,null);
  const rows=await store.page('923001111111@c.us');
  assert.deepEqual(rows.map(r=>r.id),['x2']);
});

test('a failed run keeps the gap and is retried; a chat that fails does not stop the others',async t=>{
  const db=await database(t);
  let clock=300_000*1000,down=true,retry=null;
  const store=messageStore({db,session:'S',account:async()=>PHONE,...manual});
  store.observe({event:'message',payload:msg('k','923009999999@c.us',299_000)});await store.flush();
  const chats=[{id:'923001111111@c.us',messages:[msg('p1','923001111111@c.us',299_500)]},
    {id:'923002222222@c.us',fail:true,messages:[msg('q1','923002222222@c.us',299_600)]}];
  const mock=waha(chats);
  const request=async url=>down?new Response('down',{status:503}):mock.request(url);
  const catchup=messageCatchup({base:'http://waha',session:'S',headers:()=>({}),store,account:async()=>PHONE,request,now:()=>clock,
    later:fn=>{retry=fn;return ()=>{retry=null;};}});
  catchup.state(true);await catchup.idle();
  assert.match(catchup.status().lastError,/503/);
  assert.equal(typeof retry,'function');
  down=false;retry();await catchup.idle();
  const status=catchup.status();
  assert.deepEqual([status.lastError,status.chats,status.failedChats],[null,1,1]);
  assert.deepEqual((await store.page('923001111111@c.us')).map(r=>r.id),['p1']);
});

test('messages read for one phone are never filed under another',async t=>{
  const db=await database(t);
  let phone=PHONE;
  const store=messageStore({db,session:'S',account:async()=>phone,...manual});
  store.observe({event:'message',payload:msg('k','923009999999@c.us',399_000)});await store.flush();
  const {request}=waha([{id:'923001111111@c.us',messages:[msg('r1','923001111111@c.us',399_500)]}]);
  // The session is paired to another phone while the messages are being read.
  const switching=async url=>{const answer=await request(url);if(url.includes('/messages'))phone='15559998888';return answer;};
  const catchup=messageCatchup({base:'http://waha',session:'S',headers:()=>({}),store,account:async()=>phone,request:switching,now:()=>400_000*1000,later:never});
  catchup.state(true);await catchup.idle();
  assert.match(catchup.status().lastError,/changed/);
  assert.equal((await db.use(s=>s.get("SELECT COUNT(*) AS n FROM wa_messages WHERE message_id='r1'"))).n,0);
  // And the store itself drops rows queued for a phone that is no longer paired.
  phone=PHONE;
  store.backfill('923001111111@c.us',[msg('r2','923001111111@c.us',399_600)],'15559998888');
  await store.flush();
  assert.equal((await db.use(s=>s.get("SELECT COUNT(*) AS n FROM wa_messages WHERE message_id='r2'"))).n,0);
});

test('bounded: at most maxChats chats, and paging stops at the first page with no recent chat',async t=>{
  const db=await database(t);
  const store=messageStore({db,session:'S',account:async()=>PHONE,...manual});
  store.observe({event:'message',payload:msg('k','923009999999@c.us',499_000)});await store.flush();
  const chats=Array.from({length:30},(_,i)=>({id:'92300'+String(1000000+i)+'@c.us',messages:[msg('m'+i,'92300'+String(1000000+i)+'@c.us',i<12?499_500+i:1_000)]}));
  const {asked,request}=waha(chats);
  const catchup=messageCatchup({base:'http://waha',session:'S',headers:()=>({}),store,account:async()=>PHONE,request,now:()=>500_000*1000,later:never,pageSize:5,maxChats:8});
  catchup.state(true);await catchup.idle();
  assert.equal(asked.filter(path=>path.includes('/messages')).length,8);
  assert.ok(asked.filter(path=>path.includes('/overview')).length<=2);
});
