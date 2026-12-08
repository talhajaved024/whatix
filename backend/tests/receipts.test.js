import assert from 'node:assert/strict';
import test from 'node:test';
import { testDatabase } from './test-database.js';
import { imageInfo, receiptImage, MAX_BYTES } from '../src/receipts.js';
import { state, subscriptionStore } from '../src/subscriptions.js';

// Headers only: enough for the size check, which never decodes the picture.
export const jpeg=(w,h)=>Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xe0,0,16]),Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0','latin1'),
  Buffer.from([0xff,0xc0,0,17,8,h>>8,h&255,w>>8,w&255,3]),Buffer.alloc(40)]);
const png=(w,h)=>{const b=Buffer.alloc(45);Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,13]).copy(b);b.write('IHDR',12,'ascii');b.writeUInt32BE(w,16);b.writeUInt32BE(h,20);return b;};
const webp=(chunk,w,h)=>{
  const b=Buffer.alloc(40);b.write('RIFF',0,'ascii');b.writeUInt32LE(32,4);b.write('WEBP',8,'ascii');b.write(chunk,12,'ascii');
  if(chunk==='VP8X'){b.writeUIntLE(w-1,24,3);b.writeUIntLE(h-1,27,3);}
  if(chunk==='VP8L'){b[20]=0x2f;b.writeUInt32LE(((w-1)|((h-1)<<14))>>>0,21);}
  if(chunk==='VP8 '){b.writeUInt16LE(w,26);b.writeUInt16LE(h,28);}
  return b;
};

test('a receipt is a JPEG, PNG or WebP picture of a sane size, known by its bytes', () => {
  assert.deepEqual(imageInfo(jpeg(1200,1600)),{mime:'image/jpeg',width:1200,height:1600});
  assert.deepEqual(imageInfo(png(800,600)),{mime:'image/png',width:800,height:600});
  for(const chunk of ['VP8X','VP8L','VP8 '])assert.deepEqual(imageInfo(webp(chunk,640,480)),{mime:'image/webp',width:640,height:480},chunk);
  // Anything else, whatever it is called: SVG, HTML, a PDF, cut-off or empty bytes.
  for(const bad of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>'),Buffer.from('<html><script>x</script></html>'.repeat(2)),
    Buffer.from('%PDF-1.7 '+'x'.repeat(40)),jpeg(10,10).subarray(0,12),Buffer.alloc(0),'not a buffer'])
    assert.equal(imageInfo(bad),null);
  assert.equal(receiptImage(jpeg(1200,1600)).mime,'image/jpeg');
  assert.throws(()=>receiptImage(Buffer.from('<svg></svg>'.repeat(5))),{status:400});
  // A small file claiming a gigantic picture would freeze the viewer's browser.
  assert.throws(()=>receiptImage(png(60000,60000)),{status:400});
  assert.throws(()=>receiptImage(jpeg(0,100)),{status:400});
  assert.throws(()=>receiptImage(Buffer.concat([jpeg(100,100),Buffer.alloc(MAX_BYTES)])),{status:413});
});

test('receipts: with a renewal request, filed by the renewal, gone with what they belong to', async t => {
  const db=await testDatabase(t);
  let now=Date.parse('2026-03-01T10:00:00.000Z');
  const store=subscriptionStore(db,{clock:()=>now});
  const realm=async name=>db.use(async s=>{
    const made=await s.run("INSERT INTO users(NAME,USER_NAME,PASSWORD,BAN_LOGIN,IS_ADMIN) VALUES(?,?,'x',0,1)",[name,name]);
    await s.run('UPDATE users SET REALM=ID WHERE ID=?',[made.id]);
    return made.id;
  });
  const id=await realm('out'),other=await realm('other');
  for(const r of [id,other])await db.transaction(s=>store.startIn(s,r,'boss'));
  const pic=receiptImage(jpeg(1000,1400));
  const count=()=>db.use(async s=>(await s.get('SELECT COUNT(*) AS n FROM subscription_receipts')).n);
  now+=12*86400000;   // 3 days left: the owner may ask
  await assert.rejects(store.attachRequestReceipt(id,pic,'out'),{status:409});           // no request yet
  // On a demo, the request is for more demo days unless the owner asks to pay: no receipt then.
  let row=await store.requestRenewal(id,{note:'More time please'});
  assert.equal(state(row,now).renewalRequest.kind,'demo');
  await assert.rejects(store.attachRequestReceipt(id,pic,'out'),{status:409});
  await assert.rejects(store.requestRenewal(id,{note:null,kind:'forever'}),{status:400});
  row=await store.requestRenewal(id,{note:null,kind:'renewal'});
  row=await store.attachRequestReceipt(id,pic,'out');
  const first=state(row,now).renewalRequest;
  assert.deepEqual([first.kind,first.note,typeof first.receipt.id],['renewal','More time please','number']);
  // One receipt per request: a new one replaces it.
  row=await store.attachRequestReceipt(id,pic,'out');
  const second=state(row,now).renewalRequest.receipt.id;
  assert.ok(second!==first.receipt.id);
  assert.equal(await count(),1);
  // Turned into a demo request, it loses the receipt.
  row=await store.requestRenewal(id,{note:null,kind:'demo'});
  assert.deepEqual([state(row,now).renewalRequest.receipt,await count()],[null,0]);
  // Renewing files the request's receipt under the renewal, where the history shows it.
  await store.requestRenewal(id,{note:null,kind:'renewal'});
  const sent=state(await store.attachRequestReceipt(id,pic,'out'),now).renewalRequest.receipt.id;
  row=await store.renew(id,{months:1,amount:'5000 PKR'},'boss');
  const [renewed]=await store.history(id);
  assert.deepEqual([renewed.kind,renewed.receiptId,state(row,now).renewalRequest],['renewed',sent,null]);
  const stored=await store.receipt(id,sent);
  assert.deepEqual([stored.mime,stored.size,Buffer.compare(stored.data,pic.data)],['image/jpeg',pic.data.length,0]);
  assert.equal(await store.receipt(other,sent),undefined);                             // another realm's: not found
  // A realm that has paid cannot ask for demo days.
  now=Date.parse(row.endsAt)-86400000;
  await assert.rejects(store.requestRenewal(id,{note:null,kind:'demo'}),{status:409});
  // The Super Admin files receipts under paid entries only, of that realm.
  const history=await store.history(id);
  const demo=history.find(e=>e.kind==='demo_started');
  await assert.rejects(store.attachEventReceipt(id,demo.id,pic,'boss'),{status:409});
  await assert.rejects(store.attachEventReceipt(other,renewed.id,pic,'boss'),{status:404});
  await store.attachEventReceipt(id,renewed.id,pic,'boss');                            // replaces the owner's
  const replaced=(await store.history(id))[0].receiptId;
  assert.ok(replaced!==sent);
  assert.equal(await store.receipt(id,sent),undefined);
  await store.removeEventReceipt(id,renewed.id);
  await assert.rejects(store.removeEventReceipt(id,renewed.id),{status:404});
  assert.equal((await store.history(id))[0].receiptId,null);
  // Anything else that answers a request deletes its receipt: a dismissal, demo days, the tag.
  await store.requestRenewal(id,{note:null});
  await store.attachRequestReceipt(id,pic,'out');
  await store.dismissRenewalRequest(id);
  assert.equal(await count(),0);
  // Receipts go with the Outsider.
  await store.requestRenewal(id,{note:null});
  await store.attachRequestReceipt(id,pic,'out');
  await store.renew(id,{months:1},'boss');
  assert.equal(await count(),1);
  await db.use(s=>s.run('DELETE FROM users WHERE ID=?',[id]));
  assert.equal(await count(),0);
});
