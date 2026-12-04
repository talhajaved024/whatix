import assert from 'node:assert/strict';
import test from 'node:test';
import {chatList} from '../src/chat-list.js';

const text=(id,body)=>({id,body,type:'chat',timestamp:1});
const notice={id:'n',type:'e2e_notification'};
// A fake WAHA: 3 chats per page keeps paging visible.
function waha(chats,messages={}){
  const calls=[];
  const request=async url=>{
    const {pathname,searchParams}=new URL(url);
    calls.push(pathname+'?'+searchParams);
    const reply=body=>({ok:true,status:200,json:async()=>body});
    if(pathname==='/api/S/chats/overview'){
      const offset=Number(searchParams.get('offset')),limit=Number(searchParams.get('limit'));
      return reply(chats.slice(offset,offset+limit));
    }
    const chat=/^\/api\/S\/chats\/(.+)\/messages$/.exec(pathname)?.[1];
    if(chat){
      const rows=messages[decodeURIComponent(chat)];
      if(!rows)return {ok:false,status:500,body:{cancel:async()=>{}}};
      assert.equal(searchParams.get('downloadMedia'),'false');
      return reply(rows);
    }
    throw Error('unexpected '+pathname);
  };
  return {request,calls,count:part=>calls.filter(call=>call.includes(part)).length};
}
const make=(fake,extra={})=>chatList({base:'http://waha',session:'S',headers:()=>({}),pageSize:3,request:fake.request,
  lidPhone:async()=>null,...extra});

test('the list is paged, and only notice-last chats are looked back',async()=>{
  const chats=[
    {id:'1@c.us',name:'One',lastMessage:text('a','hi')},
    {id:'2@lid',lastMessage:notice},                     // real conversation behind a notice
    {id:'3@c.us',lastMessage:notice},                    // notice-only
    {id:'4@c.us',lastMessage:notice},                    // lookup fails: kept by the browser
    {id:'120363@g.us',lastMessage:notice},
    {id:'status@broadcast',lastMessage:notice},          // not a listed chat: never looked back
    {id:'7@c.us',lastMessage:text('b','yo')}
  ];
  const fake=waha(chats,{'2@lid':[notice,text('c','hello')],'3@c.us':[notice],'120363@g.us':[text('d','team')]});
  const {chats:rows,recent,phones}=await make(fake).get();
  assert.deepEqual(rows,chats);
  assert.equal(fake.count('/chats/overview'),3);          // 3 + 3 + 1 rows
  assert.deepEqual(Object.keys(recent).sort(),['120363@g.us','2@lid','3@c.us']);
  assert.equal(recent['2@lid'].length,2);
  assert.equal(phones,undefined);
});

test('a build is shared, reused briefly, and rebuilt after a message',async()=>{
  let clock=1000;
  const fake=waha([{id:'1@c.us',lastMessage:text('a','hi')}]);
  const list=make(fake,{now:()=>clock,ttlMs:15000,staleMs:600000});
  await Promise.all([list.get(),list.get(),list.get()]);
  assert.equal(fake.count('/chats/overview'),1);          // concurrent requests share one build
  clock+=14000;await list.get();
  assert.equal(fake.count('/chats/overview'),1);          // still fresh
  clock+=2000;await list.get();
  assert.equal(fake.count('/chats/overview'),2);          // older than the lifetime
  list.invalidate();await list.get();
  assert.equal(fake.count('/chats/overview'),3);          // a message arrived: built afresh (behind the answer)
  await new Promise(resolve=>setImmediate(resolve));      // that build finishes
  list.invalidate();clock+=300000;await list.get({stale:true});
  assert.equal(fake.count('/chats/overview'),3);          // the contact list accepts an older build
  clock+=400000;await list.get({stale:true});
  assert.equal(fake.count('/chats/overview'),4);          // but not one that old
});

test('after a message, a recent list is answered at once and the next one is fresh',async()=>{
  let clock=1000;
  const chats=[{id:'1@c.us',lastMessage:text('a','first')}];
  const fake=waha(chats);
  const list=make(fake,{now:()=>clock,ttlMs:15000});
  assert.equal((await list.get()).chats[0].lastMessage.body,'first');
  chats[0]={id:'1@c.us',lastMessage:text('b','second')};
  list.invalidate();clock+=2000;
  assert.equal((await list.get()).chats[0].lastMessage.body,'first');   // no wait for a rebuild
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal((await list.get()).chats[0].lastMessage.body,'second');  // the rebuild made behind it
  assert.equal(fake.count('/chats/overview'),2);
  // Older than the lifetime and changed: that one waits for a fresh build.
  chats[0]={id:'1@c.us',lastMessage:text('c','third')};
  list.invalidate();clock+=20000;
  assert.equal((await list.get()).chats[0].lastMessage.body,'third');
});

test('a message that arrives during a build leaves that build marked old',async()=>{
  const fake=waha([{id:'1@c.us',lastMessage:text('a','hi')}]);
  const list=make(fake);
  const first=list.get();
  list.invalidate();
  await first;
  await list.get();
  assert.equal(fake.count('/chats/overview'),2);
});

test('a list built for one account is never answered for another',async()=>{
  let chats=[{id:'1@c.us',lastMessage:text('a','first phone')},{id:'11@lid',lastMessage:text('b','x')}];
  let phone=923001111111;
  const fake={request:url=>waha(chats).request(url)};
  const list=make(fake,{lidPhone:async()=>phone});
  const first=await list.get({account:'111',phones:true});
  assert.equal(first.chats[0].lastMessage.body,'first phone');
  assert.deepEqual(first.phones,{'11':'923001111111'});
  // The same session name is paired to a different phone.
  chats=[{id:'2@c.us',lastMessage:text('c','second phone')},{id:'11@lid',lastMessage:text('d','y')}];phone=923002222222;
  for(const stale of [false,true]){
    const second=await list.get({account:'222',stale,phones:true});
    assert.deepEqual(second.chats.map(chat=>chat.id),['2@c.us','11@lid']);
    assert.deepEqual(second.phones,{'11':'923002222222'});   // not the first account's answer
  }
  // A build still running for the old account is not kept for the new one.
  const slow=list.get({account:'111'});
  const other=await list.get({account:'222',stale:true});
  await slow;
  assert.deepEqual(other.chats.map(chat=>chat.id),['2@c.us','11@lid']);
  assert.deepEqual((await list.get({account:'222',stale:true})).chats.map(chat=>chat.id),['2@c.us','11@lid']);
  // reset() (session status changed) drops even a list the contact screen would accept.
  chats=[{id:'3@c.us',lastMessage:text('e','after reset')}];
  list.reset();
  assert.deepEqual((await list.get({account:'222',stale:true})).chats.map(chat=>chat.id),['3@c.us']);
});

test('linked IDs are resolved once and only when asked',async()=>{
  const asked=[];
  const fake=waha([{id:'11@lid',lastMessage:text('a','x')},{id:'22@lid',lastMessage:text('b','y')},{id:'5@c.us',lastMessage:text('c','z')}]);
  const list=make(fake,{ttlMs:0,lidPhone:async id=>{asked.push(id);return id==='11@lid'?923001234567:null;}});
  await list.get();
  assert.deepEqual(asked,[]);
  assert.deepEqual((await list.get({phones:true})).phones,{'11':'923001234567'});
  assert.deepEqual(asked.sort(),['11@lid','22@lid']);
  assert.deepEqual((await list.get({phones:true})).phones,{'11':'923001234567'});
  assert.deepEqual(asked.sort(),['11@lid','22@lid','22@lid']);   // the known one is not asked again
});

test('a page holds `limit` chats the browser shows, notice-only chats skipped, and continues where it stopped',async()=>{
  const chats=[
    {id:'1@c.us',lastMessage:text('a','one')},
    {id:'2@c.us',lastMessage:notice},                    // notice-only: does not count
    {id:'3@c.us',lastMessage:notice},                    // notice-only
    {id:'status@broadcast',lastMessage:text('s','x')},   // never listed: does not count
    {id:'5@lid',lastMessage:notice},                     // a real message behind the notice
    {id:'6@c.us',lastMessage:text('b','six')},
    {id:'7@c.us',lastMessage:notice},                    // unreadable: kept, counts
    {id:'8@c.us',lastMessage:text('c','eight')}
  ];
  const fake=waha(chats,{'2@c.us':[notice],'3@c.us':[notice],'5@lid':[notice,text('d','five')]});
  const list=make(fake,{ttlMs:0});
  const first=await list.page({offset:0,limit:2});
  // 1 and 5 are shown; the rows in between come along so the browser sees them too.
  assert.deepEqual(first.chats.map(chat=>chat.id),['1@c.us','2@c.us','3@c.us','status@broadcast','5@lid']);
  assert.equal(first.next,5);
  assert.deepEqual(Object.keys(first.recent).sort(),['2@c.us','3@c.us','5@lid']);
  const second=await list.page({offset:first.next,limit:2});
  assert.deepEqual(second.chats.map(chat=>chat.id),['6@c.us','7@c.us']);
  assert.equal(second.next,7);
  const last=await list.page({offset:second.next,limit:2});
  assert.deepEqual(last.chats.map(chat=>chat.id),['8@c.us']);
  assert.equal(last.next,null);                            // the end of the list
  assert.equal((await list.page({offset:100,limit:2})).next,null);
});

test('a notice-only chat is read once while its latest row stays the same',async()=>{
  const chats=[{id:'1@c.us',lastMessage:{id:'n1',type:'e2e_notification'}},{id:'2@c.us',lastMessage:text('a','hi')}];
  const fake=waha(chats,{'1@c.us':[notice]});
  const list=make(fake,{ttlMs:0});
  await list.page({limit:5});
  await list.page({limit:5});
  await list.get();
  assert.equal(fake.count('/chats/1%40c.us/messages'),1);   // pages and the full list share the answer
  chats[0]={id:'1@c.us',lastMessage:{id:'n2',type:'notification_template'}};
  await list.page({limit:5});
  assert.equal(fake.count('/chats/1%40c.us/messages'),2);   // a new latest row: read again
  list.reset();
  await list.page({limit:5});
  assert.equal(fake.count('/chats/1%40c.us/messages'),3);   // a reset forgets it
});

test('one page reads at most `scanLimit` rows, and the browser asks on',async()=>{
  const chats=Array.from({length:9},(_,i)=>({id:i+1+'@c.us',lastMessage:notice}));
  chats.push({id:'10@c.us',lastMessage:text('a','real')});
  const messages=Object.fromEntries(chats.slice(0,9).map(chat=>[chat.id,[notice]]));
  const fake=waha(chats,messages);
  const list=make(fake,{ttlMs:0,scanLimit:4});
  const first=await list.page({limit:2});
  assert.equal(first.chats.length,4);                     // two reads of 2, nothing shown yet
  assert.equal(first.next,4);
  let next=first.next,ids=[];
  while(next!==null){const page=await list.page({offset:next,limit:2});ids.push(...page.chats.map(chat=>chat.id));next=page.next;}
  assert.equal(ids.at(-1),'10@c.us');
});

test('pages are shared until a message arrives, and never cross accounts',async()=>{
  let clock=1000;
  let chats=[{id:'1@c.us',lastMessage:text('a','first')},{id:'2@c.us',lastMessage:text('b','x')}];
  const fake={calls:0,request:url=>{fake.calls++;return waha(chats).request(url);}};
  const list=make(fake,{now:()=>clock,ttlMs:15000});
  await Promise.all([list.page({limit:5,account:'111'}),list.page({limit:5,account:'111'})]);
  assert.equal(fake.calls,1);                              // concurrent tabs share one read
  await list.page({limit:5,account:'111'});
  assert.equal(fake.calls,1);
  list.invalidate();
  await list.page({limit:5,account:'111'});
  assert.equal(fake.calls,2);                              // a message arrived: read afresh
  clock+=16000;
  await list.page({limit:5,account:'111'});
  assert.equal(fake.calls,3);                              // older than the lifetime
  chats=[{id:'9@c.us',lastMessage:text('c','other phone')}];
  const other=await list.page({limit:5,account:'222'});
  assert.deepEqual(other.chats.map(chat=>chat.id),['9@c.us']);   // re-paired: nothing of the old phone
});

test('a failed overview is an error, and the next request tries again',async()=>{
  let fail=true;
  const fake=waha([{id:'1@c.us',lastMessage:text('a','hi')}]);
  const list=make({request:url=>fail?Promise.resolve({ok:false,status:503,body:{cancel:async()=>{}}}):fake.request(url)});
  await assert.rejects(list.get());
  fail=false;
  assert.equal((await list.get()).chats.length,1);
});
