import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {businessLabelRoutes} from '../src/business-labels.js';

// A WAHA that keeps each chat's label set, as the real one does (PUT replaces the set).
async function stack(idsFor){
  const sets=new Map(),puts=[];
  const labels=[{id:'1',name:'Hot'},{id:'2',name:'Cold'},{id:'3',name:'Paid'},{id:'9',name:'Unread',type:1}];
  const waha=createServer(async(req,res)=>{
    const url=new URL(req.url,'http://x'),reply=(body,status=200)=>{res.statusCode=status;res.setHeader('Content-Type','application/json');res.end(JSON.stringify(body));};
    if(url.pathname==='/api/contacts/check-exists'){const phone=url.searchParams.get('phone');return phone==='923009999999'?reply({numberExists:false}):reply({numberExists:true,chatId:phone+'@c.us'});}
    if(url.pathname==='/api/S/labels')return reply(labels);
    const chat=/^\/api\/S\/labels\/chats\/(.+)$/.exec(url.pathname);
    if(chat){
      const id=decodeURIComponent(chat[1]);
      if(req.method==='GET')return sets.has(id)?reply(sets.get(id).map(label=>({id:label}))):reply({},404);
      let body='';for await(const chunk of req)body+=chunk;
      const next=JSON.parse(body).labels.map(label=>String(label.id));
      sets.set(id,next);puts.push([id,next]);return reply({});
    }
    reply({},404);
  });
  waha.listen(0,'127.0.0.1');await once(waha,'listening');
  const app=express();app.use(express.json());
  app.use('/labels',businessLabelRoutes('http://127.0.0.1:'+waha.address().port,'S',()=>({}),(_req,_res,next)=>next(),{idsFor}));
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  const post=async body=>{const r=await fetch('http://127.0.0.1:'+server.address().port+'/labels/chat-labels',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});return [r.status,await r.json().catch(()=>null)];};
  return {sets,puts,post,close:()=>{waha.close();server.close();}};
}

test('a customer moves between labels, keeps the others, and can carry several',async t=>{
  const s=await stack();t.after(s.close);
  s.sets.set('923001234500@c.us',['1','7']);          // 7: a label this caller never named
  // Move from Hot to Cold: one write, the unnamed label stays.
  assert.deepEqual(await s.post({contactId:'923001234500',add:['2'],remove:['1']}),[200,{chatId:'923001234500@c.us',status:'changed'}]);
  assert.deepEqual(s.sets.get('923001234500@c.us'),['7','2']);
  assert.equal(s.puts.length,1);
  // One more label, nothing removed.
  await s.post({contactId:'+92 3001234500',add:['3']});
  assert.deepEqual(s.sets.get('923001234500@c.us'),['7','2','3']);
  // Already so: nothing is written.
  assert.deepEqual((await s.post({contactId:'923001234500',add:['3'],remove:['1']}))[1].status,'unchanged');
  assert.equal(s.puts.length,2);
  // Remove only.
  await s.post({contactId:'923001234500',remove:['2','3']});
  assert.deepEqual(s.sets.get('923001234500@c.us'),['7']);
});

test('a label on the linked-ID chat is taken off there, and added on the phone chat',async t=>{
  const s=await stack(phone=>phone==='923001234500'?['923001234500@c.us','555@lid','666@lid']:[]);t.after(s.close);
  s.sets.set('923001234500@c.us',[]);s.sets.set('555@lid',['1','2']);   // 666@lid: no chat on WhatsApp
  assert.equal((await s.post({contactId:'923001234500',add:['3'],remove:['1']}))[0],200);
  assert.deepEqual([s.sets.get('923001234500@c.us'),s.sets.get('555@lid')],[['3'],['2']]);
  // A linked ID sent as the customer changes that chat only.
  await s.post({contactId:'555@lid',remove:['2']});
  assert.deepEqual(s.sets.get('555@lid'),[]);
});

test('bad requests change nothing',async t=>{
  const s=await stack();t.after(s.close);
  s.sets.set('923001234500@c.us',['1']);
  for(const body of [{},{contactId:'923001234500'},{contactId:'923001234500',add:['1'],remove:['1']},{contactId:'x',add:['1']},{contactId:'923001234500',add:'1'},
    {contactId:'923001234500',add:['../x']},{contactId:'123@g.us',add:['1']},{contactId:'923001234500',add:Array.from({length:21},(_,i)=>String(i))}])
    assert.equal((await s.post(body))[0],400,JSON.stringify(body));
  assert.equal((await s.post({contactId:'923001234500',add:['404']}))[0],404);          // no such label
  assert.equal((await s.post({contactId:'923001234500',add:['9']}))[0],422);            // WhatsApp's own filter
  assert.equal((await s.post({contactId:'923009999999',add:['2']}))[0],422);      // not on WhatsApp
  assert.equal(s.puts.length,0);
});
