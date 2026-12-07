import assert from 'node:assert/strict';
import test from 'node:test';
import {profilePhotos} from '../src/profile-photos.js';

function source(answers={}){
  const asked=[];
  return {asked,lookup:async id=>{
    asked.push(id);
    const answer=answers[id];
    if(answer instanceof Error)throw answer;
    return answer===undefined?null:answer;
  }};
}

test('a photo is asked of WAHA once per contact while it is remembered, whoever asks',async()=>{
  let clock=1000;
  const waha=source({'1@c.us':'https://pps.whatsapp.net/one'});
  const photos=profilePhotos({lookup:waha.lookup,ttlMs:300000,now:()=>clock});
  // Several admins and tabs at the same moment share one lookup.
  const together=await Promise.all([1,2,3].map(()=>photos.get('1@c.us','111')));
  assert.deepEqual(together,Array(3).fill('https://pps.whatsapp.net/one'));
  assert.deepEqual(waha.asked,['1@c.us']);
  for(let i=0;i<10;i++){clock+=20000;assert.equal(await photos.get('1@c.us','111'),'https://pps.whatsapp.net/one');}
  assert.equal(waha.asked.length,1);
  // "No photo" is remembered too.
  assert.equal(await photos.get('2@c.us','111'),null);
  assert.equal(await photos.get('2@c.us','111'),null);
  assert.deepEqual(waha.asked,['1@c.us','2@c.us']);
  // After its time, it is asked again.
  clock+=300000;
  await photos.get('1@c.us','111');
  assert.deepEqual(waha.asked,['1@c.us','2@c.us','1@c.us']);
});

test('a failed lookup is an error and is not remembered',async()=>{
  const answers={'3@c.us':Error('WAHA down')};
  const waha=source(answers);
  const photos=profilePhotos({lookup:waha.lookup});
  await assert.rejects(photos.get('3@c.us','111'),/WAHA down/);
  answers['3@c.us']='https://pps.whatsapp.net/three';
  assert.equal(await photos.get('3@c.us','111'),'https://pps.whatsapp.net/three');
  assert.equal(waha.asked.length,2);
});

test('photos kept for one phone are never answered for another',async()=>{
  const answers={'1@c.us':'https://pps.whatsapp.net/first-phone'};
  const waha=source(answers);
  const photos=profilePhotos({lookup:waha.lookup});
  assert.equal(await photos.get('1@c.us','111'),'https://pps.whatsapp.net/first-phone');
  // The same session name is paired to a different phone.
  answers['1@c.us']='https://pps.whatsapp.net/second-phone';
  assert.equal(await photos.get('1@c.us','222'),'https://pps.whatsapp.net/second-phone');
  assert.equal(waha.asked.length,2);
  // reset() (the number removed, or a session status change) forgets everything.
  photos.reset();
  assert.equal(photos.size,0);
  await photos.get('1@c.us','222');
  assert.equal(waha.asked.length,3);
});

test('a lookup still under way for the old phone is not kept for the new one',async()=>{
  let answer;
  const pending=new Promise(resolve=>{answer=resolve;});
  let calls=0;
  const photos=profilePhotos({lookup:()=>++calls===1?pending:Promise.resolve('https://pps.whatsapp.net/new')});
  const old=photos.get('1@c.us','111');
  assert.equal(await photos.get('1@c.us','222'),'https://pps.whatsapp.net/new');
  answer('https://pps.whatsapp.net/old');
  await old;
  assert.equal(await photos.get('1@c.us','222'),'https://pps.whatsapp.net/new');
  assert.equal(calls,2);
});

test('only so many contacts are held: the oldest answer goes first',async()=>{
  const waha=source();
  const photos=profilePhotos({lookup:waha.lookup,max:3});
  for(const id of ['1','2','3','4'])await photos.get(id+'@c.us','111');
  assert.equal(photos.size,3);
  await photos.get('4@c.us','111');
  assert.equal(waha.asked.length,4);                        // still remembered
  await photos.get('1@c.us','111');
  assert.equal(waha.asked.length,5);                        // dropped: asked again
});
