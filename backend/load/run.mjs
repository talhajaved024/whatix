// Load test: many people using Whatix at once, with every feature in use.
//
//   node load/run.mjs [--users 1000] [--steady 180] [--peak 120] [--workers 4] [--profile] [--latency 40]
//
// Runs entirely on this computer, never against a real server: a mock WhatsApp
// (WAHA) server answering with --latency ms of delay, and the real backend
// (through load/server-wrapper.mjs) with a fresh temporary database. It seeds
// three realms (the Super Admin's organisation and two Outsiders, each with its
// own numbers, admins, regular users, customers, CRM records and tasks), then
// load/worker.mjs processes play the people:
//   1. sign-in storm: everyone signs in within the ramp (one minute by default),
//      opens the app (profile, numbers, names, reminders, tasks, the chat list)
//      and keeps live events (SSE) and team chat (WebSocket) open;
//   2. steady: each person acts every 3 to 8 seconds;
//   3. peak: each person acts every 0.5 to 2 seconds.
// Actions follow how the app is used: the chat list, reading and sending
// messages, marking seen, the CRM board, dashboard and calendar, reminders,
// follow-ups, stage moves, tasks, notifications, personal names, team chat,
// and for admins the admin chat list, users and assignments.
// Results: per action and phase the count, errors and latency percentiles; the
// server's event-loop delay, CPU and memory over time; written to
// load/results/<time>.json and .md (and a CPU profile with --profile).
import {createServer} from 'node:http';
import {spawn,fork} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir,cpus} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline';
import {WebSocketServer} from 'ws';

const here=dirname(fileURLToPath(import.meta.url));
const arg=(name,fallback)=>{const i=process.argv.indexOf('--'+name);return i<0?fallback:process.argv[i+1]===undefined||process.argv[i+1].startsWith('--')?true:process.argv[i+1];};
const USERS=Number(arg('users',1000)),STEADY=Number(arg('steady',180)),PEAK=Number(arg('peak',120)),RAMP=Number(arg('ramp',60));
const WORKERS=Number(arg('workers',4)),LATENCY=Number(arg('latency',40)),PROFILE=!!arg('profile',false),CUSTOMERS=Number(arg('customers',10));
const INCOMING=Number(arg('incoming',20)); // customer messages per second arriving over WAHA's event socket
const log=(...a)=>console.log(new Date().toISOString().slice(11,19),...a);

// ---------------------------------------------------------------- mock WAHA
const numbers={'realm-main':'15550001111','home-two':'15550001112','a-one':'15550002221','b-one':'15550003331'};
const row=name=>({name,status:'WORKING',me:{id:numbers[name]+'@c.us',pushName:name}});
const customerPhone=n=>923000000000+n;
const messages=chatId=>Array.from({length:20},(_,i)=>({id:(i%2?'true_':'false_')+chatId+'_3EB0'+String(i).padStart(16,'0'),timestamp:Math.floor(Date.now()/1000)-i*60,
  fromMe:i%2===1,from:i%2?numbers['realm-main']+'@c.us':chatId,to:i%2?chatId:numbers['realm-main']+'@c.us',body:'Message '+i+' about the order and delivery times, thank you.',hasMedia:false,ack:2}));
let wahaCalls=0;
// Each number's own chats: the customers assigned on it (filled while seeding).
const sessionChats=new Map(Object.keys(numbers).map(name=>[name,[]]));
const waha=createServer((req,res)=>{
  wahaCalls++;
  const path=req.url.split('?')[0];
  const reply=(body,type='application/json')=>setTimeout(()=>{res.setHeader('Content-Type',type);res.end(typeof body==='string'?body:JSON.stringify(body));},LATENCY);
  if(path==='/api/sessions')return reply(Object.keys(numbers).map(row));
  const session=/^\/api\/sessions\/([\w-]+)(\/me)?$/.exec(path);
  if(session && numbers[session[1]])return reply(session[2]?row(session[1]).me:row(session[1]));
  if(/^\/api\/[\w-]+\/chats\/overview$/.test(path)){
    const q=new URL(req.url,'http://x').searchParams,offset=Number(q.get('offset')||0),limit=Math.min(Number(q.get('limit')||100),500);
    const own=sessionChats.get(path.split('/')[2])??[];
    return reply(own.slice(offset,offset+limit).map((phone,i)=>{const id=phone+'@c.us';
      return {id,name:null,picture:null,lastMessage:{id:'false_'+id+'_X',timestamp:Math.floor(Date.now()/1000)-i,body:'Last message',fromMe:false}};}));
  }
  const chat=/^\/api\/[\w-]+\/chats\/([^/]+)\/messages/.exec(path);
  if(chat && req.method==='GET')return reply(messages(decodeURIComponent(chat[1])));
  if(/^\/api\/send/.test(path))return reply({id:'true_x_'+randomUUID().slice(0,12)});
  if(/^\/api\/files\//.test(path))return reply('jpeg','image/jpeg');
  if(/\/labels/.test(path))return reply([]);
  reply(req.method==='GET'?'[]':'{}');
});
// WAHA's event socket (/ws?session=…): the backend keeps one per number, and a
// live stream (SSE) lasts only while it is open. Incoming customer messages are
// pushed through it during the run (--incoming per second, over all numbers).
const eventSockets=new Map(); // session -> Set of sockets
const wss=new WebSocketServer({server:waha,path:'/ws'});
wss.on('connection',(socket,req)=>{
  const session=new URL(req.url,'http://x').searchParams.get('session');
  if(!eventSockets.has(session))eventSockets.set(session,new Set());
  eventSockets.get(session).add(socket);
  socket.on('close',()=>eventSockets.get(session)?.delete(socket));
  socket.on('error',()=>{});
});
let incomingSent=0;
function pushIncoming(session,phone){
  const from=phone+'@c.us',event={event:'message',session,payload:{id:'false_'+from+'_3EB0'+randomUUID().replace(/-/g,'').slice(0,16).toUpperCase(),
    timestamp:Math.floor(Date.now()/1000),from,to:numbers[session]+'@c.us',fromMe:false,body:'Hello, is my order ready?',hasMedia:false,ack:1}};
  const text=JSON.stringify(event);
  for(const socket of eventSockets.get(session)??[])if(socket.readyState===1){socket.send(text);incomingSent++;}
}
waha.listen(0,'127.0.0.1');await once(waha,'listening');

// ---------------------------------------------------------------- backend
const directory=await mkdtemp(join(tmpdir(),'whatix-load-'));
const stamp=new Date().toISOString().replace(/[:.]/g,'-').slice(0,19);
const results=join(here,'results');await mkdir(results,{recursive:true});
const password='Load-'+randomUUID();
const ORIGIN='http://127.0.0.1:5199';
const server=fork(join(here,'server-wrapper.mjs'),[],{cwd:directory,silent:true,
  execArgv:PROFILE?['--cpu-prof','--cpu-prof-dir',results,'--cpu-prof-name','profile-'+stamp+'.cpuprofile']:[],
  env:{...process.env,PORT:'0',NODE_ENV:'test',AWAY_REPLIES_ENABLED:'false',BUSY_REPLIES_ENABLED:'false',
    ADMIN_USERNAME:'tester',ADMIN_PASSWORD:password,USER_WORKBOOK_PATH:join(directory,'users.xlsx'),WHATIX_DB_PATH:join(directory,'whatix.db'),
    APP_USERS_JSON:'[]',JWT_ACCESS_SECRET:randomUUID()+randomUUID(),JWT_REFRESH_SECRET:randomUUID()+randomUUID(),
    WAHA_API_KEY:'fixture',WAHA_URL:'http://127.0.0.1:'+waha.address().port,WAHA_SESSION:'realm-main',FRONTEND_ORIGIN:ORIGIN,
    // As in production (backend/Dockerfile).
    UV_THREADPOOL_SIZE:process.env.UV_THREADPOOL_SIZE??'16'}});
const serverErrors=[];
server.stderr.on('data',chunk=>{const text=String(chunk).trim();if(text)serverErrors.push(text.slice(0,300));});
const [line]=await once(createInterface({input:server.stdout}),'line');
const port=Number(line.match(/listening on (\d+)/)[1]),base='http://127.0.0.1:'+port+'/api';
log('backend on',port,'· mock WAHA latency',LATENCY+'ms');
const samples=[];let phase='seed';
server.on('message',m=>{if(m?.type==='sample')samples.push({...m,phase});});

// ---------------------------------------------------------------- seeding (through the API, as people would)
async function signIn(username){
  const r=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({credentials:Buffer.from(JSON.stringify({username,password})).toString('base64')})});
  if(r.status!==200){const text=await r.text();throw Error('sign-in '+username+' '+r.status+' '+text);}
  return r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
}
async function call(cookie,method,path,body,phone){
  const r=await fetch(base+path,{method,headers:{Cookie:cookie,'Content-Type':'application/json',...(phone?{'X-Campaign-Phone':phone}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  const text=await r.text();let json=null;try{json=JSON.parse(text);}catch{}
  if(r.status>=300)throw Error(method+' '+path+' '+r.status+' '+text.slice(0,200));
  return json;
}
// New accounts choose their own password at the first sign-in: done once, then back to the shared one.
async function firstSignIn(username){
  const temporary=await signIn(username);
  await call(temporary,'POST','/auth/password',{currentPassword:password,newPassword:password+'-x'});
  const again=await (async()=>{const r=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({credentials:Buffer.from(JSON.stringify({username,password:password+'-x'})).toString('base64')})});
    if(r.status!==200)throw Error('second sign-in '+username+' '+r.status+' '+await r.text());return r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');})();
  await call(again,'POST','/auth/password',{currentPassword:password+'-x',newPassword:password});
  await fetch(base+'/auth/logout',{method:'POST',headers:{Cookie:again}});
}
async function pool(items,size,work){
  let next=0,done=0;
  await Promise.all(Array.from({length:size},async()=>{while(next<items.length){const i=next++;await work(items[i],i);if(++done%500===0)log('  ',done,'/',items.length);}}));
}
const inbox=s=>s==='realm-main'?'':'/inboxes/'+s+'/api';
const started=Date.now();
const boss=await signIn('tester');
const realms=[
  {key:'home',owner:'tester',sessions:['realm-main','home-two'],users:Math.round(USERS*0.7),admins:10},
  {key:'a',owner:'outa',sessions:['a-one'],users:Math.round(USERS*0.15),admins:2},
  {key:'b',owner:'outb',sessions:['b-one'],users:USERS-Math.round(USERS*0.7)-Math.round(USERS*0.15),admins:2},
];
let phoneSeed=0;const people=[];
for(const r of realms){
  if(r.key!=='home'){
    await call(boss,'POST','/admin/users',{username:r.owner,password,name:'Owner '+r.key.toUpperCase(),phoneNumber:923100000000+(++phoneSeed),category:'outsider',sessions:r.sessions});
    await firstSignIn(r.owner);
  }
  r.cookie=r.key==='home'?boss:await signIn(r.owner);
  const admins=Array.from({length:r.admins},(_,i)=>({username:r.key+'admin'+i,admin:true,realm:r.key,session:r.sessions[i%r.sessions.length]}));
  const users=Array.from({length:r.users},(_,i)=>({username:r.key+'user'+i,admin:false,realm:r.key,session:r.sessions[i%r.sessions.length]}));
  log('seeding realm',r.key+':',admins.length,'admins,',users.length,'users');
  await pool([...admins,...users],16,async p=>{
    const made=await call(r.cookie,'POST','/admin/users',{username:p.username,password,name:p.username.replace(/(\d+)$/,' $1').replace(/^./,c=>c.toUpperCase()),
      phoneNumber:923100000000+(++phoneSeed),...(p.admin?{category:'admin',sessions:r.sessions}:{})});
    p.id=made.id;
    await firstSignIn(p.username);
  });
  // Numbers, customers, CRM lists and tasks.
  r.projects=[];r.campaigns=[];
  for(let i=0;i<5;i++){r.projects.push(await call(r.cookie,'POST','/crm/projects',{name:'Project '+r.key+' '+i}));r.campaigns.push(await call(r.cookie,'POST','/crm/campaigns',{code:'CMP-'+r.key.toUpperCase()+'-'+i}));}
  await pool(users,16,async p=>{
    await call(r.cookie,'PUT',inbox(p.session)+'/campaign-grants/'+p.id,{labels:null},numbers[p.session]);
    p.customers=[];
    for(let c=0;c<CUSTOMERS;c++){
      const phone=customerPhone(people.length*0+users.indexOf(p)*CUSTOMERS+c+(r.key==='home'?0:r.key==='a'?3_000_000:6_000_000));
      await call(r.cookie,'POST',inbox(p.session)+'/campaign-contacts',{phoneNumber:phone,username:p.username},numbers[p.session]);
      p.customers.push(phone);sessionChats.get(p.session).push(phone);
    }
    await call(r.cookie,'POST','/tasks',{title:'Follow up the '+p.username+' leads',assigneeId:p.id,priority:'normal'});
  });
  for(const [i,item] of r.projects.entries())await call(r.cookie,'PUT','/crm/projects/'+item.id+'/users',{userIds:users.filter((_,n)=>n%5===i).map(p=>p.id)});
  for(const [i,item] of r.campaigns.entries())await call(r.cookie,'PUT','/crm/campaigns/'+item.id+'/users',{userIds:users.filter((_,n)=>n%5===i).map(p=>p.id)});
  people.push(...admins.map(p=>({...p,customers:users.filter(u=>u.session===p.session).slice(0,10).flatMap(u=>u.customers??[]).slice(0,CUSTOMERS)})),...users);
}
log('seeded',people.length,'accounts and',people.reduce((n,p)=>n+(p.admin?0:p.customers.length),0),'customers in',Math.round((Date.now()-started)/1000)+'s');

// ---------------------------------------------------------------- run
const t0=Date.now()+3000,plan={t0,rampEnd:t0+RAMP*1000,steadyEnd:t0+(RAMP+STEADY)*1000,peakEnd:t0+(RAMP+STEADY+PEAK)*1000};
const phaseAt=t=>t<plan.rampEnd?'ramp':t<plan.steadyEnd?'steady':t<plan.peakEnd?'peak':'done';
// Customers writing in: spread over every number, to customers assigned to someone.
const customersOf=new Map();
for(const p of people)if(!p.admin)customersOf.set(p.session,[...(customersOf.get(p.session)??[]),...p.customers]);
const sessionsWithCustomers=[...customersOf.keys()];
let incomingTimer=null;
setTimeout(()=>{incomingTimer=setInterval(()=>{
  for(let i=0;i<Math.max(1,Math.round(INCOMING/10));i++){const s=sessionsWithCustomers[Math.floor(Math.random()*sessionsWithCustomers.length)],list=customersOf.get(s);pushIncoming(s,list[Math.floor(Math.random()*list.length)]);}
},100);},Math.max(0,t0-Date.now()));
const ticker=setInterval(()=>{const p=phaseAt(Date.now());if(p!==phase){phase=p;log('phase:',p);}},250);
// A probe that is not part of the load: how long a trivial request takes (queueing in the event loop).
const probe=[];
const prober=setInterval(async()=>{const s=performance.now();try{await fetch(base+'/health');probe.push({phase,ms:performance.now()-s});}catch{probe.push({phase,ms:-1});}},500);
const shares=Array.from({length:WORKERS},()=>[]);people.forEach((p,i)=>shares[i%WORKERS].push(p));
const workerResults=await Promise.all(shares.map((share,i)=>new Promise((resolve,reject)=>{
  const w=fork(join(here,'worker.mjs'),[],{stdio:['ignore','inherit','inherit','ipc']});
  w.send({type:'start',base,origin:ORIGIN,password,plan,people:share.map(p=>({...p,prefix:inbox(p.session),phone:numbers[p.session]})),worker:i});
  w.on('message',m=>{if(m.type==='done')resolve(m);if(m.type==='log')log('[w'+i+']',m.text);});
  w.on('exit',code=>{if(code)reject(Error('worker '+i+' exited '+code));});
})));
clearInterval(ticker);clearInterval(prober);clearInterval(incomingTimer);phase='done';

// ---------------------------------------------------------------- report
const pct=(sorted,p)=>sorted.length?sorted[Math.min(sorted.length-1,Math.floor(sorted.length*p))]:0;
const table={};
for(const w of workerResults)for(const [key,entry] of Object.entries(w.stats)){
  const t=table[key]??={durations:[],errors:{},count:0};
  t.durations.push(...entry.durations);t.count+=entry.count;
  for(const [status,n] of Object.entries(entry.errors))t.errors[status]=(t.errors[status]??0)+n;
}
const rows=Object.entries(table).map(([key,t])=>{
  const sorted=t.durations.sort((a,b)=>a-b),errors=Object.values(t.errors).reduce((a,b)=>a+b,0);
  const [ph,action]=key.split('|');
  return {phase:ph,action,count:t.count,errors,errorsBy:t.errors,p50:pct(sorted,.5),p95:pct(sorted,.95),p99:pct(sorted,.99),max:sorted.at(-1)??0};
}).sort((a,b)=>a.phase.localeCompare(b.phase)||b.count-a.count);
const phaseSummary=['ramp','steady','peak'].map(ph=>{
  const rs=rows.filter(r=>r.phase===ph),secs=ph==='ramp'?RAMP:ph==='steady'?STEADY:PEAK,ss=samples.filter(s=>s.phase===ph),pr=probe.filter(p=>p.phase===ph&&p.ms>=0).map(p=>p.ms).sort((a,b)=>a-b);
  const all=workerResults.flatMap(w=>Object.entries(w.stats).filter(([k])=>k.startsWith(ph+'|')).flatMap(([,e])=>e.durations)).sort((a,b)=>a-b);
  return {phase:ph,requests:rs.reduce((n,r)=>n+r.count,0),perSecond:Math.round(rs.reduce((n,r)=>n+r.count,0)/secs),errors:rs.reduce((n,r)=>n+r.errors,0),
    p50:pct(all,.5),p95:pct(all,.95),p99:pct(all,.99),
    loopP99MaxMs:Math.max(0,...ss.map(s=>s.loopP99Ms)),loopMeanMs:ss.length?ss.reduce((n,s)=>n+s.loopMeanMs,0)/ss.length:0,
    cpuMeanPercent:ss.length?ss.reduce((n,s)=>n+s.cpuPercent,0)/ss.length:0,cpuMaxPercent:Math.max(0,...ss.map(s=>s.cpuPercent)),
    rssMaxMb:Math.max(0,...ss.map(s=>s.rssMb)),heapMaxMb:Math.max(0,...ss.map(s=>s.heapMb)),healthP50:pct(pr,.5),healthP99:pct(pr,.99)};
});
const live=workerResults.reduce((a,w)=>({sse:a.sse+w.live.sse,ws:a.ws+w.live.ws,sseEvents:a.sseEvents+w.live.sseEvents,wsMessages:a.wsMessages+w.live.wsMessages,
  sseDropped:a.sseDropped+w.live.sseDropped,wsDropped:a.wsDropped+w.live.wsDropped,signedIn:a.signedIn+w.live.signedIn}),{sse:0,ws:0,sseEvents:0,wsMessages:0,sseDropped:0,wsDropped:0,signedIn:0});
const report={stamp,users:people.length,config:{USERS,STEADY,PEAK,RAMP,WORKERS,LATENCY,CUSTOMERS,INCOMING},live,wahaCalls,incomingSent,phaseSummary,rows,
  samples:samples.map(({type,...s})=>s),serverErrors:serverErrors.slice(0,50)};
await writeFile(join(results,stamp+'.json'),JSON.stringify(report,null,1));
const f=n=>typeof n==='number'?(Number.isInteger(n)?String(n):n.toFixed(1)):String(n);
const md=['# Load test '+stamp,'',people.length+' accounts ('+USERS+' regular users + admins), '+WORKERS+' worker processes, mock WAHA latency '+LATENCY+' ms, '+CUSTOMERS+' customers per user, '+INCOMING+' incoming customer messages per second ('+incomingSent+' pushed).','',
  'Signed in: '+live.signedIn+' · live streams open at the end: '+live.sse+' SSE, '+live.ws+' team chat · dropped: '+live.sseDropped+' SSE, '+live.wsDropped+' WS · events received: '+live.sseEvents+' SSE, '+live.wsMessages+' WS','',
  '| Phase | Requests | Req/s | Errors | p50 ms | p95 ms | p99 ms | Loop p99 max ms | CPU mean % | CPU max % | RSS max MB | Health p99 ms |','|---|---|---|---|---|---|---|---|---|---|---|---|',
  ...phaseSummary.map(p=>'| '+[p.phase,p.requests,p.perSecond,p.errors,p.p50,p.p95,p.p99,p.loopP99MaxMs,p.cpuMeanPercent,p.cpuMaxPercent,p.rssMaxMb,p.healthP99].map(f).join(' | ')+' |'),'',
  '| Phase | Action | Count | Errors | p50 | p95 | p99 | max |','|---|---|---|---|---|---|---|---|',
  ...rows.map(r=>'| '+[r.phase,r.action,r.count,r.errors+(r.errors?' '+JSON.stringify(r.errorsBy):''),r.p50,r.p95,r.p99,r.max].map(f).join(' | ')+' |'),'',
  serverErrors.length?'Server stderr (first lines):\n\n```\n'+serverErrors.slice(0,15).join('\n')+'\n```':'Server stderr: none.'].join('\n');
await writeFile(join(results,stamp+'.md'),md);
log('report:',join(results,stamp+'.md'));
console.log('\n'+md.split('\n').slice(0,12).join('\n'));
const sqlReport=new Promise(resolve=>{server.on('message',m=>{if(m?.type==='sql')resolve(m.top);});setTimeout(()=>resolve([]),15000);});
server.send('stop');
const sqlTop=await sqlReport;
await once(server,'exit').catch(()=>{});
await writeFile(join(results,stamp+'.json'),JSON.stringify({...report,sqlTop},null,1));
const sqlRows=sqlTop.slice(0,20).map(q=>'| '+(q.totalMs/1000).toFixed(1)+' | '+q.count+' | '+q.meanMs.toFixed(1)+' | '+q.maxMs.toFixed(0)+' | `'+q.sql.replaceAll('|','\\|').slice(0,160)+'` |');
await writeFile(join(results,stamp+'.md'),[md,'','## Slowest SQL by total time','','| Total s | Count | Mean ms | Max ms | Statement |','|---|---|---|---|---|',...sqlRows].join('\n'));
log('SQL statements recorded:',sqlTop.length);
wss.close();waha.close();await rm(directory,{recursive:true,force:true}).catch(()=>{});
process.exit(0);
