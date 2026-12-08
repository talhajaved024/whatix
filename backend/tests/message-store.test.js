import assert from 'node:assert/strict';
import test from 'node:test';
import {connectDatabase,messageStoreSchema,chatReadSchema} from '../src/sqlite.js';
import {messageStore,messageRow} from '../src/message-store.js';

async function database(t){
  const db=await connectDatabase(':memory:');
  t.after(()=>db.close());
  await db.use(s=>s.exec('CREATE TABLE users(ID INTEGER PRIMARY KEY);'+messageStoreSchema+chatReadSchema));
  return db;
}
const incoming=(id,chat,ts,extra={})=>({event:'message',payload:{id,from:chat,to:'15550001111@c.us',fromMe:false,timestamp:ts,body:'text '+id,type:'chat',...extra}});
// Timers never fire on their own here: the test decides when the queue is written.
const manual={setTimer:()=>({unref(){}})};

test('messages are queued without waiting and written in batches',async t=>{
  const db=await database(t);
  let transactions=0;
  const counting={...db,transaction:fn=>{transactions++;return db.transaction(fn);}};
  const store=messageStore({db:counting,session:'S',account:async()=>'15550001111',batch:50,...manual});
  for(let i=0;i<120;i++)store.observe(incoming('m'+String(i).padStart(3,'0'),'923001234500@c.us',1000+i));
  assert.equal((await store.status()).queued,120);          // nothing written by observe itself
  await store.flush();
  assert.equal(transactions,3);                              // 50 + 50 + 20
  const status=await store.status();
  assert.deepEqual([status.queued,status.messages,status.written,status.dropped,status.failed],[0,120,120,0,0]);
  // Newest first, a page at a time, from the row the page before ended on.
  const first=await store.page('923001234500@c.us',{limit:30});
  assert.deepEqual([first.length,first[0].id,first.at(-1).id],[30,'m119','m090']);
  const next=await store.page('923001234500@c.us',{limit:30,before:{ts:first.at(-1).ts,id:first.at(-1).id}});
  assert.deepEqual([next[0].id,next.at(-1).id],['m089','m060']);
  assert.deepEqual(await store.page('923009999999@c.us'),[]);
});

test('a message seen again is one row, and its receipt never goes backwards',async t=>{
  const db=await database(t);
  const store=messageStore({db,session:'S',account:async()=>'15550001111',...manual});
  store.saw('923001234500@s.whatsapp.net',{id:'out1',timestamp:2000,body:'hello',ack:1});   // sent through Whatix
  store.observe({event:'message.ack',payload:{id:'out1',ack:3}});
  store.observe({event:'message.ack',payload:{id:'out1',ack:2}});       // late, lower
  store.observe({event:'message.ack',payload:{id:'unknown',ack:3}});    // not ours: nothing happens
  store.saw('923001234500@c.us',{id:'out1',timestamp:2000,body:'hello (edited)',ack:1});
  await store.flush();
  const rows=await store.page('923001234500@c.us');
  assert.deepEqual(rows.map(r=>[r.id,r.fromMe,r.ack,r.body]),[['out1',1,3,'hello (edited)']]);
});

test('what cannot be filed is skipped, large messages are bounded, media is never kept',async t=>{
  for(const bad of [null,{},{id:'x'},{id:'x',from:'status@broadcast',timestamp:1},{id:'x',from:'923001234500@c.us'},{id:'x',from:'923001234500@c.us',timestamp:'soon'}])
    assert.equal(messageRow(bad),null);
  const db=await database(t);
  const store=messageStore({db,session:'S',account:async()=>'15550001111',...manual});
  for(const bad of [null,{},{event:'message'},{event:'message',payload:'x'},{event:'other',payload:{id:'1'}}])store.observe(bad);
  store.observe(incoming('big','923001234500@c.us',5,{body:'x'.repeat(200000),hasMedia:true,
    media:{url:'http://waha/files/secret.jpg',mimetype:'image/jpeg',filename:'a.jpg',data:'BASE64'},_data:{huge:'y'.repeat(50000)}}));
  store.observe(incoming('grp','120363000000@g.us',6));
  await store.flush();
  const [row]=await store.page('923001234500@c.us');
  assert.equal(row.body.length,65536);
  assert.ok(row.data.length<=16384);
  assert.ok(!row.data.includes('secret.jpg') && !row.data.includes('BASE64'));
  assert.equal(row.hasMedia,1);
  assert.equal((await store.page('120363000000@g.us')).length,1);
});

test('the queue is bounded, and a database that fails never stops the app',async t=>{
  const db=await database(t);
  const store=messageStore({db,session:'S',account:async()=>'15550001111',maxQueue:10,...manual});
  for(let i=0;i<25;i++)store.observe(incoming('m'+i,'923001234500@c.us',100+i));
  assert.deepEqual([(await store.status()).queued,(await store.status()).dropped],[10,15]);
  await store.flush();
  assert.equal((await store.page('923001234500@c.us',{limit:200})).length,10);
  const broken=messageStore({db:{...db,transaction:async()=>{throw Error('disk full');}},session:'S',account:async()=>'15550001111',...manual});
  broken.observe(incoming('z','923001234500@c.us',1));
  await broken.flush();                                       // does not throw
  const status=await broken.status();
  assert.deepEqual([status.failed,status.queued,status.lastError],[1,0,'disk full']);
  // Switched off: nothing is queued, read or written.
  const off=messageStore({db,session:'S',enabled:false,account:async()=>'15550001111',...manual});
  off.observe(incoming('q','923001234500@c.us',1));off.saw('923001234500@c.us',{id:'q2'});
  assert.equal((await off.status()).queued,0);
  assert.equal(await off.phoneOfLid('555'),null);
});

test('nothing is kept while the number is not connected, or shown to another phone, and a removed number is erased',async t=>{
  const db=await database(t);
  let phone=null;
  const store=messageStore({db,session:'S',account:async()=>phone,...manual});
  store.observe(incoming('early','923001234500@c.us',1));
  await store.flush();
  assert.equal((await store.status()).dropped,1);
  phone='15550001111';
  store.observe(incoming('a','923001234500@c.us',2));
  await store.learnLid('555','923001234500');
  await store.flush();
  assert.equal((await store.page('923001234500@c.us')).length,1);
  // The session is paired to another phone: the first phone's rows are not its own.
  phone='15550002222';
  assert.deepEqual(await store.page('923001234500@c.us'),[]);
  assert.equal(await store.phoneOfLid('555'),null);
  // Another session on the same database sees nothing either.
  const other=messageStore({db,session:'T',account:async()=>'15550001111',...manual});
  assert.deepEqual(await other.page('923001234500@c.us'),[]);
  other.observe(incoming('t1','923001234500@c.us',3));await other.flush();
  await store.erase();
  phone='15550001111';
  assert.deepEqual(await store.page('923001234500@c.us'),[]);
  assert.equal(await store.phoneOfLid('555'),null);
  assert.equal((await other.page('923001234500@c.us')).length,1);    // the other number keeps its own
});

test('a linked ID is learnt once and known after a restart',async t=>{
  const db=await database(t);
  const account=async()=>'15550001111';
  const first=messageStore({db,session:'S',account,...manual});
  assert.equal(await first.phoneOfLid('555'),null);
  await first.learnLid('555','923001234500');
  await first.learnLid('bad id','923001234500');await first.learnLid('556','12');      // refused
  assert.equal(first.peekLid('555'),'923001234500');
  const restarted=messageStore({db,session:'S',account,...manual});
  assert.equal(restarted.peekLid('555'),null);               // not read yet
  assert.equal(await restarted.phoneOfLid('555'),'923001234500');
  assert.equal(restarted.peekLid('555'),'923001234500');
  assert.equal(await restarted.phoneOfLid('556'),null);
  assert.equal((await restarted.status()).contacts,1);
});
