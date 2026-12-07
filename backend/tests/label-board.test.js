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
  assert.equal(a,b);
  assert.deepEqual(source.asked.sort(),['/labels','/labels/1/chats','/labels/2/chats']);
  // WhatsApp's own filters and inactive labels are not columns; groups are not members.
  assert.deepEqual(a.labels.map(l=>[l.id,l.name,l.total,l.members]),[
    ['1','Hot',2,[{phone:'923001'},{phone:'923002'}]],['2','Cold',1,[{phone:'923001'}]]]);
  assert.equal(a.labels[0].colorHex,'#ff0000');
  clock+=29000;await board.get('111');
  assert.equal(source.asked.length,3);
  clock+=2000;await board.get('111');
  assert.equal(source.asked.length,6);
  // A change made through Whatix is read at once.
  board.stale();await board.get('111');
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
  clock+=2000;await board.get('111');
  assert.deepEqual(looked.sort(),['666','777']);        // remembered, and the miss is not asked again yet
  clock+=10*60*1000;await board.get('111');
  assert.deepEqual(looked.sort(),['666','777','777']);  // the miss is retried after 10 minutes
});

test('a label that cannot be read is marked, and the others still show',async()=>{
  const source=waha([{id:'1',name:'Hot'},{id:'2',name:'Cold'}],{1:Error('WAHA down'),2:[{id:'923001@c.us'}]});
  const {labels}=await labelBoard({read:source.read}).get('111');
  assert.deepEqual(labels.map(l=>[l.id,l.failed,l.members.length]),[['1',true,0],['2',false,1]]);
});

test('a copy read for one phone is never answered for another, and reset forgets linked IDs',async()=>{
  const chats={1:[{id:'555@lid'}]};const looked=[];
  const source=waha([{id:'1',name:'Hot'}],chats);
  const board=labelBoard({read:source.read,lidPhone:async lid=>{looked.push(lid);return '923001';}});
  await board.get('111');
  await board.get('222');
  assert.equal(source.asked.length,4);
  assert.equal(looked.length,1);
  assert.deepEqual([board.idsOf('923001'),board.idsOf('923002')],[['555@lid'],[]]);
  board.reset();
  assert.deepEqual(board.idsOf('923001'),[]);
  await board.get('222');
  assert.equal(looked.length,2);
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
