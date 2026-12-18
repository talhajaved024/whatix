import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {businessLabelRoutes} from '../src/business-labels.js';

// A WAHA that keeps each chat's label set, as the real one does (PUT replaces the set).
// lag: how many reads of a chat still show its old labels after a PUT (WhatsApp applies
// a change a moment later); ignore: chat IDs whose PUT is accepted but never applied.
async function stack(idsFor,{lag=0,ignore=[]}={}){
  const sets=new Map(),puts=[],late=new Map(),told=[],archived=[],marked=[],state={archiveFails:false};
  // real: the chats WhatsApp really has (id -> archived). Set: the chat list can be read
  // (chats/overview?ids=), and archiving an ID that is not one of them changes nothing.
  // lids: phone -> linked ID, as WhatsApp answers /lids/pn. deaf: archive calls accepted
  // and ignored this many times.
  const real=new Map(),lids=new Map();
  const labels=[{id:'1',name:'Hot'},{id:'2',name:'Cold'},{id:'3',name:'Paid'},{id:'4',name:' NEEDY '},{id:'9',name:'Unread',type:1}];
  const waha=createServer(async(req,res)=>{
    const url=new URL(req.url,'http://x'),reply=(body,status=200)=>{res.statusCode=status;res.setHeader('Content-Type','application/json');res.end(JSON.stringify(body));};
    if(url.pathname==='/api/contacts/check-exists'){const phone=url.searchParams.get('phone');return phone==='923009999999'?reply({numberExists:false}):reply({numberExists:true,chatId:phone+'@c.us'});}
    if(url.pathname==='/api/S/labels')return reply(labels);
    const filed=/^\/api\/S\/chats\/([^/]+)\/archive$/.exec(url.pathname);
    if(filed && req.method==='POST'){
      if(state.archiveFails)return reply({},500);
      const id=decodeURIComponent(filed[1]);
      archived.push(id);
      if(state.deaf>0)state.deaf--;else if(real.has(id))real.set(id,true);
      return reply(true);
    }
    if(url.pathname==='/api/S/chats/overview'){
      if(!real.size)return reply({},404);
      const ids=(url.searchParams.get('ids')??'').split(',');
      return reply([...real].filter(([id])=>ids.includes(id)).map(([id,flag])=>({id,_chat:{archived:flag}})));
    }
    const pn=/^\/api\/S\/lids\/pn\/(\d+)$/.exec(url.pathname);
    if(pn)return reply(lids.has(pn[1])?{lid:lids.get(pn[1]),pn:pn[1]+'@c.us'}:{lid:null,pn:pn[1]+'@c.us'});
    const chat=/^\/api\/S\/labels\/chats\/(.+)$/.exec(url.pathname);
    if(chat){
      const id=decodeURIComponent(chat[1]);
      if(req.method==='GET'){
        const pending=late.get(id);
        if(pending && pending.reads-->0)return reply(pending.old.map(label=>({id:label})));
        if(pending){sets.set(id,pending.next);late.delete(id);}
        return sets.has(id)?reply(sets.get(id).map(label=>({id:label}))):reply({},404);
      }
      let body='';for await(const chunk of req)body+=chunk;
      const next=JSON.parse(body).labels.map(label=>String(label.id));
      puts.push([id,next]);
      if(ignore.includes(id))return reply({});
      if(lag)late.set(id,{old:sets.get(id)??[],next,reads:lag});else sets.set(id,next);
      return reply({});
    }
    reply({},404);
  });
  waha.listen(0,'127.0.0.1');await once(waha,'listening');
  const app=express();app.use(express.json());
  app.use('/labels',businessLabelRoutes('http://127.0.0.1:'+waha.address().port,'S',()=>({}),(_req,_res,next)=>next(),
    {idsFor,confirmWaits:[0,20,40,80],archiveWaits:[10,20,40],changed:(...args)=>told.push(args),archived:(...args)=>marked.push(args)}));
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  const post=async body=>{const r=await fetch('http://127.0.0.1:'+server.address().port+'/labels/chat-labels',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});return [r.status,await r.json().catch(()=>null)];};
  const send=async(path,body)=>{const r=await fetch('http://127.0.0.1:'+server.address().port+'/labels'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});return [r.status,await r.json().catch(()=>null)];};
  return {sets,puts,told,post,send,archived,marked,real,lids,state,close:()=>{waha.close();server.close();}};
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

test('a move stays on the chat that carried the old label (often the linked-ID chat)',async t=>{
  const s=await stack(phone=>phone==='923001234500'?['923001234500@c.us','555@lid','666@lid']:[]);t.after(s.close);
  s.sets.set('923001234500@c.us',[]);s.sets.set('555@lid',['1','2']);   // 666@lid: no chat on WhatsApp
  assert.equal((await s.post({contactId:'923001234500',add:['3'],remove:['1']}))[0],200);
  // The customer's labels live on their linked-ID chat: the new one goes there too, not
  // on a phone chat WhatsApp may ignore.
  assert.deepEqual([s.sets.get('923001234500@c.us'),s.sets.get('555@lid')],[[],['2','3']]);
  // Nothing removed: the new label goes on the customer's own chat.
  await s.post({contactId:'923001234500',add:['1']});
  assert.deepEqual(s.sets.get('923001234500@c.us'),['1']);
  // A linked ID sent as the customer changes that chat only.
  await s.post({contactId:'555@lid',remove:['2']});
  assert.deepEqual(s.sets.get('555@lid'),['3']);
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

test('the move is confirmed with WhatsApp before it is answered, and told to the board',async t=>{
  // WhatsApp shows the old labels for two reads after accepting the change: the answer waits for it.
  const s=await stack(undefined,{lag:2});t.after(s.close);
  s.sets.set('923001234500@c.us',['1']);
  assert.deepEqual(await s.post({contactId:'923001234500',add:['2'],remove:['1']}),[200,{chatId:'923001234500@c.us',status:'changed'}]);
  assert.deepEqual(s.sets.get('923001234500@c.us'),['2']);
  assert.deepEqual(s.told,[['923001234500@c.us',['2'],['1']]]);
  // Already so: nothing written, nothing told.
  await s.post({contactId:'923001234500',add:['2'],remove:['1']});
  assert.equal(s.told.length,1);
});

test('a change WhatsApp accepts but never applies is reported, not answered as done',async t=>{
  const s=await stack(undefined,{ignore:['923001234500@c.us']});t.after(s.close);
  s.sets.set('923001234500@c.us',['1']);
  const [status,body]=await s.post({contactId:'923001234500',add:['2'],remove:['1']});
  assert.deepEqual([status,/not confirmed/.test(body.error)],[409,true]);
  assert.deepEqual([s.sets.get('923001234500@c.us'),s.told],[['1'],[]]);
});

test('the Needy label archives the chat on WhatsApp',async t=>{
  const phone='923001234500',lid='55555@lid';
  const s=await stack(p=>p===phone?[lid]:[]);t.after(s.close);
  s.sets.set(phone+'@c.us',['1']);
  // Another label: nothing is archived, and the answer does not mention it.
  assert.deepEqual(await s.post({contactId:phone,add:['2']}),[200,{chatId:phone+'@c.us',status:'changed'}]);
  assert.deepEqual(s.archived,[]);
  // Needy (matched whatever its letter case): labelled, then archived.
  assert.deepEqual(await s.post({contactId:phone,add:['4']}),[200,{chatId:phone+'@c.us',status:'changed',archived:true}]);
  assert.deepEqual(s.archived,[phone+'@c.us']);
  // Already Needy: nothing written, not archived again. Taking it off does not archive either.
  assert.equal((await s.post({contactId:phone,add:['4']}))[1].status,'unchanged');
  assert.deepEqual(await s.post({contactId:phone,add:['4'],remove:['2']}),[200,{chatId:phone+'@c.us',status:'changed'}]);
  assert.deepEqual(await s.post({contactId:phone,remove:['4']}),[200,{chatId:phone+'@c.us',status:'changed'}]);
  assert.equal(s.archived.length,1);
  // A move into Needy on the linked-ID chat: that chat is the one archived.
  s.sets.set(phone+'@c.us',[]);s.sets.set(lid,['1']);
  assert.equal((await s.post({contactId:phone,add:['4'],remove:['1']}))[1].archived,true);
  assert.equal(s.archived.at(-1),lid);
  // The picker's other route (one label, one customer).
  s.sets.set('923001234511@c.us',[]);
  assert.deepEqual(await s.send('/4/contacts',{contactId:'923001234511'}),[200,{labelId:'4',chatId:'923001234511@c.us',status:'added',archived:true}]);
  assert.deepEqual(await s.send('/4/contacts',{contactId:'923001234511'}),[200,{labelId:'4',chatId:'923001234511@c.us',status:'already_added'}]);
  assert.deepEqual((await s.send('/2/contacts',{contactId:'923001234511'}))[1],{labelId:'2',chatId:'923001234511@c.us',status:'added'});
  assert.equal(s.archived.length,3);
  // WhatsApp refuses to archive: the label still goes on, and the answer says so.
  s.state.archiveFails=true;s.sets.set('923001234522@c.us',[]);
  assert.deepEqual(await s.post({contactId:'923001234522',add:['4']}),[200,{chatId:'923001234522@c.us',status:'changed',archived:false}]);
  assert.deepEqual(s.sets.get('923001234522@c.us'),['4']);
  // A label change WhatsApp never confirms archives nothing.
  s.state.archiveFails=false;
  const stuck=await stack(undefined,{ignore:['923001234533@c.us']});t.after(stuck.close);
  stuck.sets.set('923001234533@c.us',[]);
  assert.equal((await stuck.post({contactId:'923001234533',add:['4']}))[0],409);
  assert.deepEqual(stuck.archived,[]);
});

// 18 December 2026: on the live number the chat was labelled but stayed out of Archived.
test('the chat archived is the one WhatsApp really has, and the result is read back',async t=>{
  const phone='923001234600',lid='66666@lid';
  // WhatsApp keeps this customer's chat under a linked ID the server has not seen yet;
  // the label goes on the phone's ID (as WhatsApp answers check-exists).
  const s=await stack();t.after(s.close);
  s.sets.set(phone+'@c.us',[]);s.real.set(lid,false);s.lids.set(phone,lid);
  assert.deepEqual(await s.post({contactId:phone,add:['4']}),[200,{chatId:phone+'@c.us',status:'changed',archived:true}]);
  assert.deepEqual(s.archived,[lid]);                 // not the phone's ID, which is no chat
  assert.equal(s.real.get(lid),true);
  assert.deepEqual(s.marked,[[lid,true]]);            // the server's chat list is told
  // Accepted by WhatsApp but not done: asked once more, then confirmed.
  const other='923001234611';
  s.sets.set(other+'@c.us',[]);s.real.set(other+'@c.us',false);s.state.deaf=1;
  assert.equal((await s.post({contactId:other,add:['4']}))[1].archived,true);
  assert.deepEqual(s.archived.slice(1),[other+'@c.us',other+'@c.us']);
  // Accepted every time and never done: said plainly, and the list is not told.
  const never='923001234622';
  s.sets.set(never+'@c.us',[]);s.real.set(never+'@c.us',false);s.state.deaf=9;
  const before=s.marked.length;
  assert.deepEqual(await s.post({contactId:never,add:['4']}),[200,{chatId:never+'@c.us',status:'changed',archived:false}]);
  assert.equal(s.marked.length,before);
  s.state.deaf=0;
  // Already archived on the phone: nothing is sent, and it counts as archived.
  const done='923001234633',sent=s.archived.length;
  s.sets.set(done+'@c.us',[]);s.real.set(done+'@c.us',true);
  assert.equal((await s.post({contactId:done,add:['4']}))[1].archived,true);
  assert.equal(s.archived.length,sent);
});

test('which labels archive',async()=>{
  const {archivesChat}=await import('../src/business-labels.js');
  for(const name of ['Needy','needy',' NEEDY ','Needy clients','Needy 🙏','needy-2'])assert.equal(archivesChat({name}),true,name);
  for(const name of ['Not needy','Needyish','Greedy','',null,undefined])assert.equal(archivesChat({name}),false,String(name));
});
