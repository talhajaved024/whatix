import assert from 'node:assert/strict';
import test from 'node:test';
import {testDatabase} from './test-database.js';
import {records} from '../src/sqlite.js';
import {numberHealth} from '../src/number-health.js';

const quiet={warn(){}};

test('a number out of WORKING is reported after the grace period, FAILED at once, and recovery clears it', async t=>{
  const store=records(await testDatabase(t),'number-health');
  let now=1_000_000;
  let rows=[{name:'MAIN',status:'WORKING',me:{id:'923000000001@c.us'}},{name:'HOPE1',status:'WORKING',me:{id:'923000000002@c.us'}}];
  const directory=async({fresh})=>{assert.equal(fresh,true);return rows;};
  const health=await numberHealth({directory,store,graceMs:90_000,now:()=>now,log:quiet});

  await health.check();
  assert.deepEqual(health.report().numbers,[]);
  assert.equal(health.report().total,2);

  // HOPE1 drops to the QR screen: not reported during the grace period.
  now+=30_000;
  rows=[rows[0],{name:'HOPE1',status:'SCAN_QR_CODE',me:null}];
  await health.check();
  assert.deepEqual(health.report().numbers,[]);

  now+=90_000;
  await health.check();
  const [down]=health.report().numbers;
  assert.equal(down.name,'HOPE1');
  assert.equal(down.status,'SCAN_QR_CODE');
  assert.equal(down.phone,'923000000002');           // remembered from when it worked
  assert.equal(down.since,1_030_000);
  assert.equal(down.lastWorkingAt,1_000_000);

  // FAILED is reported straight away.
  rows=[{name:'MAIN',status:'FAILED',me:null},rows[1]];
  await health.check();
  assert.deepEqual(health.report().numbers.map(row=>row.name),['HOPE1','MAIN']);

  // A restart of the backend keeps when it went down.
  const again=await numberHealth({directory,store,graceMs:90_000,now:()=>now,log:quiet});
  assert.equal(again.report().numbers.find(row=>row.name==='HOPE1').since,1_030_000);

  // Both reconnect: nothing to report.
  rows=[{name:'MAIN',status:'WORKING',me:{id:'923000000001@c.us'}},{name:'HOPE1',status:'WORKING',me:{id:'923000000002@c.us'}}];
  await again.check();
  assert.deepEqual(again.report().numbers,[]);
});

test('a deleted number is forgotten, and WAHA not answering is reported after the grace period', async t=>{
  const store=records(await testDatabase(t),'number-health');
  let now=0,fail=false;
  let rows=[{name:'MAIN',status:'WORKING'},{name:'OLD',status:'STOPPED'}];
  const health=await numberHealth({directory:async()=>{if(fail)throw Error('down');return rows;},store,graceMs:60_000,now:()=>now,log:quiet});
  await health.check();
  now=60_000;
  await health.check();
  assert.deepEqual(health.report().numbers.map(row=>row.name),['OLD']);

  rows=[rows[0]];
  await health.check();
  assert.deepEqual(health.report().numbers,[]);
  assert.deepEqual(await store.keys(),['MAIN']);

  fail=true;
  now=100_000;
  await health.check();
  assert.equal(health.report().waha.ok,true);         // still within the grace period
  now=170_000;
  await health.check();
  assert.deepEqual(health.report().waha,{ok:false,since:100_000});
  fail=false;
  await health.check();
  assert.deepEqual(health.report().waha,{ok:true,since:null});
});
