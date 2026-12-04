import assert from 'node:assert/strict';
import test from 'node:test';
import {recipientHistory,recipientKey} from '../src/recipient-history.js';

const json=body=>new Response(JSON.stringify(body),{headers:{'Content-Type':'application/json'}});

test('recipients who never wrote to the number are found without probing chats that do not exist', async()=>{
  const chats=[
    {id:'923000000001@c.us',lastMessage:{fromMe:false,body:'Hi'}},                 // wrote last
    {id:'923000000002@c.us',lastMessage:{fromMe:true,body:'Offer'}},               // wrote earlier (see below)
    {id:'923000000003@c.us',lastMessage:{fromMe:true,body:'Offer'}},               // never wrote
    {id:'555@lid',lastMessage:{fromMe:true}},                                      // linked ID of 923000000004, wrote earlier
    {id:'923000000005@c.us',lastMessage:{fromMe:false,_data:{type:'e2e_notification'}}}, // only a system notice
  ];
  const asked=[];
  const request=async url=>{
    const path=decodeURIComponent(new URL(url).pathname);
    asked.push(path);
    assert.match(url,/filter\.fromMe=false/);
    if(path.includes('923000000002@c.us'))return json([{fromMe:true},{fromMe:false,body:'Interested'}]);
    if(path.includes('555@lid'))return json([{fromMe:false,body:'Yes'}]);
    if(path.includes('923000000005@c.us'))return json([{fromMe:false,_data:{type:'e2e_notification'}}]);
    return json([]);
  };
  const history=recipientHistory({base:'http://waha',session:'MAIN',headers:()=>({}),request,
    chats:{get:async({phones,account})=>{assert.equal(phones,true);assert.equal(account,'923009999999');return {chats,phones:{555:'923000000004'}};}}});

  const recipients=['923000000001','923000000002','923000000003','923000000004','923000000005','923000000006'];
  const result=await history.check(recipients,'923009999999');
  assert.deepEqual(result,{checked:6,neverMessaged:['923000000003','923000000005','923000000006'],unknown:[]});
  // The one with no chat at all (…006) was never asked for: that would create an empty chat in WEBJS.
  assert.ok(!asked.some(path=>path.includes('923000000006')));
  // The one whose last message is from the customer needed no request either.
  assert.ok(!asked.some(path=>path.includes('923000000001')));

  // Those found to have written are remembered.
  asked.length=0;
  await history.check(['923000000002','923000000004'],'923009999999');
  assert.deepEqual(asked,[]);
});

test('a chat that cannot be read is reported as unknown, not as never messaged', async()=>{
  const history=recipientHistory({base:'http://waha',session:'MAIN',headers:()=>({}),
    request:async()=>new Response('',{status:500}),
    chats:{get:async()=>({chats:[{id:'923000000002@c.us',lastMessage:{fromMe:true}}],phones:{}})}});
  assert.deepEqual(await history.check(['923000000002'],'x'),{checked:1,neverMessaged:[],unknown:['923000000002']});
});

test('recipient keys', ()=>{
  assert.equal(recipientKey('+923001234567'),'923001234567');
  assert.equal(recipientKey('923001234567@c.us'),'923001234567');
  assert.equal(recipientKey('123@lid'),'123@lid');
  assert.equal(recipientKey('0300'),null);
  assert.equal(recipientKey('12@g.us'),null);
  assert.equal(recipientKey(5),null);
});
