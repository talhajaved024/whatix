// Dec 2 QA pass: the workbook size guard, the sign-in network helpers and the
// per-username stores' clean-up on delete and rename.
import assert from 'node:assert/strict';
import test from 'node:test';
import {deflateRawSync} from 'node:zlib';
import ExcelJS from 'exceljs';
import {checkWorkbookSize} from '../src/xlsx-guard.js';
import {failureLimiter, knownNetworks, networkOf} from '../src/login-trust.js';
import {contactAliases} from '../src/contact-aliases.js';
import {assignmentNotices} from '../src/assignment-notices.js';

// A minimal zip with one deflated entry (local header, central directory, end record).
function zipOf(name,content){
  const data=deflateRawSync(content),file=Buffer.from(name);
  const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(8,8);
  local.writeUInt32LE(data.length,18);local.writeUInt32LE(content.length,22);local.writeUInt16LE(file.length,26);
  const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50,0);central.writeUInt16LE(8,10);
  central.writeUInt32LE(data.length,20);central.writeUInt32LE(content.length,24);central.writeUInt16LE(file.length,28);central.writeUInt32LE(0,42);
  const directory=30+file.length+data.length;
  const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);
  end.writeUInt32LE(46+file.length,12);end.writeUInt32LE(directory,16);
  return Buffer.concat([local,file,data,central,file,end]);
}
const memory=()=>{const map=new Map();return {get:async k=>map.get(k),put:async(k,v)=>{map.set(k,v);},drop:async k=>{map.delete(k);},keys:async()=>[...map.keys()],map};};

test('a real workbook passes the size guard',async()=>{
  const book=new ExcelJS.Workbook();const sheet=book.addWorksheet('Leads');
  sheet.addRow(['Contact Info','Project Type']);for(let i=0;i<500;i++)sheet.addRow(['0300'+(1000000+i),'Tanks']);
  const bytes=Buffer.from(await book.xlsx.writeBuffer());
  assert.doesNotThrow(()=>checkWorkbookSize(bytes));
});

test('a zip bomb is refused before it is unpacked in full',()=>{
  // 200 MB of zeros packs into a few hundred KB.
  const bomb=zipOf('xl/worksheets/sheet1.xml',Buffer.alloc(200*1024*1024));
  assert.ok(bomb.length<1024*1024);
  assert.throws(()=>checkWorkbookSize(bomb),error=>error.status===413);
  // The size the zip claims does not matter: a lie is caught while unpacking.
  bomb.writeUInt32LE(10,bomb.length-22-46-'xl/worksheets/sheet1.xml'.length+24);
  assert.throws(()=>checkWorkbookSize(bomb),error=>error.status===413);
});

test('a file that is not a zip is refused as unreadable',()=>{
  assert.throws(()=>checkWorkbookSize(Buffer.from('not a workbook at all, just text')),error=>error.status===422);
});

test('failed sign-ins are counted per IPv4 address and per IPv6 /64',()=>{
  assert.equal(networkOf('203.0.113.7'),'203.0.113.7');
  assert.equal(networkOf('::ffff:203.0.113.7'),'203.0.113.7');
  assert.equal(networkOf('2001:db8:0:1:aaaa::1'),networkOf('2001:db8:0:1:ffff:ffff:ffff:ffff'));
  assert.notEqual(networkOf('2001:db8:0:1::1'),networkOf('2001:db8:0:2::1'));
});

test('a network an account signed in from is known to that account only, for a limited time',()=>{
  let now=0;const known=knownNetworks({days:30,now:()=>now});
  known.remember('Boss','198.51.100.4');
  assert.equal(known.has('boss','198.51.100.4'),true);
  assert.equal(known.has('boss','198.51.100.5'),false);
  assert.equal(known.has('other','198.51.100.4'),false);
  now=31*86400000;
  assert.equal(known.has('boss','198.51.100.4'),false);
});

test('a deleted account leaves no customer names or notices for the next account with its username',async()=>{
  const aliasStore=memory(),noticeStore=memory();
  const aliases=contactAliases(aliasStore),notices=assignmentNotices(noticeStore);
  await aliases.set('sam','923001234567','Hassan - website');
  await notices.add('sam',{session:'TEST_BULK',campaignPhone:'15550001111',phoneNumber:'923001234567',by:{username:'boss',name:'Boss',role:'admin'}});
  await aliases.forget('sam');await notices.forget('sam');
  assert.deepEqual(await aliases.list('sam'),{});
  assert.deepEqual(await notices.list('sam'),[]);
  assert.equal(aliasStore.map.size,0);assert.equal(noticeStore.map.size,0);
});

test('a renamed account keeps its customer names under the new username',async()=>{
  const store=memory(),aliases=contactAliases(store);
  await aliases.set('sam','923001234567','Hassan');
  await aliases.rename('sam','samir');
  assert.deepEqual(await aliases.list('samir'),{'923001234567':'Hassan'});
  assert.deepEqual(await aliases.list('sam'),{});
});

test('only finished, failed sign-ins count: any number of people may sign in at once',()=>{
  let now=0;const limiter=failureLimiter({limit:10,windowMs:900000,now:()=>now});
  // 50 people of one office signing in together never fail, so nothing is counted.
  for(let i=0;i<50;i++)assert.equal(limiter.blocked('ip:203.0.113.9'),0);
  for(let i=0;i<9;i++)limiter.fail('ip:203.0.113.9');
  assert.equal(limiter.blocked('ip:203.0.113.9'),0,'nine failures still allow a tenth try');
  limiter.fail('ip:203.0.113.9');
  assert.equal(limiter.blocked('ip:203.0.113.9'),900,'after ten failures: blocked for the rest of the window');
  assert.equal(limiter.blocked('ip:203.0.113.10'),0,'another address is not affected');
  now=900000;
  assert.equal(limiter.blocked('ip:203.0.113.9'),0,'the window ends');
});

// Load-test caches (load/run.mjs): never a stale answer after a write.
test('cached assignments are reread after an assignment change, and not cached without versions',async t=>{
  const {testDatabase}=await import('./test-database.js');
  const {crmStore}=await import('../src/crm.js');
  const db=await testDatabase(t);
  await db.use(async s=>{
    await s.run("INSERT INTO users(ID,NAME,USER_NAME,PASSWORD,BAN_LOGIN,IS_ADMIN) VALUES(7,'Sam','sam','x',0,0)");
    await s.run("INSERT INTO campaign_grants(ID,session,campaign_phone,user_id) VALUES(1,'MAIN','15550001111',7)");
    await s.run("INSERT INTO campaign_contacts(grant_id,phone_number) VALUES(1,923001234567)");
  });
  let version=1,reads=0;
  const counted={use:fn=>{reads++;return db.use(fn);},transaction:db.transaction};
  const store=crmStore(counted,{assignmentVersion:()=>version});
  assert.deepEqual((await store.assignments(0,7)).map(r=>r.phoneNumber),[923001234567]);
  await store.assignments(0,7);
  assert.equal(reads,1,'read once while nothing changes');
  await db.use(s=>s.run("INSERT INTO campaign_contacts(grant_id,phone_number) VALUES(1,923007654321)"));
  version++;
  assert.deepEqual((await store.assignments(0,7)).map(r=>r.phoneNumber).sort(),[923001234567,923007654321],'an assignment change is seen at once');
  const plain=crmStore(db);
  await db.use(s=>s.run("DELETE FROM campaign_contacts WHERE phone_number=923007654321"));
  assert.deepEqual((await plain.assignments(0,7)).map(r=>r.phoneNumber),[923001234567],'without versions: always read');
});

test('the cached account list is a copy, and every account write clears it',async t=>{
  const {testDatabase}=await import('./test-database.js');
  const {accountStore,passwordCipher}=await import('../src/accounts.js');
  const db=await testDatabase(t);
  const accounts=accountStore(db,'boss',passwordCipher(Buffer.alloc(32,7)));
  const made=await accounts.add({username:'sam',password:'Secret-pass-1',name:'Sam',phoneNumber:923001110001,isAdmin:false,banLogin:false});
  const first=await accounts.list();
  first[0].name='changed by a caller';
  assert.equal((await accounts.list())[0].name,'Sam','callers get copies');
  const id=made.id??made.user?.id??first[0].id;
  await accounts.update(id,{name:'Samuel'},()=>true,()=>{});
  assert.equal((await accounts.list()).find(a=>a.id===id).name,'Samuel','an update is seen at once');
  await accounts.ban(id,true,()=>204,()=>{});
  assert.equal((await accounts.list()).find(a=>a.id===id).banLogin,true,'a ban is seen at once');
});
