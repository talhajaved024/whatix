import assert from 'node:assert/strict';
import test from 'node:test';
import { wahaSendBody } from '../src/send-body.js';
import { slimMessage, slimReplyTo } from '../src/chat-list.js';

const chatId='923001234567@c.us';
const text=(reply_to,options={})=>wahaSendBody('sendText',{chatId,text:'hi',reply_to},{session:'main',...options});

test('a reply quotes a message of the same chat',async()=>{
  // Anyone may send without a quote; an admin may quote any valid message.
  assert.equal((await text(null)).body.reply_to,null);
  assert.equal((await text('false_120363000000000001@g.us_ABCDEF',{restricted:false})).body.reply_to,'false_120363000000000001@g.us_ABCDEF');
  assert.equal((await text('not an id')).status,400);
  // A regular user: this chat's messages, sent or received.
  for(const id of ['false_'+chatId+'_ABC123','true_'+chatId+'_ABC123'])assert.equal((await text(id,{restricted:true})).body.reply_to,id);
  assert.equal((await text('false_923009999999@c.us_ABC123',{restricted:true})).status,403);
  // ...and the same customer's chat under its linked ID, once WhatsApp confirms it is them.
  const asked=[];
  const sameChat=async(lid,to)=>{asked.push([lid,to]);return lid==='777@lid';};
  assert.equal((await text('false_777@lid_ABC123',{restricted:true,sameChat})).body.reply_to,'false_777@lid_ABC123');
  assert.equal((await text('false_888@lid_ABC123',{restricted:true,sameChat})).status,403);
  assert.equal((await text('false_777@lid_ABC123',{restricted:true})).status,403);   // no way to check: refused
  assert.deepEqual(asked,[['777@lid',chatId],['888@lid',chatId]]);
});

test('the quoted message is kept small',()=>{
  assert.equal(slimReplyTo(null),undefined);
  assert.equal(slimReplyTo({body:'no id'}),undefined);
  assert.deepEqual(slimReplyTo({id:{_serialized:'false_1@c.us_AB'},participant:'1@c.us',body:'Hello',_data:{big:'x'.repeat(5000)}}),
    {id:'false_1@c.us_AB',participant:'1@c.us',body:'Hello'});
  // A thumbnail in place of text is dropped; long text is cut.
  assert.deepEqual(slimReplyTo({id:'AB',body:'A'.repeat(400)}),{id:'AB'});
  assert.equal(slimReplyTo({id:'AB',body:'word '.repeat(200)}).body.length,500);
  const slim=slimMessage({id:'m',body:'reply',replyTo:{id:'AB',body:'quoted',_data:{thumb:'x'}},_data:{type:'chat',quotedStanzaID:'AB',junk:'y'}});
  assert.deepEqual([slim.replyTo,slim._data],[{id:'AB',body:'quoted'},{type:'chat',quotedStanzaID:'AB'}]);
});
