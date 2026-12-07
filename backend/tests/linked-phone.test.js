import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {linkedPhone,peerPhone} from '../src/offline-requirements.js';

test('the other side\'s phone is read from a message, never our own',()=>{
  assert.equal(peerPhone({fromMe:false,_data:{key:{remoteJidAlt:'923001234501@s.whatsapp.net'}}}),923001234501);
  assert.equal(peerPhone({fromMe:false,_data:{Info:{Sender:'555@lid',SenderAlt:'923001234502:7@s.whatsapp.net'}}}),923001234502);
  assert.equal(peerPhone({fromMe:true,_data:{Info:{SenderAlt:'15550001111@s.whatsapp.net',RecipientAlt:'923001234503@s.whatsapp.net'}}}),923001234503);
  assert.equal(peerPhone({fromMe:true,_data:{Info:{SenderAlt:'15550001111@s.whatsapp.net'}}}),null);       // ours only
  assert.equal(peerPhone({_data:{key:{fromMe:true,senderPn:'15550001111@c.us'}}}),null);
  assert.equal(peerPhone({fromMe:false,_data:{key:{senderPn:'923001234504@c.us'}}}),923001234504);
  for(const bad of [null,{},{_data:{}},{_data:{key:{remoteJidAlt:'555@lid'}}},{_data:{key:{remoteJidAlt:'120363@g.us'}}}])assert.equal(peerPhone(bad),null);
});

test('a linked ID WAHA cannot look up is resolved from the chat\'s messages',async t=>{
  const asked=[];
  const waha=createServer((req,res)=>{
    asked.push(req.url);
    const reply=(body,status=200)=>{res.statusCode=status;res.setHeader('Content-Type','application/json');res.end(JSON.stringify(body));};
    if(req.url==='/api/S/lids/111')return reply({lid:'111@lid',pn:'923001234511@c.us'});
    if(req.url.startsWith('/api/S/lids/'))return reply({lid:'x',pn:null});
    if(req.url.startsWith('/api/S/chats/222%40lid/messages'))return reply([{fromMe:true,_data:{Info:{SenderAlt:'15550001111@s.whatsapp.net'}}},{fromMe:false,_data:{Info:{SenderAlt:'923001234522@s.whatsapp.net'}}}]);
    if(req.url.startsWith('/api/S/chats/333%40lid/messages'))return reply([{fromMe:false,_data:{key:{remoteJidAlt:'15550001111@s.whatsapp.net'}}},{fromMe:false,body:'hi'}]);
    reply({},404);
  });
  waha.listen(0,'127.0.0.1');await once(waha,'listening');t.after(()=>waha.close());
  const base='http://127.0.0.1:'+waha.address().port,find=id=>linkedPhone(id,base,'S',()=>({}),'15550001111');
  assert.equal(await find('111@lid'),923001234511);
  assert.equal(asked.length,1);                       // the lookup answered: no message is read
  assert.equal(await find('222@lid'),923001234522);
  assert.equal(await find('333@lid'),null);           // only our own number there
  assert.equal(await find('444@lid'),null);           // no such chat
  assert.equal(await find('923001234599@c.us'),923001234599);
});
