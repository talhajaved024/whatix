import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { testDatabase } from './test-database.js';
import { connectDatabase, records, primeQuickMediaSchema, quickMediaFilesSchema } from '../src/sqlite.js';
import { quickReplies, quickMediaStore, mediaName } from '../src/quick-replies.js';

const status=promise=>promise.then(()=>200,error=>error.status);

test('quick replies: one list per number, unique shortcuts, capped',async t=>{
  const db=await testDatabase(t);
  const quick=quickReplies(records(db,'quick:one'),{max:3,clock:()=>Date.parse('2026-12-08T10:00:00Z')});
  assert.deepEqual(await quick.list(),[]);
  const thanks=await quick.add({shortcut:'/thanks',message:'  Thank you for contacting us!  '},'boss');
  assert.deepEqual(thanks,{id:thanks.id,shortcut:'thanks',message:'Thank you for contacting us!',by:'boss',updatedAt:'2026-12-08T10:00:00.000Z',media:null,files:[]});
  await quick.add({shortcut:'Address',message:'Office 4, Main Boulevard'},'boss');
  await quick.add({shortcut:'شکریہ',message:'آپ کا شکریہ'},'boss');           // any script
  assert.deepEqual((await quick.list()).map(row=>row.shortcut),['Address','thanks','شکریہ']);
  assert.equal(await status(quick.add({shortcut:'more',message:'x'},'boss')),409);   // at the cap
  assert.equal(await status(quick.add({shortcut:'THANKS',message:'x'},'boss')),409);
  for(const shortcut of ['','two words','a/b','x'.repeat(26),'<b>',null,7])
    assert.equal(await status(quick.update(thanks.id,{shortcut,message:'x'},'boss')),400,String(shortcut));
  for(const message of ['','   ',null,'x'.repeat(2001)])assert.equal(await status(quick.update(thanks.id,{shortcut:'thanks',message},'boss')),400);
  // Renamed to its own shortcut in another case: allowed. To another's: refused.
  assert.equal((await quick.update(thanks.id,{shortcut:'Thanks',message:'Thanks!'},'amy')).by,'amy');
  assert.equal(await status(quick.update(thanks.id,{shortcut:'address',message:'x'},'amy')),409);
  for(const id of ['nope','0000000000000000','../x',undefined])assert.equal(await status(quick.update(id,{shortcut:'a',message:'b'},'amy')),404);
  await quick.remove(thanks.id);
  assert.equal(await status(quick.remove(thanks.id)),404);
  // Another number has its own list; two admins saving the same shortcut at once get one.
  const other=quickReplies(records(db,'quick:two'));
  assert.deepEqual(await other.list(),[]);
  const both=await Promise.allSettled([other.add({shortcut:'hi',message:'Hello'},'a'),other.add({shortcut:'HI',message:'Hey'},'b')]);
  assert.deepEqual(both.map(r=>r.status).sort(),['fulfilled','rejected']);
  assert.equal((await other.list()).length,1);
});

// A 1x1 PNG, and the start of an MP4 / a QuickTime file (enough to be recognised).
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==','base64');
const mp4=Buffer.concat([Buffer.from([0,0,0,24]),Buffer.from('ftypisom'),Buffer.alloc(40)]);
const mov=Buffer.concat([Buffer.from([0,0,0,24]),Buffer.from('ftypqt  '),Buffer.alloc(40)]);

test('quick replies carry one photo or video, checked, capped and removed with the reply',async t=>{
  const db=await testDatabase(t);
  const media=quickMediaStore(db,'quick:one');
  const quick=quickReplies(records(db,'quick:one'),{media,mediaTotal:100});
  assert.equal(await status(quick.add({shortcut:'empty',message:''},'boss')),400);           // text or a photo/video
  const promo=await quick.add({shortcut:'promo',message:'',withMedia:true},'boss');
  assert.equal(promo.media,null);
  const withPhoto=await quick.attach(promo.id,png,'..%2Fsale%20poster.png');
  assert.deepEqual(withPhoto.media,{kind:'image',mime:'image/png',size:png.length,filename:'.. sale poster.png'});
  assert.equal((await quick.media(promo.id)).data.equals(png),true);
  // Only real photos and MP4 videos, whatever is claimed; QuickTime and others are refused.
  for(const bad of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'.padEnd(64)),mov,Buffer.alloc(10)])
    assert.equal(await status(quick.attach(promo.id,bad,'x')),400);
  assert.equal(await status(quick.attach('0000000000000000',png,'x')),404);
  // Replaced by a video; the number's total is capped.
  assert.equal((await quick.attach(promo.id,mp4,'')).media.kind,'video');
  assert.equal((await quick.attach(promo.id,mp4,'')).media.filename,'quick-reply.mp4');
  const other=await quick.add({shortcut:'other',message:'Hi'},'boss');
  assert.equal(await status(quick.attach(other.id,mp4,'a.mp4')),409);     // 64 + 64 > 100
  // A reply with no text keeps its media; with text it can drop it; editing keeps the media.
  assert.equal(await status(quick.detach(promo.id)),409);
  assert.equal((await quick.update(promo.id,{shortcut:'promo',message:''},'amy')).media.kind,'video');
  await quick.update(promo.id,{shortcut:'promo',message:'Our sale'},'amy');
  assert.equal((await quick.detach(promo.id)).media,null);
  await quick.attach(promo.id,png,'p.png');
  await quick.remove(promo.id);
  assert.equal(await quick.media(promo.id),null);
  assert.equal((await db.use(s=>s.get('SELECT COUNT(*) AS n FROM quick_reply_media'))).n,0);
  assert.equal(mediaName('',  'image'),'quick-reply.jpg');
  assert.equal(mediaName('%E0%A4','video'),'quick-reply.mp4');     // malformed encoding
});

test('quick replies carry several photos and videos, in order, up to ten',async t=>{
  const db=await testDatabase(t);
  const media=quickMediaStore(db,'quick:many');
  const quick=quickReplies(records(db,'quick:many'),{media,mediaTotal:1000});
  const promo=await quick.add({shortcut:'promo',message:'',withMedia:true},'boss');
  const one=await quick.addFile(promo.id,png,'one.png');
  const two=await quick.addFile(promo.id,mp4,'two.mp4');
  const three=await quick.addFile(promo.id,png,'three.png');
  assert.deepEqual(three.files.map(f=>[f.kind,f.filename]),[['image','one.png'],['video','two.mp4'],['image','three.png']]);
  assert.ok(three.files.every(f=>/^[a-f0-9]{16}$/.test(f.id)));
  assert.equal(new Set(three.files.map(f=>f.id)).size,3);
  // `media` stays the first file, for clients that know only one.
  assert.deepEqual(three.media,{kind:'image',mime:'image/png',size:png.length,filename:'one.png'});
  assert.deepEqual((await quick.list())[0].files,three.files);
  // Each one fetched by its own ID; without an ID, the first.
  const [a,b]=three.files;
  assert.equal((await quick.media(promo.id,b.id)).data.equals(mp4),true);
  assert.equal((await quick.media(promo.id)).id,a.id);
  assert.equal(await quick.media(promo.id,'0000000000000000'),null);
  assert.equal(await quick.media(promo.id,'../x'),null);
  // One taken away keeps the order of the rest; a new one goes last.
  assert.deepEqual((await quick.removeFile(promo.id,b.id)).files.map(f=>f.filename),['one.png','three.png']);
  assert.deepEqual((await quick.addFile(promo.id,mp4,'four.mp4')).files.map(f=>f.filename),['one.png','three.png','four.mp4']);
  assert.equal(await status(quick.removeFile(promo.id,b.id)),404);
  assert.equal(await status(quick.removeFile(promo.id,'nonsense')),404);
  // At most ten on a reply.
  for(let i=0;i<7;i++)await quick.addFile(promo.id,png,'p'+i+'.png');
  assert.equal((await quick.list())[0].files.length,10);
  assert.equal(await status(quick.addFile(promo.id,png,'eleven.png')),409);
  // With no text the last one stays; with text it may go.
  const left=(await quick.list())[0].files;
  for(const file of left.slice(1))await quick.removeFile(promo.id,file.id);
  assert.equal(await status(quick.removeFile(promo.id,left[0].id)),409);
  await quick.update(promo.id,{shortcut:'promo',message:'Our sale'},'amy');
  assert.deepEqual((await quick.removeFile(promo.id,left[0].id)).files,[]);
  // The single-file route replaces them all with one.
  await quick.addFile(promo.id,png,'x.png');await quick.addFile(promo.id,png,'y.png');
  assert.deepEqual((await quick.attach(promo.id,mp4,'only.mp4')).files.map(f=>f.filename),['only.mp4']);
  // The number's total counts every file.
  const small=quickReplies(records(db,'quick:small'),{media:quickMediaStore(db,'quick:small'),mediaTotal:150});
  const s1=await small.add({shortcut:'a',message:'a'},'boss');
  await small.addFile(s1.id,mp4,'1.mp4');await small.addFile(s1.id,mp4,'2.mp4');
  assert.equal(await status(small.addFile(s1.id,mp4,'3.mp4')),409);     // 64 * 3 > 150
  // Deleting the reply takes all its files.
  await quick.remove(promo.id);
  assert.equal((await db.use(s=>s.get("SELECT COUNT(*) AS n FROM quick_reply_media WHERE namespace='quick:many'"))).n,0);
});

test('schema 26 keeps each reply\'s one photo or video as its first file',async t=>{
  const db=await connectDatabase(':memory:');
  t.after(()=>db.close());
  await db.use(s=>s.exec('CREATE TABLE users(ID INTEGER PRIMARY KEY);'+primeQuickMediaSchema));
  await db.use(s=>s.run("INSERT INTO quick_reply_media(namespace,reply_id,kind,mime,size,filename,data,created_at) VALUES('quick:x','0123456789abcdef','image','image/png',?,'old.png',?,'2026-12-09T00:00:00Z')",[png.length,png]));
  await db.use(s=>s.exec(quickMediaFilesSchema));
  const store=quickMediaStore(db,'quick:x');
  assert.deepEqual(await store.files('0123456789abcdef'),[{replyId:'0123456789abcdef',id:'0123456789abcdef',position:0,kind:'image',mime:'image/png',size:png.length,filename:'old.png'}]);
  assert.equal((await store.get('0123456789abcdef')).data.equals(png),true);
  await store.add('0123456789abcdef',{id:'fedcba9876543210',kind:'video',mime:'video/mp4',filename:'new.mp4',data:mp4});
  assert.deepEqual((await store.files('0123456789abcdef')).map(f=>[f.position,f.filename]),[[0,'old.png'],[1,'new.mp4']]);
});

test('quick replies follow the number gate and go with the number',{timeout:60000},async t=>{
  const rows={'qr-main':{name:'qr-main',status:'WORKING',me:{id:'15550007777@c.us'}},'qr-two':{name:'qr-two',status:'WORKING',me:{id:'15550008888@c.us'}}};
  const waha=createServer(async(req,res)=>{
    const path=req.url.split('?')[0];
    if(req.url==='/api/sessions?all=true')return res.end(JSON.stringify(Object.values(rows)));
    const name=/^\/api\/sessions\/([\w-]+)$/.exec(path)?.[1];
    if(name && req.method==='DELETE'){delete rows[name];return res.end();}
    if(name && rows[name])return res.end(JSON.stringify(rows[name]));
    if(path.endsWith('/chats/overview') || path.endsWith('/labels'))return res.end('[]');
    res.writeHead(404);res.end('{}');
  });
  waha.listen(0,'127.0.0.1');await once(waha,'listening');
  t.after(()=>waha.close());
  const directory=await mkdtemp(join(tmpdir(),'wa-quick-'));
  const password=randomUUID(),dbPath=join(directory,'whatix.db');
  const child=spawn(process.execPath,['src/server.js'],{env:{...process.env,PORT:'0',NODE_ENV:'test',AWAY_REPLIES_ENABLED:'false',BUSY_REPLIES_ENABLED:'false',
    ADMIN_USERNAME:'tester',ADMIN_PASSWORD:password,USER_WORKBOOK_PATH:join(directory,'users.xlsx'),WHATIX_DB_PATH:dbPath,
    APP_USERS_JSON:JSON.stringify(['alice','bob'].map(username=>({username,password}))),JWT_ACCESS_SECRET:randomUUID(),JWT_REFRESH_SECRET:randomUUID(),
    WAHA_API_KEY:'fixture',WAHA_URL:'http://127.0.0.1:'+waha.address().port,WAHA_SESSION:'qr-main'},stdio:['ignore','pipe','inherit']});
  t.after(async()=>{
    if(child.exitCode===null && child.signalCode===null){const exited=once(child,'exit');child.kill();await exited;}
    await rm(directory,{recursive:true,force:true});
  });
  const [line]=await once(createInterface({input:child.stdout}),'line');
  const base='http://127.0.0.1:'+line.match(/listening on (\d+)/)[1]+'/api';
  const login=async username=>{
    const response=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({credentials:Buffer.from(JSON.stringify({username,password})).toString('base64')})});
    assert.equal(response.status,200,username);
    return response.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
  };
  const call=async(Cookie,method,path,body,headers={})=>{
    const response=await fetch(base+path,{method,headers:{Cookie,...(body===undefined?{}:{'Content-Type':'application/json'}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:response.status,body:await response.json().catch(()=>null)};
  };
  const admin=await login('tester');
  const users=Object.fromEntries((await call(admin,'GET','/admin/users')).body.users.map(u=>[u.username,u.id]));
  // alice holds the main number; bob holds nothing.
  assert.equal((await call(admin,'PUT','/campaign-grants/'+users.alice,{labels:null},{'X-Campaign-Phone':'15550007777'})).status,204);
  const alice=await login('alice'),bob=await login('bob');
  const list=async(Cookie,inbox='')=>call(Cookie,'GET',(inbox?'/inboxes/'+inbox+'/api':'')+'/quick-replies');

  // An admin manages the main number's list.
  const made=await call(admin,'POST','/quick-replies',{shortcut:'thanks',message:'Thank you!'});
  assert.equal(made.status,201);
  assert.deepEqual([made.body.shortcut,made.body.message,made.body.by],['thanks','Thank you!','tester']);
  assert.equal((await call(admin,'POST','/quick-replies',{shortcut:'Thanks',message:'x'})).status,409);
  assert.equal((await call(admin,'POST','/quick-replies',{shortcut:'two words',message:'x'})).status,400);
  assert.equal((await call(admin,'PUT','/quick-replies/'+made.body.id,{shortcut:'thanks',message:'Thank you very much!'})).body.message,'Thank you very much!');
  assert.equal((await call(admin,'PUT','/quick-replies/abc',{shortcut:'a',message:'b'})).status,404);
  // Everyone who holds the number reads it; only admins change it.
  assert.deepEqual((await list(alice)).body.replies.map(r=>r.message),['Thank you very much!']);
  assert.equal((await list(alice,'qr-main')).status,200);
  assert.equal((await call(alice,'POST','/quick-replies',{shortcut:'mine',message:'x'})).status,403);
  assert.equal((await call(alice,'PUT','/quick-replies/'+made.body.id,{shortcut:'x',message:'x'})).status,403);
  assert.equal((await call(alice,'DELETE','/quick-replies/'+made.body.id)).status,403);
  assert.equal((await list(bob)).status,403);
  assert.equal((await list(alice,'qr-two')).status,403);
  assert.equal((await list('')).status,401);
  // Each number has its own list.
  assert.deepEqual((await list(admin,'qr-two')).body.replies,[]);
  assert.equal((await call(admin,'POST','/inboxes/qr-two/api/quick-replies',{shortcut:'hello',message:'Hello from two'})).status,201);
  assert.deepEqual((await list(admin)).body.replies.map(r=>r.shortcut),['thanks']);
  // A photo: attached as raw bytes by an admin, fetched by whoever holds the number.
  const upload=(Cookie,path,bytes,type='image/png')=>fetch(base+path,{method:'PUT',headers:{Cookie,'Content-Type':type,'X-File-Name':encodeURIComponent('Sale poster.png')},body:bytes});
  assert.equal((await upload(alice,'/quick-replies/'+made.body.id+'/media',png)).status,403);
  const attached=await upload(admin,'/quick-replies/'+made.body.id+'/media',png);
  assert.equal(attached.status,200);
  assert.deepEqual((await attached.json()).media,{kind:'image',mime:'image/png',size:png.length,filename:'Sale poster.png'});
  assert.equal((await upload(admin,'/quick-replies/'+made.body.id+'/media',Buffer.from('<html><script>x</script></html>'.padEnd(64)),'image/png')).status,400);
  assert.equal((await upload(admin,'/quick-replies/'+made.body.id+'/media',Buffer.alloc(17*1024*1024),'video/mp4')).status,413);
  const fetched=await fetch(base+'/quick-replies/'+made.body.id+'/media',{headers:{Cookie:alice}});
  assert.equal(fetched.status,200);
  assert.deepEqual([fetched.headers.get('content-type'),fetched.headers.get('cache-control'),fetched.headers.get('x-content-type-options')],['image/png','private, no-store','nosniff']);
  assert.match(fetched.headers.get('content-disposition'),/^attachment;/);
  assert.equal(Buffer.from(await fetched.arrayBuffer()).equals(png),true);
  assert.equal((await fetch(base+'/quick-replies/'+made.body.id+'/media',{headers:{Cookie:bob}})).status,403);
  assert.equal((await list(alice)).body.replies[0].media.kind,'image');
  assert.equal((await call(alice,'DELETE','/quick-replies/'+made.body.id+'/media')).status,403);
  assert.equal((await call(admin,'DELETE','/quick-replies/'+made.body.id+'/media')).body.media,null);
  // Several: POST adds one after the others; each is fetched and removed by its own ID.
  const add=(Cookie,bytes,type,name)=>fetch(base+'/quick-replies/'+made.body.id+'/media',{method:'POST',headers:{Cookie,'Content-Type':type,'X-File-Name':encodeURIComponent(name)},body:bytes});
  assert.equal((await add(alice,png,'image/png','a.png')).status,403);
  assert.equal((await add(admin,png,'image/png','a.png')).status,201);
  const second=await add(admin,mp4,'video/mp4','b.mp4');
  assert.equal(second.status,201);
  const files=(await second.json()).files;
  assert.deepEqual(files.map(f=>f.filename),['a.png','b.mp4']);
  assert.deepEqual((await list(alice)).body.replies[0].files.map(f=>f.filename),['a.png','b.mp4']);
  const video=await fetch(base+'/quick-replies/'+made.body.id+'/media/'+files[1].id,{headers:{Cookie:alice}});
  assert.equal(video.status,200);
  assert.equal(video.headers.get('content-type'),'video/mp4');
  assert.equal(Buffer.from(await video.arrayBuffer()).equals(mp4),true);
  assert.equal((await fetch(base+'/quick-replies/'+made.body.id+'/media/'+files[1].id,{headers:{Cookie:bob}})).status,403);
  assert.equal((await fetch(base+'/quick-replies/'+made.body.id+'/media/0000000000000000',{headers:{Cookie:alice}})).status,404);
  assert.equal((await call(alice,'DELETE','/quick-replies/'+made.body.id+'/media/'+files[0].id)).status,403);
  assert.deepEqual((await call(admin,'DELETE','/quick-replies/'+made.body.id+'/media/'+files[0].id)).body.files.map(f=>f.filename),['b.mp4']);
  await upload(admin,'/quick-replies/'+made.body.id+'/media',png);
  assert.equal((await call(admin,'DELETE','/quick-replies/'+made.body.id)).status,204);
  assert.deepEqual((await list(admin)).body.replies,[]);
  // The reply's photo goes with it; a number's photos go with the number (below).
  assert.equal((await upload(admin,'/inboxes/qr-two/api/quick-replies/'+(await list(admin,'qr-two')).body.replies[0].id+'/media',png)).status,200);

  // A number deleted on the Add Number tab takes its quick replies with it.
  const quickRows=async()=>{const db=await connectDatabase(dbPath);try{return (await db.use(s=>s.get("SELECT COUNT(*) AS n FROM app_records WHERE namespace LIKE 'quick:%'"))).n;}finally{await db.close();}};
  assert.equal(await quickRows(),1);
  assert.equal((await fetch(base+'/admin/waha-worker/api/sessions/qr-two',{method:'DELETE',headers:{Cookie:admin}})).status,200);
  let left=1;
  for(let i=0;i<40 && left;i++){left=await quickRows();if(left)await new Promise(done=>setTimeout(done,100));}
  assert.equal(left,0);
  const mediaRows=async()=>{const db=await connectDatabase(dbPath);try{return (await db.use(s=>s.get('SELECT COUNT(*) AS n FROM quick_reply_media'))).n;}finally{await db.close();}};
  assert.equal(await mediaRows(),0);
});
