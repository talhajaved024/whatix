import assert from 'node:assert/strict';
import test from 'node:test';
import { testDatabase } from './test-database.js';
import { chatReads, chatKey } from '../src/chat-reads.js';

const status=promise=>promise.then(()=>200,error=>error.status);
const T0=1_800_000_000;   // seconds

async function setup(t){
  const db=await testDatabase(t);
  const ids=[];
  for(const name of ['amy','bob','cat']){
    await db.use(s=>s.run("INSERT INTO users(NAME,USER_NAME,PASSWORD,BAN_LOGIN,IS_ADMIN) VALUES(?,?,?,0,0)",[name,name,'x']));
    ids.push((await db.use(s=>s.get('SELECT ID FROM users WHERE USER_NAME=?',[name]))).ID);
  }
  let clock=T0*1000,n=0;
  const phone={value:'15550001111'};
  const message=(chat,ts,{fromMe=0,kind='chat',account=phone.value,session='main'}={})=>db.use(s=>s.run(
    'INSERT INTO wa_messages(session,account,message_id,chat_id,ts,from_me,ack,kind,body,has_media,data) VALUES(?,?,?,?,?,?,?,?,?,0,?)',
    [session,account,'m'+(++n),chat,ts,fromMe,1,kind,'hi','{}']));
  const reads=chatReads({db,session:'main',account:async()=>phone.value,ttlMs:0,clock:()=>clock});
  return {db,ids,reads,message,phone,at:seconds=>{clock=seconds*1000;}};
}

test('chat keys',()=>{
  assert.equal(chatKey('923001234567'),'923001234567@c.us');
  assert.equal(chatKey('923001234567@s.whatsapp.net'),'923001234567@c.us');
  assert.equal(chatKey('12345@lid'),'12345@lid');
  assert.equal(chatKey('120363000000000001@g.us'),'120363000000000001@g.us');
  for(const bad of ['','0123456','abc','92300@c.us','status@broadcast','../x',null,7,'1'.repeat(90)])assert.equal(chatKey(bad),null,String(bad));
});

test('each person has their own unread counts',async t=>{
  const {db,ids:[amy,bob,cat],reads,message,phone,at}=await setup(t);
  // Starting points: amy and bob now; anything before is never counted.
  await message('923001111111@c.us',T0-50);
  assert.deepEqual((await reads.unread(amy)).chats,{});
  assert.deepEqual((await reads.unread(bob)).chats,{});
  await message('923001111111@c.us',T0+10);
  await message('923001111111@c.us',T0+20);
  await message('923001111111@c.us',T0+30,{fromMe:1});                 // our own reply: not unread
  await message('923002222222@c.us',T0+40);
  await message('923002222222@c.us',T0+41,{kind:'e2e_notification'});  // a WhatsApp notice: not a message
  await message('120363000000000001@g.us',T0+45);
  at(T0+60);
  const expected={'923001111111':{count:2,last:(T0+20)*1000},'923002222222':{count:1,last:(T0+40)*1000},'120363000000000001@g.us':{count:1,last:(T0+45)*1000}};
  assert.deepEqual((await reads.unread(amy)).chats,expected);
  // amy reads one chat: gone for her only.
  await reads.read(amy,'923001111111',(T0+20)*1000);
  assert.equal((await reads.unread(amy)).chats['923001111111'],undefined);
  assert.deepEqual((await reads.unread(bob)).chats,expected);
  // A message after what she read is unread again for her.
  await message('923001111111@c.us',T0+70);
  at(T0+80);
  assert.deepEqual((await reads.unread(amy)).chats['923001111111'],{count:1,last:(T0+70)*1000});
  assert.equal((await reads.unread(bob)).chats['923001111111'].count,3);
  // Read with no time, or a time in the future: up to now.
  await reads.read(amy,'923001111111@c.us',undefined);
  await reads.read(bob,'923001111111',(T0+9999)*1000);
  assert.equal((await reads.unread(amy)).chats['923001111111'],undefined);
  await message('923001111111@c.us',T0+90);
  at(T0+95);
  assert.equal((await reads.unread(bob)).chats['923001111111'].count,1);         // reading "the future" did not hide what came later
  // Reading never goes back in time.
  await reads.read(amy,'923002222222',(T0+40)*1000);
  await reads.read(amy,'923002222222',(T0+1)*1000);
  assert.equal((await reads.unread(amy)).chats['923002222222'],undefined);
  // Marked unread: for that person, until they read it.
  await reads.markUnread(amy,'923002222222');
  assert.deepEqual((await reads.unread(amy)).chats['923002222222'],{count:0,last:null,marked:true});
  assert.equal((await reads.unread(bob)).chats['923002222222'].marked,undefined);
  await reads.read(amy,'923002222222',undefined);
  assert.equal((await reads.unread(amy)).chats['923002222222'],undefined);
  // Someone who starts later only counts from then.
  assert.deepEqual((await reads.unread(cat)).chats,{});
  // A linked ID with a known phone is that phone's chat, for counting and reading.
  await db.use(s=>s.run("INSERT INTO wa_contacts VALUES('main',?,'77777','923003333333','2026-01-01')",[phone.value]));
  await message('77777@lid',T0+100);
  await message('88888@lid',T0+101);
  at(T0+110);
  assert.deepEqual(Object.keys((await reads.unread(bob)).chats).sort(),['120363000000000001@g.us','88888@lid','923001111111','923002222222','923003333333']);
  await reads.read(bob,'77777@lid',undefined);
  assert.equal((await reads.unread(bob)).chats['923003333333'],undefined);
  // Refused.
  for(const bad of ['','abc','status@broadcast',null])assert.equal(await status(reads.read(amy,bad)),400);
  assert.equal(await status(reads.markUnread(amy,'x')),400);
  // Another phone paired to the session starts from nothing; the number removed takes everything.
  phone.value='15550009999';
  assert.deepEqual((await reads.unread(bob)).chats,{});
  await reads.erase();
  assert.equal((await db.use(s=>s.get('SELECT COUNT(*) AS n FROM chat_reads'))).n,0);
  // An account deleted takes its rows.
  phone.value='15550001111';
  await reads.read(cat,'923001111111',undefined);
  await db.use(s=>s.run('DELETE FROM users WHERE ID=?',[cat]));
  assert.equal((await db.use(s=>s.get('SELECT COUNT(*) AS n FROM chat_reads WHERE user_id=?',[cat]))).n,0);
});

test('counts are answered from a short cache and refreshed after a change',async t=>{
  const db=await testDatabase(t);
  await db.use(s=>s.run("INSERT INTO users(NAME,USER_NAME,PASSWORD,BAN_LOGIN,IS_ADMIN) VALUES('amy','amy','x',0,0)"));
  const amy=(await db.use(s=>s.get("SELECT ID FROM users WHERE USER_NAME='amy'"))).ID;
  let clock=T0*1000,queries=0;
  const counted={use:fn=>{queries++;return db.use(fn);}};
  const reads=chatReads({db:counted,session:'main',account:async()=>'1555',ttlMs:4000,clock:()=>clock});
  await reads.unread(amy);await reads.unread(amy);
  assert.equal(queries,1);
  clock+=5000;await reads.unread(amy);
  assert.equal(queries,2);
  await reads.read(amy,'923001111111',undefined);await reads.unread(amy);
  assert.equal(queries,4);
  // Switched off (MESSAGE_STORE=off): nothing is counted or written.
  const off=chatReads({db,session:'main',account:async()=>'1555',enabled:false});
  assert.deepEqual(await off.unread(amy),{enabled:false,chats:{}});
  await off.read(amy,'923001111111',undefined);
});
