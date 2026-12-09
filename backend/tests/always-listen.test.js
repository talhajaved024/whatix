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
import { WebSocketServer } from 'ws';

// End to end: real server, mock WAHA, nobody with Whatix open. Messages that come
// while no browser is connected, and while the server itself is down, still count as
// unread when someone opens Whatix (the morning-after report).
test('unread counts include messages from while nobody had Whatix open and while the server was down',{timeout:30000},async t=>{
  const SESSION='listen-test',OWN='15550003333';
  const chats=new Map();   // chat id -> messages
  const add=(chat,id,ts,fromMe=false)=>{
    const list=chats.get(chat)??[];chats.set(chat,list);
    list.push({id,from:fromMe?OWN+'@c.us':chat,to:fromMe?chat:OWN+'@c.us',fromMe,timestamp:ts,body:'text '+id,type:'chat'});
  };
  const http=createServer((req,res)=>{
    const url=new URL(req.url,'http://localhost');
    res.setHeader('Content-Type','application/json');
    if(url.pathname==='/api/sessions/'+SESSION)return res.end(JSON.stringify({name:SESSION,status:'WORKING',me:{id:OWN+'@c.us'}}));
    if(url.pathname==='/api/sessions')return res.end(JSON.stringify([{name:SESSION,status:'WORKING',me:{id:OWN+'@c.us'}}]));
    if(url.pathname==='/api/'+SESSION+'/chats/overview'){
      const rows=[...chats].map(([id,list])=>({id,_chat:{t:Math.max(...list.map(m=>m.timestamp))},lastMessage:list.at(-1)}))
        .sort((a,b)=>b._chat.t-a._chat.t);
      const offset=Number(url.searchParams.get('offset')),limit=Number(url.searchParams.get('limit'));
      return res.end(JSON.stringify(rows.slice(offset,offset+limit)));
    }
    const m=new RegExp('^/api/'+SESSION+'/chats/([^/]+)/messages$').exec(url.pathname);
    if(m){
      const gte=Number(url.searchParams.get('filter.timestamp.gte')??0);
      return res.end(JSON.stringify((chats.get(decodeURIComponent(m[1]))??[]).filter(x=>x.timestamp>=gte).sort((a,b)=>b.timestamp-a.timestamp)));
    }
    res.writeHead(404);res.end('{}');
  });
  const waha=new WebSocketServer({server:http});
  http.listen(0,'127.0.0.1');await once(http,'listening');
  t.after(()=>{waha.close();http.close();});
  const directory=await mkdtemp(join(tmpdir(),'wa-listen-'));
  const password=randomUUID(),secrets={JWT_ACCESS_SECRET:randomUUID(),JWT_REFRESH_SECRET:randomUUID()};
  let child=null;
  async function start(){
    const connected=once(waha,'connection');
    child=spawn(process.execPath,['src/server.js'],{env:{...process.env,PORT:'0',NODE_ENV:'test',WAHA_ALWAYS_LISTEN:'on',ADMIN_USERNAME:'tester',ADMIN_PASSWORD:password,
      USER_WORKBOOK_PATH:join(directory,'users.xlsx'),WHATIX_DB_PATH:join(directory,'whatix.db'),...secrets,WAHA_API_KEY:'fixture',
      WAHA_URL:'http://127.0.0.1:'+http.address().port,WAHA_SESSION:SESSION,OLLAMA_MODEL:'',BUSY_REPLIES_ENABLED:'false'},stdio:['ignore','pipe','inherit']});
    const [line]=await once(createInterface({input:child.stdout}),'line');
    // The WAHA socket opens with no browser connected.
    await connected;
    return 'http://127.0.0.1:'+line.match(/listening on (\d+)/)[1]+'/api';
  }
  async function stop(){
    if(child && child.exitCode===null && child.signalCode===null){const exited=once(child,'exit');child.kill();await exited;}
  }
  t.after(async()=>{await stop();await rm(directory,{recursive:true,force:true});});
  const login=async base=>{
    const response=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({credentials:Buffer.from(JSON.stringify({username:'tester',password})).toString('base64')})});
    assert.equal(response.status,200);
    return response.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
  };
  const unread=async(base,Cookie)=>{
    const response=await fetch(base+'/chat-reads',{headers:{Cookie}});
    assert.equal(response.status,200);
    return (await response.json()).chats;
  };
  const until=async(read,ok)=>{for(let i=0;i<60;i++){const value=await read();if(ok(value))return value;await new Promise(r=>setTimeout(r,250));}return read();};

  let base=await start();
  let cookie=await login(base);
  const now=Math.floor(Date.now()/1000);
  assert.deepEqual(await unread(base,cookie),{});   // the starting point: nothing before it counts
  await fetch(base+'/auth/logout',{method:'POST',headers:{Cookie:cookie}});
  // Evening, nobody signed in or with Whatix open: a message arrives live.
  await new Promise(r=>setTimeout(r,1200));   // real times, after the starting point
  add('923001111111@c.us','a1',now+1);
  for(const socket of waha.clients)socket.send(JSON.stringify({session:SESSION,event:'message',payload:chats.get('923001111111@c.us')[0]}));
  await new Promise(r=>setTimeout(r,1000));   // written by the store in the background
  // Night: the server is down (a restart or deploy) while customers write, and the
  // phone's away message answers one of them.
  await stop();
  add('923001111111@c.us','a2',now+2);add('923001111111@c.us','a3',now+3);
  add('923001111111@c.us','auto',now+3,true);
  add('923002222222@c.us','b1',now+3);
  await new Promise(r=>setTimeout(r,1200));
  // Morning: the server is back, and someone opens Whatix.
  base=await start();
  cookie=await login(base);
  const chatsNow=await until(()=>unread(base,cookie),value=>value['923001111111']?.count===3 && value['923002222222']?.count===1);
  assert.equal(chatsNow['923001111111']?.count,3);
  assert.equal(chatsNow['923002222222']?.count,1);
  const status=await (await fetch(base+'/message-store',{headers:{Cookie:cookie}})).json();
  assert.equal(status.catchup?.lastError,null);
  assert.ok(status.catchup.chats>=2);
});
