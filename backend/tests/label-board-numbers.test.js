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

// The CRM board through the real server: each WhatsApp number answers with its own
// labels and customers only, also when two numbers use the same label ID, and
// whichever number was read first. WhatsApp is asked about that number alone.
test('the label board of a number holds only that number\'s labels', {timeout:60000}, async t => {
  const numbers={main:'15550001111',second:'15550002222'};
  const labels={main:[{id:'1',name:'Main hot',color:1},{id:'2',name:'Main paid',color:2}],second:[{id:'1',name:'Second leads',color:3},{id:'7',name:'Second vip',color:4}]};
  const members={main:{1:['923001111111@c.us'],2:['923001111112@c.us']},second:{1:['923002222221@c.us'],7:['923002222222@c.us']}};
  const row=name=>({name,status:'WORKING',me:{id:numbers[name]+'@c.us'}});
  const asked=[];
  const waha=createServer((req,res)=>{
    const path=req.url.split('?')[0];
    if(req.url==='/api/sessions?all=true')return res.end(JSON.stringify(Object.keys(numbers).map(row)));
    let m=/^\/api\/sessions\/([\w-]+)$/.exec(path);
    if(m && numbers[m[1]])return res.end(JSON.stringify(row(m[1])));
    m=/^\/api\/([\w-]+)\/labels$/.exec(path);
    if(m && labels[m[1]]){asked.push(path);return res.end(JSON.stringify(labels[m[1]]));}
    m=/^\/api\/([\w-]+)\/labels\/(\w+)\/chats$/.exec(path);
    if(m && members[m[1]]){asked.push(path);return res.end(JSON.stringify((members[m[1]][m[2]]||[]).map(id=>({id}))));}
    if(path.endsWith('/chats/overview'))return res.end('[]');
    res.writeHead(404);res.end('{}');
  });
  waha.listen(0,'127.0.0.1');await once(waha,'listening');
  t.after(()=>waha.close());
  const directory=await mkdtemp(join(tmpdir(),'wa-label-numbers-'));
  const password=randomUUID();
  const child=spawn(process.execPath,['src/server.js'],{env:{...process.env,PORT:'0',NODE_ENV:'test',AWAY_REPLIES_ENABLED:'false',BUSY_REPLIES_ENABLED:'false',
    ADMIN_USERNAME:'tester',ADMIN_PASSWORD:password,USER_WORKBOOK_PATH:join(directory,'users.xlsx'),WHATIX_DB_PATH:join(directory,'whatix.db'),
    APP_USERS_JSON:'[]',JWT_ACCESS_SECRET:randomUUID(),JWT_REFRESH_SECRET:randomUUID(),
    WAHA_API_KEY:'fixture',WAHA_URL:'http://127.0.0.1:'+waha.address().port,WAHA_SESSION:'main'},stdio:['ignore','pipe','inherit']});
  t.after(async()=>{
    if(child.exitCode===null && child.signalCode===null){const exited=once(child,'exit');child.kill();await exited;}
    await rm(directory,{recursive:true,force:true});
  });
  const [line]=await once(createInterface({input:child.stdout}),'line');
  const base='http://127.0.0.1:'+line.match(/listening on (\d+)/)[1]+'/api';
  const login=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({credentials:Buffer.from(JSON.stringify({username:'tester',password})).toString('base64')})});
  assert.equal(login.status,200);
  const Cookie=login.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
  const board=async path=>{
    const response=await fetch(base+path,{headers:{Cookie}});
    assert.equal(response.status,200,path);
    const body=await response.json();
    return {account:body.account,labels:body.labels.map(label=>[label.id,label.name,label.members.map(member=>member.phone)])};
  };
  const main={account:numbers.main,labels:[['1','Main hot',['923001111111']],['2','Main paid',['923001111112']]]};
  const second={account:numbers.second,labels:[['1','Second leads',['923002222221']],['7','Second vip',['923002222222']]]};
  assert.deepEqual(await board('/inboxes/second/api/label-board'),second);
  assert.deepEqual(await board('/label-board'),main);
  assert.deepEqual(await board('/inboxes/main/api/label-board'),main);
  // Both at once, and again from the kept copies.
  assert.deepEqual(await Promise.all([board('/inboxes/main/api/label-board'),board('/inboxes/second/api/label-board')]),[main,second]);
  assert.deepEqual(await board('/inboxes/second/api/label-board'),second);
  // One read of each number, each about itself.
  assert.deepEqual(asked.sort(),['/api/main/labels','/api/main/labels/1/chats','/api/main/labels/2/chats','/api/second/labels','/api/second/labels/1/chats','/api/second/labels/7/chats']);
});
