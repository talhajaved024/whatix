import assert from 'node:assert/strict';
import test from 'node:test';
import {chatList,phonePin,slimChat} from '../src/chat-list.js';

const text=(id,body,timestamp=1)=>({id,body,type:'chat',timestamp});
const notice={id:'n',type:'e2e_notification'};
// A fake WAHA over a list that tests change: 3 chats per page keeps paging visible.
function waha(state,messages={}){
  const calls=[];
  const request=async url=>{
    const {pathname,searchParams}=new URL(url);
    calls.push(pathname+'?'+searchParams);
    const reply=body=>({ok:true,status:200,json:async()=>body});
    if(state.fail)return {ok:false,status:503,body:{cancel:async()=>{}}};
    if(pathname==='/api/S/chats/overview'){
      const offset=Number(searchParams.get('offset')),limit=Number(searchParams.get('limit'));
      return reply(state.chats.slice(offset,offset+limit));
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
  return {request,calls,overviews:()=>calls.filter(call=>call.includes('/chats/overview')).length,
    count:part=>calls.filter(call=>call.includes(part)).length};
}
// Timers the test runs by hand.
function timers(){
  const queue=[];
  return {later:fn=>{const job={fn};queue.push(job);return ()=>{job.cancelled=true;};},
    run:async()=>{for(const job of queue.splice(0))if(!job.cancelled)job.fn();await idle();},pending:()=>queue.filter(job=>!job.cancelled).length};
}
const idle=()=>new Promise(resolve=>setTimeout(resolve,5));
const make=(fake,extra={})=>chatList({base:'http://waha',session:'S',headers:()=>({}),pageSize:3,request:fake.request,
  lidPhone:async()=>null,later:timers().later,...extra});
const ids=answer=>answer.chats.map(chat=>chat.id);
const message=(from,id,body,timestamp)=>({event:'message',payload:{id,from,body,type:'chat',timestamp,fromMe:false}});

test('the whole list: notice-last chats looked back, notice-only and unreadable ones as before',async()=>{
  const chats=[
    {id:'1@c.us',name:'One',lastMessage:text('a','hi')},
    {id:'2@lid',lastMessage:notice},                     // real conversation behind a notice
    {id:'3@c.us',lastMessage:notice},                    // notice-only
    {id:'4@c.us',lastMessage:notice},                    // lookup fails: kept by the browser
    {id:'120363@g.us',lastMessage:notice},
    {id:'status@broadcast',lastMessage:notice},          // not a listed chat: never looked back
    {id:'7@c.us',lastMessage:text('b','yo')}
  ];
  const fake=waha({chats},{'2@lid':[notice,text('c','hello')],'3@c.us':[notice],'120363@g.us':[text('d','team')]});
  const {chats:rows,recent,phones}=await make(fake).get();
  assert.deepEqual(rows,chats);
  assert.equal(fake.overviews(),3);                       // 3 + 3 + 1 rows
  assert.deepEqual(Object.keys(recent).sort(),['120363@g.us','2@lid','3@c.us']);
  assert.equal(recent['2@lid'].length,2);
  assert.equal(phones,undefined);
});

test('rows are kept and sent slim: only what the browser reads',async()=>{
  const heavy={id:'1@c.us',name:'One',picture:'https://pps.whatsapp.net/x',_chat:{t:9,name:'One',msgs:[1,2,3],unreadCount:4},
    lastMessage:{id:'m',body:'caption',hasMedia:true,timestamp:9,fromMe:false,ack:2,media:{url:'http://waha/api/files/S/m.jpg',mimetype:'image/jpeg'},
      _data:{type:'image',t:9,body:'BASE64THUMBNAIL'.repeat(500),mimetype:'image/jpeg',quotedStanzaID:'q',notifyName:'Ann',
        key:{id:'k',fromMe:false,remoteJid:'1@c.us',participant:'p'},
        message:{extendedTextMessage:{text:'x',contextInfo:{mentionedJid:['5@c.us'],quotedMessage:{huge:true}}},imageMessage:{jpegThumbnail:'AAAA'}}}}};
  const row=slimChat(heavy);
  assert.deepEqual(row,{id:'1@c.us',name:'One',_chat:{t:9,name:'One'},lastMessage:{id:'m',body:'caption',hasMedia:true,timestamp:9,fromMe:false,ack:2,
    media:{url:'http://waha/api/files/S/m.jpg',mimetype:'image/jpeg'},
    _data:{type:'image',t:9,mimetype:'image/jpeg',quotedStanzaID:'q',notifyName:'Ann',key:{id:'k',fromMe:false,remoteJid:'1@c.us',participant:'p'},
      message:{extendedTextMessage:{contextInfo:{mentionedJid:['5@c.us']}}}}}});
  const fake=waha({chats:[heavy]});
  const list=make(fake);
  assert.deepEqual((await list.page({limit:5})).chats,[row]);  // from the build, while the copy is made
  assert.deepEqual((await list.get()).chats,[row]);
  assert.deepEqual((await list.page({limit:5})).chats,[row]);  // and from the copy
});

test('the copy is built once and then serves every page, tab and admin',async()=>{
  let clock=1000;
  const chats=Array.from({length:7},(_,i)=>({id:i+1+'@c.us',lastMessage:text('m'+i,'hi '+i,100-i)}));
  const fake=waha({chats});
  const list=make(fake,{now:()=>clock});
  list.watch(true);
  // The first pages are answered from the build while it reads the rest.
  const [first]=await Promise.all([list.page({limit:2}),list.page({limit:2})]);
  assert.deepEqual(ids(first),['1@c.us','2@c.us']);
  await list.get();
  const before=fake.calls.length;
  for(let i=0;i<20;i++){clock+=1000;await list.page({limit:2});await list.page({offset:2,limit:2});await list.get({stale:true});}
  assert.equal(fake.calls.length,before);                  // nothing more from WAHA
  let next=0;const seen=[];
  while(next!==null){const page=await list.page({offset:next,limit:3});seen.push(...ids(page));next=page.next;}
  assert.deepEqual(seen,chats.map(chat=>chat.id));
});

test('incoming messages, receipts and sends update the copy in place',async()=>{
  const chats=[{id:'1@c.us',lastMessage:text('a','one',30)},{id:'2@c.us',lastMessage:text('b','two',20)},{id:'3@lid',lastMessage:text('c','three',10)}];
  const fake=waha({chats});
  const clock=timers();
  const list=make(fake,{later:clock.later});
  list.watch(true);
  await list.get();
  const before=fake.calls.length;
  list.observe(message('3@lid','d','hello again',40));
  let page=await list.page({limit:5});
  assert.deepEqual(ids(page),['3@lid','1@c.us','2@c.us']);
  assert.equal(page.chats[0].lastMessage.body,'hello again');
  assert.equal(page.chats[0]._chat.t,40);
  list.sent('2@c.us',{id:'e',body:'our reply',timestamp:50});
  page=await list.page({limit:5});
  assert.deepEqual(ids(page),['2@c.us','3@lid','1@c.us']);
  assert.equal(page.chats[0].lastMessage.fromMe,true);
  list.observe({event:'message.ack',payload:{id:'e',from:'S@c.us',to:'2@c.us',fromMe:true,ack:3,ackName:'READ'}});
  assert.equal((await list.page({limit:1})).chats[0].lastMessage.ackName,'READ');
  list.observe({event:'message.ack',payload:{id:'old',from:'S@c.us',to:'1@c.us',fromMe:true,ack:3}});   // not the last message: ignored
  list.observe(message('status@broadcast','s','status',60));                                             // never listed: ignored
  assert.equal(fake.calls.length,before);
  assert.equal(clock.pending(),0);
});

test('a message for a chat the copy does not know asks WAHA once, shortly after',async()=>{
  const state={chats:[{id:'1@c.us',lastMessage:text('a','one',30)},{id:'2@c.us',lastMessage:text('b','two',20)}]};
  const fake=waha(state);
  const clock=timers();
  const list=make(fake,{later:clock.later});
  list.watch(true);
  await list.get();
  state.chats=[{id:'9@c.us',name:'New customer',lastMessage:text('n','first message',50)},...state.chats];
  for(const id of ['n','n2','n3'])list.observe(message('9@c.us',id,'first message',50));
  assert.equal(clock.pending(),1);                          // one check for all of them
  const before=fake.overviews();
  await clock.run();
  assert.equal(fake.overviews(),before+2);                  // a full page, then the empty end: the whole list
  const page=await list.page({limit:5});
  assert.deepEqual(ids(page),['9@c.us','1@c.us','2@c.us']);
  assert.equal(page.chats[0].name,'New customer');
});

test('a check reads until a page holds nothing new, and keeps the rest',async()=>{
  const state={chats:Array.from({length:9},(_,i)=>({id:i+1+'@c.us',lastMessage:text('m'+i,'x',100-i)}))};
  const fake=waha(state);
  let clock=1000;
  const list=make(fake,{now:()=>clock,checkMs:60000});
  list.watch(true);
  await list.get();
  // Chat 5 got a message nobody saw live (sent from the phone).
  const five=state.chats.splice(4,1)[0];
  state.chats.unshift({...five,lastMessage:text('p','from the phone',200)});
  const before=fake.overviews();
  clock+=61000;
  await list.page({limit:3});                               // answered at once; the check runs behind
  await idle();
  assert.equal(fake.overviews(),before+2);                  // a changed page, then an unchanged one
  const all=await list.get({stale:true});
  assert.deepEqual(ids(all),['5@c.us','1@c.us','2@c.us','3@c.us','4@c.us','6@c.us','7@c.us','8@c.us','9@c.us']);
  assert.equal(all.chats[0].lastMessage.body,'from the phone');
  clock+=30000;await list.page({limit:3});await idle();
  assert.equal(fake.overviews(),before+2);                  // checked under a minute ago
});

test('while nobody listens, the copy is checked before it is answered',async()=>{
  const state={chats:[{id:'1@c.us',lastMessage:text('a','one',30)},{id:'2@c.us',lastMessage:text('b','two',20)}]};
  const fake=waha(state);
  let clock=1000;
  const list=make(fake,{now:()=>clock,ttlMs:15000});
  list.watch(true);
  await list.get();
  list.watch(false);                                        // the last tab closed
  state.chats=[{id:'2@c.us',lastMessage:text('c','while away',90)},state.chats[0]];
  clock+=5000;
  assert.equal((await list.page({limit:5})).chats[0].id,'1@c.us');   // just checked: answered as is
  clock+=20000;
  const page=await list.page({limit:5});                    // waits for the check
  assert.deepEqual(ids(page),['2@c.us','1@c.us']);
  assert.equal(page.chats[0].lastMessage.body,'while away');
  // The connection opens again: one check, and then the copy is trusted.
  state.chats=[{id:'1@c.us',lastMessage:text('d','reconnected',95)},state.chats[0]];
  const before=fake.overviews();
  list.watch(true);
  await idle();
  assert.equal(fake.overviews(),before+1);
  clock+=20000;
  assert.equal((await list.page({limit:5})).chats[0].lastMessage.body,'reconnected');
  assert.equal(fake.overviews(),before+1);
});

test('right after the connection comes back, a request waits for the check that covers the gap',async()=>{
  const state={chats:[{id:'1@c.us',lastMessage:text('a','one',30)},{id:'2@c.us',lastMessage:text('b','two',20)}]};
  const fake=waha(state);
  let clock=1000;
  const list=make(fake,{now:()=>clock,ttlMs:15000});
  list.watch(true);
  await list.get();
  clock+=2000;
  list.watch(false);                                        // WAHA's socket dropped
  state.chats=[{id:'2@c.us',lastMessage:text('c','missed while dropped',90)},state.chats[0]];
  clock+=3000;
  list.watch(true);                                         // back: its check is on its way
  const page=await list.page({limit:5});                    // the copy was checked 5 s ago, before the drop
  assert.equal(page.chats[0].lastMessage.body,'missed while dropped');
});

test('a whole list read by a check drops deleted chats; an empty answer is not believed',async()=>{
  const state={chats:[{id:'1@c.us',lastMessage:text('a','one',30)},{id:'2@c.us',lastMessage:text('b','two',20)}]};
  const fake=waha(state);
  let clock=1000;
  const list=make(fake,{now:()=>clock});
  await list.get();
  state.chats=[];
  clock+=20000;
  assert.deepEqual(ids(await list.page({limit:5})),['1@c.us','2@c.us']);
  state.chats=[{id:'2@c.us',lastMessage:text('b','two',20)}];
  clock+=20000;
  assert.deepEqual(ids(await list.page({limit:5})),['2@c.us']);
});

test('more change than a check reads rebuilds the copy behind it',async()=>{
  const state={chats:Array.from({length:6},(_,i)=>({id:i+1+'@c.us',lastMessage:text('m'+i,'x',100-i)}))};
  const fake=waha(state);
  let clock=1000;
  const list=make(fake,{now:()=>clock,checkScan:3});
  await list.get();
  state.chats=state.chats.map((chat,i)=>({...chat,lastMessage:text('new'+i,'y',300-i)}));
  const before=fake.overviews();
  clock+=20000;
  await list.page({limit:2});
  await idle();
  assert.equal(fake.overviews(),before+1+3);               // the check (3 rows), then a full read (3 + 3 + the end)
  assert.ok((await list.get({stale:true})).chats.every(chat=>chat.lastMessage.body==='y'));
});

test('the copy is rebuilt quietly every few hours',async()=>{
  const state={chats:[{id:'1@c.us',lastMessage:text('a','one',30)},{id:'2@c.us',lastMessage:text('b','two',20)}]};
  const fake=waha(state);
  let clock=1000;
  const list=make(fake,{now:()=>clock,fullMs:3600000});
  list.watch(true);
  await list.get();
  state.chats=[state.chats[0]];                             // chat 2 deleted on the phone
  clock+=3600000;
  assert.deepEqual(ids(await list.page({limit:5})),['1@c.us','2@c.us']);   // answered from the copy
  await idle();
  assert.deepEqual(ids(await list.page({limit:5})),['1@c.us']);
});

test('a live message that arrives during a check is not undone by it',async()=>{
  const state={chats:[{id:'1@c.us',lastMessage:text('a','one',30)},{id:'2@c.us',lastMessage:text('b','two',20)}]};
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const base=waha(state);
  let hold=false;
  const fake={...base,request:async url=>{if(hold && url.includes('/overview'))await gate;return base.request(url);}};
  let clock=1000;
  const list=make(fake,{now:()=>clock});
  list.watch(true);
  await list.get();
  hold=true;
  list.watch(false);list.watch(true);                       // a reconnect starts a check
  list.observe(message('2@c.us','live','arrived during the check',99));
  release();
  await idle();
  const page=await list.page({limit:5});
  assert.equal(page.chats[0].id,'2@c.us');
  assert.equal(page.chats[0].lastMessage.body,'arrived during the check');
});

test('pages from the copy skip what the browser would not show and continue where they stopped',async()=>{
  const chats=[
    {id:'1@c.us',lastMessage:text('a','one')},
    {id:'2@c.us',lastMessage:notice},                    // notice-only: not sent
    {id:'3@c.us',lastMessage:notice},                    // notice-only
    {id:'status@broadcast',lastMessage:text('s','x')},   // never listed: not sent
    {id:'5@lid',lastMessage:notice},                     // a real message behind the notice
    {id:'6@c.us',lastMessage:text('b','six')},
    {id:'7@c.us',lastMessage:notice},                    // unreadable: kept
    {id:'8@c.us',lastMessage:text('c','eight')}
  ];
  const fake=waha({chats},{'2@c.us':[notice],'3@c.us':[notice],'5@lid':[notice,text('d','five')]});
  const list=make(fake);
  await list.get();
  const first=await list.page({offset:0,limit:2});
  assert.deepEqual(ids(first),['1@c.us','5@lid']);
  assert.deepEqual(Object.keys(first.recent),['5@lid']);
  assert.equal(first.next,5);
  const second=await list.page({offset:first.next,limit:2});
  assert.deepEqual(ids(second),['6@c.us','7@c.us']);
  const last=await list.page({offset:second.next,limit:2});
  assert.deepEqual(ids(last),['8@c.us']);
  assert.equal(last.next,null);
  assert.equal((await list.page({offset:100,limit:2})).next,null);
});

// A fake WAHA whose overview answers wait, from the given offset on, until released.
function held(fake,from){
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const request=async url=>{
    const {pathname,searchParams}=new URL(url);
    if(pathname.endsWith('/chats/overview') && Number(searchParams.get('offset'))>=from)await gate;
    return fake.request(url);
  };
  return {...fake,request,release};
}

test('while the copy is built, pages come from what the build has read: WAHA is read once',async()=>{
  const chats=Array.from({length:8},(_,i)=>({id:i+1+'@c.us',lastMessage:text('m'+i,'hi '+i,100-i)}));
  const fake=held(waha({chats}),3);                         // the first batch answers; the rest wait
  const list=make(fake);
  // Several admins and tabs open the cold number at the same moment.
  const firsts=await Promise.all([1,2,3].map(()=>list.page({limit:2})));
  for(const first of firsts){assert.deepEqual(ids(first),['1@c.us','2@c.us']);assert.equal(first.next,2);}
  assert.equal(fake.overviews(),1);                         // one first batch for all three (the second is held)
  // A page past what has been read waits for the build, and asks WAHA nothing itself.
  let later=null;
  const waiting=Promise.all([list.page({offset:2,limit:3}),list.page({offset:2,limit:3})]).then(pages=>{later=pages;});
  await idle();
  assert.equal(later,null);
  assert.equal(fake.calls.length,1);
  fake.release();
  await waiting;
  for(const page of later){assert.deepEqual(ids(page),['3@c.us','4@c.us','5@c.us']);assert.equal(page.next,5);}
  let next=5;const rest=[];
  while(next!==null){const page=await list.page({offset:next,limit:2});rest.push(...ids(page));next=page.next;}
  assert.deepEqual(rest,['6@c.us','7@c.us','8@c.us']);
  await list.get();
  assert.equal(fake.overviews(),3);                         // 3 + 3 + 2 rows: one pass, whoever asked
});

test('while the copy is built, a page holds `limit` shown chats and looks at no more than `scanLimit` rows',async()=>{
  const chats=[
    {id:'1@c.us',lastMessage:text('a','one')},
    {id:'2@c.us',lastMessage:notice},                    // notice-only: not sent
    {id:'3@c.us',lastMessage:notice},
    {id:'status@broadcast',lastMessage:text('s','x')},
    {id:'5@lid',lastMessage:notice},                     // a real message behind the notice
    {id:'6@c.us',lastMessage:text('b','six')},
    {id:'7@c.us',lastMessage:text('c','seven')}
  ];
  const fake=held(waha({chats},{'2@c.us':[notice],'3@c.us':[notice],'5@lid':[notice,text('d','five')]}),6);
  const list=make(fake);
  const first=await list.page({offset:0,limit:2});          // needs the second batch for its second chat
  assert.deepEqual(ids(first),['1@c.us','5@lid']);
  assert.deepEqual(Object.keys(first.recent),['5@lid']);
  assert.equal(first.next,5);
  fake.release();
  const many=Array.from({length:9},(_,i)=>({id:i+1+'@c.us',lastMessage:notice}));
  const fake2=held(waha({chats:many},Object.fromEntries(many.map(chat=>[chat.id,[notice]]))),6);
  const capped=await make(fake2,{scanLimit:4}).page({limit:2});
  assert.deepEqual(capped.chats,[]);                        // a stretch of notice-only chats: a short page
  assert.equal(capped.next,4);                              // and where to go on
  fake2.release();
});

test('a chat that moves while WAHA is read is kept once',async()=>{
  const state={chats:Array.from({length:5},(_,i)=>({id:i+1+'@c.us',lastMessage:text('m'+i,'x',100-i)}))};
  const base=waha(state);
  // After the first batch, a new chat arrives on top: every row moves down one.
  const fake={...base,request:async url=>{
    const answer=await base.request(url);
    if(url.includes('/overview') && url.includes('offset=0'))state.chats=[{id:'9@c.us',lastMessage:text('n','new',200)},...state.chats];
    return answer;
  }};
  const all=await make(fake).get();
  assert.deepEqual(ids(all),['1@c.us','2@c.us','3@c.us','4@c.us','5@c.us']);   // chat 3 came twice
});

test('requests waiting on a build are told when it fails or its number changes',async()=>{
  const state={chats:Array.from({length:6},(_,i)=>({id:i+1+'@c.us',lastMessage:text('m'+i,'x',100-i)}))};
  const fake=held(waha(state),3);
  const list=make(fake);
  await list.page({limit:2,account:'111'});
  const waiting=list.page({offset:3,limit:2,account:'111'});
  state.fail=true;
  fake.release();
  await assert.rejects(waiting,/HTTP 503/);
  state.fail=false;
  const fake2=held(waha(state),3);
  const list2=make(fake2);
  await list2.page({limit:2,account:'111'});
  const stuck=list2.page({offset:3,limit:2,account:'111'});
  await idle();                                             // it is waiting on the build
  list2.reset();                                           // the number was removed: let go at once
  await assert.rejects(stuck,/number changed/);
  fake2.release();
});

test('a notice-only chat is read once while its latest row stays the same',async()=>{
  const state={chats:[{id:'1@c.us',lastMessage:{id:'n1',type:'e2e_notification'}},{id:'2@c.us',lastMessage:text('a','hi')}]};
  const fake=waha(state,{'1@c.us':[notice]});
  let clock=1000;
  const list=make(fake,{now:()=>clock});
  await list.get();
  clock+=20000;await list.page({limit:5});
  assert.equal(fake.count('/chats/1%40c.us/messages'),1);   // checks reuse the answer
  state.chats[0]={id:'1@c.us',lastMessage:{id:'n2',type:'notification_template'}};
  clock+=20000;await list.page({limit:5});
  assert.equal(fake.count('/chats/1%40c.us/messages'),2);   // a new latest row: read again
  list.reset();
  await list.get();
  assert.equal(fake.count('/chats/1%40c.us/messages'),3);   // a reset forgets it
});

test('a list built for one account is never answered for another',async()=>{
  const state={chats:[{id:'1@c.us',lastMessage:text('a','first phone')},{id:'11@lid',lastMessage:text('b','x')}]};
  let phone=923001111111;
  const fake=waha(state);
  const list=make(fake,{lidPhone:async()=>phone});
  list.watch(true);
  const first=await list.get({account:'111',phones:true});
  assert.equal(first.chats[0].lastMessage.body,'first phone');
  assert.deepEqual(first.phones,{'11':'923001111111'});
  // The same session name is paired to a different phone.
  state.chats=[{id:'2@c.us',lastMessage:text('c','second phone')},{id:'11@lid',lastMessage:text('d','y')}];phone=923002222222;
  for(const stale of [false,true]){
    const second=await list.get({account:'222',stale,phones:true});
    assert.deepEqual(ids(second),['2@c.us','11@lid']);
    assert.deepEqual(second.phones,{'11':'923002222222'});   // not the first account's answer
  }
  assert.deepEqual(ids(await list.page({limit:5,account:'222'})),['2@c.us','11@lid']);
  // A build still running for the old account is not kept for the new one.
  const slow=list.get({account:'111'}).catch(()=>null);
  const other=await list.get({account:'222',stale:true});
  await slow;
  assert.deepEqual(ids(other),['2@c.us','11@lid']);
  assert.deepEqual(ids(await list.get({account:'222',stale:true})),['2@c.us','11@lid']);
  // reset() (the number removed) drops the copy.
  state.chats=[{id:'3@c.us',lastMessage:text('e','after reset')}];
  list.reset();
  assert.deepEqual(ids(await list.get({account:'222',stale:true})),['3@c.us']);
});

test('linked IDs are looked up by the build and the checks, never by a request',async()=>{
  const asked=[];
  let clock=1000;
  const state={chats:[{id:'11@lid',lastMessage:text('a','x')},{id:'22@lid',lastMessage:text('b','y')},{id:'5@c.us',lastMessage:text('c','z')},
    {id:'33@lid',lastMessage:text('d','w')}]};
  const fake=waha(state);
  const list=make(fake,{now:()=>clock,lidPhone:async id=>{asked.push(id);return id==='22@lid'?null:Number('9230012345'+id.slice(0,2));}});
  list.watch(true);
  // The first page already carries its phones: the build looked them up with its batch.
  const first=await list.page({limit:2,phones:true});
  assert.deepEqual(first.phones,{'11':'923001234511'});
  await list.get();
  assert.deepEqual(asked.sort(),['11@lid','22@lid','33@lid']);
  for(let i=0;i<5;i++){
    assert.deepEqual((await list.get({phones:true,stale:true})).phones,{'11':'923001234511','33':'923001234533'});
    assert.deepEqual((await list.page({offset:2,limit:5,phones:true})).phones,{'33':'923001234533'});
    assert.equal((await list.page({limit:5})).phones,undefined);
  }
  assert.equal(asked.length,3);                             // requests ask WAHA nothing
  // A check asks again for one WAHA could not resolve, but not within 10 minutes.
  clock+=61000;await list.page({limit:2});await idle();
  assert.equal(asked.length,3);
  clock+=10*60000;await list.page({limit:2});await idle();
  assert.deepEqual(asked.slice(3),['22@lid']);
  // A new chat known only by a linked ID is looked up by the check that finds it.
  state.chats=[{id:'44@lid',lastMessage:text('e','new',50)},...state.chats];
  clock+=61000;await list.page({limit:2});await idle();
  assert.deepEqual(asked.slice(4),['44@lid']);
  assert.equal((await list.page({limit:1,phones:true})).phones['44'],'923001234544');
});

test('a linked-ID lookup still under way for the old phone is not kept for the new one',async()=>{
  const state={chats:[{id:'11@lid',lastMessage:text('a','x')}]};
  let answer;
  const pending=new Promise(resolve=>{answer=resolve;});
  let calls=0;
  const list=make(waha(state),{lidPhone:()=>++calls===1?pending:Promise.resolve(923002222222)});
  const old=list.get({account:'111',phones:true}).catch(()=>null);
  await idle();                                             // the first lookup is waiting
  const current=await list.get({account:'222',phones:true});
  assert.deepEqual(current.phones,{'11':'923002222222'});
  answer(923001111111);                                     // the old phone's answer arrives late
  await old;await idle();
  assert.deepEqual((await list.get({account:'222',phones:true,stale:true})).phones,{'11':'923002222222'});
});

test('a failed build is an error, and the next request tries again',async()=>{
  const state={chats:[{id:'1@c.us',lastMessage:text('a','hi')}],fail:true};
  const list=make(waha(state));
  await assert.rejects(list.get());
  state.fail=false;
  assert.equal((await list.get()).chats.length,1);
  // WAHA unreachable for a check: what is known is answered.
  state.fail=true;
  assert.equal((await list.get()).chats.length,1);
});

test('a chat pinned in WhatsApp itself is kept on the row, and a check notices a pin made on the phone',async()=>{
  assert.deepEqual(slimChat({id:'1@c.us',_chat:{t:5,pin:1765000000,unreadCount:3,archive:false}})._chat,{t:5,pin:1765000000});
  assert.deepEqual(slimChat({id:'1@c.us',_chat:{t:5,pinned:true}})._chat,{t:5,pinned:true});
  assert.deepEqual([phonePin({_chat:{pin:1765000000}}),phonePin({_chat:{pinned:true}}),phonePin({_chat:{pin:0}}),phonePin({})],[1765000000,1,0,0]);
  // Pinned on the phone with no new message: the next check takes the pin.
  const state={chats:[{id:'1@c.us',lastMessage:text('a','one',30),_chat:{t:30}},{id:'2@c.us',lastMessage:text('b','two',20),_chat:{t:20}}]};
  let clock=1000;
  const list=make(waha(state),{now:()=>clock});
  await list.get();
  state.chats=[state.chats[0],{...state.chats[1],_chat:{t:20,pin:1765000000}}];
  clock+=70000;
  await list.page({limit:5});
  await idle();
  const rows=(await list.get({stale:true})).chats;
  assert.equal(phonePin(rows.find(chat=>chat.id==='2@c.us')),1765000000);
  assert.equal(phonePin(rows.find(chat=>chat.id==='1@c.us')),0);
});

test('the groups for the Forward dialog: every listed group, newest first, not notice-only ones',async()=>{
  const chats=[
    {id:'1@c.us',lastMessage:text('a','hi',50)},
    {id:'120363001@g.us',name:' Sales team ',lastMessage:text('b','go',40)},
    {id:'120363002@g.us',lastMessage:notice,_chat:{t:30,name:'Old crew'}},   // a real message behind a notice
    {id:'120363003@g.us',name:'Empty',lastMessage:notice},                 // notice-only: not offered
    {id:'923001-1600000000@g.us',name:'Legacy',lastMessage:text('c','x',10)}];
  const list=make(waha({chats},{'120363002@g.us':[notice,text('d','team')],'120363003@g.us':[notice]}));
  assert.deepEqual(await list.groups(),[{id:'120363001@g.us',name:'Sales team'},{id:'120363002@g.us',name:'Old crew'},{id:'923001-1600000000@g.us',name:'Legacy'}]);
});

test('the first page carries the chats pinned on the phone, however far down they are',async()=>{
  const chats=Array.from({length:8},(_,i)=>({id:i+1+'@c.us',lastMessage:text('m'+i,'x',100-i),_chat:{t:100-i}}));
  chats[6]._chat.pin=1765000000;                     // far down the list, pinned on the phone
  chats[1]._chat.pin=1765000001;                     // on the first page already: not repeated
  chats[7]={id:'120363@g.us',lastMessage:notice,_chat:{t:1,pin:1765000002}};   // notice-only: not offered
  const list=make(waha({chats},{'120363@g.us':[notice]}));
  await list.get();
  const first=await list.page({limit:3});
  assert.deepEqual(first.chats.map(c=>c.id),['1@c.us','2@c.us','3@c.us']);
  assert.deepEqual(first.pinnedChats.map(c=>c.id),['7@c.us']);
  assert.equal((await list.page({offset:first.next,limit:3})).pinnedChats,undefined);
});
