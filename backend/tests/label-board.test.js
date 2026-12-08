import assert from 'node:assert/strict';
import test from 'node:test';
import {labelBoard,boardView} from '../src/label-board.js';

function waha(labels,chats){
  const asked=[];
  return {asked,read:async path=>{
    asked.push(path);
    if(path==='/labels')return labels;
    const id=/^\/labels\/([^/]+)\/chats$/.exec(path)?.[1];
    const rows=chats[id];
    if(rows instanceof Error)throw rows;
    return rows??[];
  }};
}
const LABELS=[{id:'1',name:'Hot',color:3,colorHex:'#ff0000'},{id:2,name:'Cold',color:1},
  {id:'9',name:'Unread',type:1},{id:'8',name:'Old',isActive:false}];

test('one copy is shared: WAHA is asked once per label while it is kept, whoever asks',async()=>{
  let clock=1000;
  const source=waha(LABELS,{1:[{id:'923001@c.us'},{id:{_serialized:'923002@s.whatsapp.net'}},'120363@g.us'],2:[{id:'923001@c.us'}]});
  const board=labelBoard({read:source.read,now:()=>clock,ttlMs:30000});
  const [a,b]=await Promise.all([board.get('111'),board.get('111')]);
  assert.deepEqual(a,b);
  assert.deepEqual(source.asked.sort(),['/labels','/labels/1/chats','/labels/2/chats']);
  // WhatsApp's own filters and inactive labels are not columns; groups are not members.
  assert.deepEqual(a.labels.map(l=>[l.id,l.name,l.total,l.members]),[
    ['1','Hot',2,[{phone:'923001'},{phone:'923002'}]],['2','Cold',1,[{phone:'923001'}]]]);
  assert.equal(a.labels[0].colorHex,'#ff0000');
  clock+=29000;await board.get('111');
  assert.equal(source.asked.length,3);
  clock+=2000;await board.get('111');await board.idle();
  assert.equal(source.asked.length,6);
  // A change made through Whatix is read again (in the background).
  board.stale();await board.get('111');await board.idle();
  assert.equal(source.asked.length,9);
});

test('linked IDs: known ones cost nothing, others are looked up once and merged with the phone',async()=>{
  let clock=0;const looked=[];
  const source=waha([{id:'1',name:'Hot'}],{1:[{id:'923001@c.us'},{id:'555@lid'},{id:'666@lid'},{id:'777@lid'}]});
  const board=labelBoard({read:source.read,now:()=>clock,ttlMs:1000,
    knownPhone:lid=>lid==='555'?'923001':null,
    lidPhone:async lid=>{looked.push(lid);return lid==='666'?923009:null;}});
  const first=await board.get('111');
  assert.deepEqual(looked.sort(),['666','777']);
  // 555 is the same customer as 923001: one member. 777 stays a linked ID.
  assert.deepEqual(first.labels[0].members,[{phone:'923001'},{phone:'923009'},{lid:'777'}]);
  assert.equal(first.labels[0].total,3);
  clock+=2000;await board.get('111');await board.idle();
  assert.deepEqual(looked.sort(),['666','777']);        // remembered, and the miss is not asked again yet
  clock+=10*60*1000;await board.get('111');await board.idle();
  assert.deepEqual(looked.sort(),['666','777','777']);  // the miss is retried after 10 minutes
});

test('a label that cannot be read is marked, and the others still show',async()=>{
  const source=waha([{id:'1',name:'Hot'},{id:'2',name:'Cold'}],{1:Error('WAHA down'),2:[{id:'923001@c.us'}]});
  const {labels}=await labelBoard({read:source.read}).get('111');
  assert.deepEqual(labels.map(l=>[l.id,l.failed,l.members.length]),[['1',true,0],['2',false,1]]);
});

test('a copy read for one phone is never answered for another, and linked IDs are forgotten with the phone',async()=>{
  const chats={1:[{id:'555@lid'}]};const looked=[];
  const source=waha([{id:'1',name:'Hot'}],chats);
  const board=labelBoard({read:source.read,lidPhone:async lid=>{looked.push(lid);return '923001';}});
  const labelReads=()=>source.asked.filter(path=>path.startsWith('/labels')).length;
  await board.get('111');
  assert.deepEqual([labelReads(),looked.length],[2,1]);
  // A status event (stale) reads the labels again but keeps what is known about linked IDs.
  board.stale();
  assert.deepEqual((await board.get('111')).labels[0].members,[{phone:'923001'}]);
  await board.idle();
  assert.deepEqual((await board.get('111')).labels[0].members,[{phone:'923001'}]);
  assert.deepEqual([labelReads(),looked.length],[4,1]);
  assert.deepEqual([board.idsOf('923001'),board.idsOf('923002')],[['555@lid'],[]]);
  // Another phone on the session: read again, and nothing learnt for the old one is kept.
  await board.get('222');
  assert.deepEqual([labelReads(),looked.length],[6,2]);
  board.reset();
  assert.deepEqual(board.idsOf('923001'),[]);
  await board.get('222');
  assert.equal(looked.length,3);
});

test('linked IDs are resolved from the whole WAHA list before any is asked one by one',async()=>{
  const looked=[],asked=[];
  const known=[{lid:'555@lid',pn:'923001234501@c.us'},{lid:'556:2@lid',pn:'923001234502@s.whatsapp.net'},{lid:'999@lid',pn:'923009999999@c.us'},{lid:'557@lid',pn:null}];
  const read=async path=>{
    asked.push(path);
    if(path==='/labels')return [{id:'1',name:'Hot'}];
    if(path.startsWith('/lids?'))return known;
    return [{id:'555@lid'},{id:'556@lid'},{id:'557@lid'},{id:'923001234501@c.us'}];
  };
  let clock=0;
  const board=labelBoard({read,now:()=>clock,lidPhone:async lid=>{looked.push(lid);return null;}});
  const {labels}=await board.get('111');
  // 555 is the same customer as the phone chat; 556 came from the list; only 557 was asked for.
  assert.deepEqual(labels[0].members,[{phone:'923001234501'},{phone:'923001234502'},{lid:'557'}]);
  assert.deepEqual(looked,['557']);
  assert.deepEqual(board.idsOf('923009999999'),[]);          // not on this board: not kept
  // The list is not read again within a minute, and a WAHA without it changes nothing.
  clock=31000;await board.get('111');await board.idle();
  assert.equal(asked.filter(path=>path.startsWith('/lids?')).length,1);
  const plain=labelBoard({read:async path=>{if(path.startsWith('/lids?'))throw Error('404');return path==='/labels'?[{id:'1',name:'Hot'}]:[{id:'555@lid'}];},lidPhone:async()=>'923001234509'});
  assert.deepEqual((await plain.get('111')).labels[0].members,[{phone:'923001234509'}]);
});

test('members are bounded, with the full count kept',async()=>{
  const source=waha([{id:'1',name:'Hot'}],{1:Array.from({length:50},(_,i)=>({id:(923000+i)+'@c.us'}))});
  const {labels}=await labelBoard({read:source.read,maxMembers:10}).get('111');
  assert.equal(labels[0].members.length,10);
  assert.equal(labels[0].total,50);
});

test('a regular user sees only their labels and their own customers',async()=>{
  const source=waha([{id:'1',name:'Hot'},{id:'2',name:'Cold'}],{1:[{id:'923001@c.us'},{id:'923002@c.us'},{id:'777@lid'}],2:[{id:'923001@c.us'}]});
  const copy=await labelBoard({read:source.read}).get('111');
  assert.equal(boardView(copy).labels.length,2);
  assert.equal(boardView(copy).labels[0].members.length,3);
  const mine=boardView(copy,{labels:['1'],numbers:new Set(['923002'])});
  assert.deepEqual(mine.labels.map(l=>[l.id,l.total,l.members]),[['1',3,[{phone:'923002'}]]]);
  // Every label of the number (labels: null), still only their own customers.
  const all=boardView(copy,{labels:null,numbers:new Set(['923001'])});
  assert.deepEqual(all.labels.map(l=>l.members),[[{phone:'923001'}],[{phone:'923001'}]]);
  // The shared copy itself is untouched.
  assert.equal(copy.labels[0].members.length,3);
});

test('each member carries when their chat was last active, and a regular user only gets their own',async()=>{
  const source=waha([{id:'1',name:'Hot'}],{1:[{id:'923001@c.us'},{id:'923002@c.us'},{id:'777@lid'}]});
  const copy=await labelBoard({read:source.read}).get('111');
  const times={923001:1700000100,923003:1700000300},seen={phone:phone=>times[phone]??null,chat:id=>id==='777@lid'?1700000777:null};
  const admin=boardView(copy,undefined,{seen,clients:['923001','923003','923004'],version:7});
  assert.deepEqual(admin.labels[0].members,[{phone:'923001',at:1700000100},{phone:'923002'},{lid:'777',at:1700000777}]);
  assert.deepEqual(admin.clientActivity,{923001:1700000100,923003:1700000300});
  assert.equal(admin.stamp,copy.at+'|'+copy.rev+'|7');
  const user=boardView(copy,{labels:null,numbers:new Set(['923001'])},{seen,clients:['923001'],version:7});
  assert.deepEqual(user.labels[0].members,[{phone:'923001',at:1700000100}]);
  assert.deepEqual(user.clientActivity,{923001:1700000100});
  // Without activity asked for, the answer is as before.
  assert.equal(boardView(copy).stamp,undefined);
});

test('a confirmed move shows at once, while WhatsApp\'s label lists still lag, until they agree',async()=>{
  let clock=0;
  const chats={1:[{id:'923001@c.us'},{id:'923002@c.us'}],2:[]};
  const source=waha(LABELS,chats);
  const board=labelBoard({read:source.read,now:()=>clock,ttlMs:30000});
  const members=async()=>(await board.get('111')).labels.map(l=>l.id+':'+l.members.map(m=>m.phone).join(','));
  // WhatsApp read again (in the background), then the answer.
  const reread=async()=>{board.stale();await board.get('111');await board.idle();};
  assert.deepEqual(await members(),['1:923001,923002','2:']);
  // Moved from Hot to Cold; WhatsApp still lists the customer under Hot.
  board.applied('923001@c.us',['2'],['1']);
  assert.deepEqual(await members(),['1:923002','2:923001']);
  await reread();assert.deepEqual(await members(),['1:923002','2:923001']);
  assert.deepEqual((await board.get('111')).labels.map(l=>l.total),[1,1]);
  // WhatsApp catches up: its own lists say the same, nothing is laid over any more.
  chats[1]=[{id:'923002@c.us'}];chats[2]=[{id:'923001@c.us'}];
  await reread();assert.deepEqual(await members(),['1:923002','2:923001']);
  chats[2]=[];await reread();
  assert.deepEqual(await members(),['1:923002','2:'],'once settled, WhatsApp\'s word stands');
  // One WhatsApp never agrees with: shown for two minutes at most, then WhatsApp's word stands.
  board.applied('923002@c.us',['2'],['1']);await reread();
  assert.deepEqual(await members(),['1:','2:923002']);
  clock+=2*60000;await reread();
  assert.deepEqual(await members(),['1:923002','2:']);
  // Forgotten with everything else when the number is re-paired.
  board.applied('923002@c.us',['2'],['1']);board.reset();
  assert.deepEqual(await members(),['1:923002','2:']);
  board.applied('not a chat',['2'],[]);   // ignored
});

test('after the first read nobody waits for WhatsApp: an old or stale copy is answered at once and read again behind it',async()=>{
  let clock=0,slow=null;
  const chats={1:[{id:'923001@c.us'}]};
  const read=async path=>{
    if(slow)await slow;
    if(path==='/labels')return [{id:'1',name:'Hot'}];
    return chats[/^\/labels\/([^/]+)\/chats$/.exec(path)[1]]??[];
  };
  const board=labelBoard({read,now:()=>clock,ttlMs:30000});
  const first=await board.get('111');
  assert.equal(first.settling,false);
  // WhatsApp now takes ages: the answer does not wait for it, and says a newer read is coming.
  let release;slow=new Promise(done=>{release=done;});
  chats[1]=[{id:'923001@c.us'},{id:'923002@c.us'}];
  clock+=31000;
  const quick=await Promise.race([board.get('111'),new Promise(done=>setTimeout(()=>done('waited'),200))]);
  assert.notEqual(quick,'waited');
  assert.deepEqual([quick.labels[0].members.length,quick.settling],[1,true]);
  board.stale();await board.get('111');                       // no second read while one is under way
  release();await board.idle();
  const fresh=await board.get('111');
  assert.deepEqual([fresh.labels[0].members.length,fresh.at>first.at],[2,true]);
  // stale() during that read: read once more, again behind the answer.
  assert.equal(fresh.settling,true);
  await board.idle();
  assert.equal((await board.get('111')).settling,false);
  // A failing WhatsApp keeps the last copy on screen.
  slow=Promise.reject(Error('WAHA down'));slow.catch(()=>{});clock+=31000;
  await board.get('111');await board.idle();
  assert.equal((await board.get('111')).labels[0].members.length,2);
});

test('linked IDs that are slow to look up do not hold the answer: they are resolved behind it',async()=>{
  let finish;const lookup=new Promise(done=>{finish=done;});
  const read=async path=>path==='/labels'?[{id:'1',name:'Hot'}]:path.startsWith('/lids')?[]:[{id:'923001@c.us'},{id:'555@lid'}];
  const board=labelBoard({read,lookupBudgetMs:50,lidPhone:async()=>{await lookup;return '923005';}});
  const started=Date.now();
  const first=await board.get('111');
  assert.ok(Date.now()-started<1000);
  assert.deepEqual([first.labels[0].members,first.settling],[[{phone:'923001'},{lid:'555'}],true]);
  finish();await board.idle();
  const later=await board.get('111');
  assert.deepEqual([later.labels[0].members,later.settling],[[{phone:'923001'},{phone:'923005'}],false]);
  assert.notEqual(later.rev,first.rev);                       // the browser's stamp changes with it
});
