// One load-test worker process (started by load/run.mjs): plays its share of the
// people. Each signs in during the ramp, opens the app as the browser does, keeps
// live events (SSE) and team chat (WebSocket) open, and acts until the end:
// every 3 to 8 s in the steady phase, every 0.5 to 2 s at the peak.
import WebSocket from 'ws';

const pick=items=>items[Math.floor(Math.random()*items.length)];
const sleep=ms=>new Promise(r=>setTimeout(r,Math.max(0,ms)));
const two=n=>String(n).padStart(2,'0');
const day=(d=new Date())=>d.getFullYear()+'-'+two(d.getMonth()+1)+'-'+two(d.getDate());
const clock=(d=new Date())=>two(d.getHours())+':'+two(d.getMinutes());
const weighted=list=>{const total=list.reduce((n,[w])=>n+w,0);let r=Math.random()*total;for(const [w,a] of list){if((r-=w)<0)return a;}return list.at(-1)[1];};

process.once('message',async({base,origin,password,plan,people})=>{
  const phaseAt=t=>t<plan.rampEnd?'ramp':t<plan.steadyEnd?'steady':t<plan.peakEnd?'peak':'done';
  const stats={};
  const record=(phase,action,ms,status)=>{
    const s=stats[phase+'|'+action]??={durations:[],errors:{},count:0};
    s.count++;s.durations.push(Math.round(ms));
    if(status>=400 || status===0)s.errors[status]=(s.errors[status]??0)+1;
  };
  const live={sse:0,ws:0,sseEvents:0,wsMessages:0,sseDropped:0,wsDropped:0,signedIn:0};
  const streams=[];

  async function request(vu,action,method,path,body,headers={}){
    const phase=phaseAt(Date.now()),start=performance.now();
    let status=0,json=null;
    try{
      const response=await fetch(base+path,{method,headers:{Cookie:vu.cookie,...(body!==undefined?{'Content-Type':'application/json'}:{}),...headers},
        body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
      status=response.status;
      const text=await response.text();
      try{json=JSON.parse(text);}catch{ /* not JSON */ }
    }catch{status=0;}
    if(phase!=='done')record(phase,action,performance.now()-start,status);
    return {status,json};
  }

  async function signIn(vu){
    const phase=phaseAt(Date.now()),start=performance.now();
    let status=0;
    try{
      const r=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({credentials:Buffer.from(JSON.stringify({username:vu.username,password})).toString('base64')})});
      status=r.status;
      vu.cookie=r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
      await r.text();
    }catch{status=0;}
    record(phase,'sign in',performance.now()-start,status);
    return status===200;
  }

  // Live events for this person's number, read to the end of the test.
  function openEvents(vu){
    const controller=new AbortController();streams.push(controller);
    (async()=>{
      try{
        const r=await fetch(base+vu.prefix+'/incoming-text',{headers:{Cookie:vu.cookie},signal:controller.signal});
        if(r.status!==200){live.sseDropped++;return;}
        live.sse++;
        const reader=r.body.getReader(),decoder=new TextDecoder();
        for(;;){const {done,value}=await reader.read();if(done)break;live.sseEvents+=(decoder.decode(value).match(/^data:/gm)||[]).length;}
        if(!controller.signal.aborted){live.sse--;live.sseDropped++;}
      }catch{if(!controller.signal.aborted){live.sseDropped++;}}
    })();
  }
  function openTeamChat(vu){
    const ws=new WebSocket(base.replace(/^http/,'ws')+'/team-chat',{headers:{Cookie:vu.cookie,Origin:origin}});
    vu.ws=ws;vu.contacts=[];
    ws.on('open',()=>{live.ws++;ws.send(JSON.stringify({type:'roster'}));});
    ws.on('message',raw=>{
      live.wsMessages++;
      try{const m=JSON.parse(String(raw));if(m.type==='contacts')vu.contacts=(m.contacts??[]).map(c=>c.id).filter(Number.isSafeInteger);}catch{}
    });
    ws.on('close',()=>{if(!vu.closing){live.ws--;live.wsDropped++;}});
    ws.on('error',()=>{});
  }

  const enc=phone=>encodeURIComponent(phone+'@c.us');
  async function act(vu){
    const s=vu.session,p=vu.prefix,chat=pick(vu.customers),client=vu.clients.length?pick(vu.clients):null;
    const userActions=[
      [15,()=>request(vu,'chat list','GET',p+'/'+s+'/chats/overview?limit=50')],
      [25,()=>request(vu,'read messages','GET',p+'/'+s+'/chats/'+enc(chat)+'/messages?limit=20')],
      [8,()=>request(vu,'send message','POST',p+'/sendText',{session:s,chatId:chat+'@c.us',text:'Thank you, we will deliver tomorrow.'})],
      [5,()=>request(vu,'mark seen','POST',p+'/sendSeen',{session:s,chatId:chat+'@c.us'})],
      [8,async()=>{const r=await request(vu,'crm board','GET','/crm/clients');if(Array.isArray(r.json?.clients))vu.clients=r.json.clients;}],
      [5,()=>request(vu,'dashboard','GET','/crm/summary')],
      [6,()=>{const now=new Date(),from=new Date(now.getFullYear(),now.getMonth(),1),to=new Date(now.getFullYear(),now.getMonth()+1,0);
        return request(vu,'calendar','GET','/crm/reminders?from='+day(from)+'&to='+day(to));}],
      [5,()=>request(vu,'due reminders','GET','/crm/reminders/due?at='+day()+'T'+clock())],
      [4,()=>request(vu,'tasks','GET','/tasks')],
      [3,()=>request(vu,'new tasks','GET','/tasks/unseen')],
      [2,()=>request(vu,'log follow-up','POST','/crm/followups',{session:s,phoneNumber:chat,action:pick(['call','message','meeting']),note:'Spoke about the order'})],
      [2,()=>request(vu,'add reminder','POST','/crm/reminders',{phoneNumber:chat,action:'call',note:'Call back about delivery',dueDate:day()})],
      [2,()=>client?request(vu,'move stage','PATCH','/crm/clients/'+client.id,{stage:pick(['new','interested','closed','waste'])}):request(vu,'crm board','GET','/crm/clients')],
      [3,()=>request(vu,'notifications','GET','/assignment-notices')],
      [2,()=>request(vu,'names','GET','/contact-aliases')],
      [1,()=>request(vu,'rename customer','PUT','/contact-aliases/'+chat,{name:'Customer '+String(chat).slice(-4)})],
      [4,async()=>{
        // Team chat: a message to one of their contacts (relayed live, nothing stored).
        if(vu.ws?.readyState===WebSocket.OPEN && vu.contacts.length){
          const phase=phaseAt(Date.now()),start=performance.now();
          vu.ws.send(JSON.stringify({type:'send',to:[pick(vu.contacts)],text:'Can you take this customer?',clientId:String(Math.random())}));
          record(phase,'team chat message',performance.now()-start,200);
        }
      }],
    ];
    const adminActions=[
      [10,()=>request(vu,'admin chat list','GET',p+'/chat-list')],
      [4,()=>request(vu,'users','GET','/admin/users')],
      [4,()=>request(vu,'assignments','GET',p+'/campaign-contacts',undefined,{'X-Campaign-Phone':vu.phone})],
      [3,()=>request(vu,'requirements','GET','/admin/offline-requirements')],
    ];
    await weighted(vu.admin?[...userActions,...adminActions]:userActions)();
  }

  async function person(vu){
    vu.clients=[];
    await sleep(plan.t0+Math.random()*(plan.rampEnd-plan.t0)*0.9-Date.now());
    if(!await signIn(vu))return;
    live.signedIn++;
    // Opening the app.
    await Promise.all([
      request(vu,'open: profile','GET','/auth/me'),
      request(vu,'open: numbers','GET','/my-campaigns'),
      request(vu,'open: names','GET','/contact-aliases'),
      request(vu,'open: due reminders','GET','/crm/reminders/due?at='+day()+'T'+clock()),
      request(vu,'open: new tasks','GET','/tasks/unseen'),
      vu.admin?request(vu,'open: admin chat list','GET',vu.prefix+'/chat-list'):request(vu,'open: chat list','GET',vu.prefix+'/'+vu.session+'/chats/overview?limit=50'),
    ]);
    openEvents(vu);openTeamChat(vu);
    // An active browser reports activity at most every 15 s (IdleGuard.jsx THROTTLE);
    // without it the session would reach its idle warning (409) after 5 minutes.
    const ping=setInterval(()=>{if(Date.now()<plan.peakEnd)request(vu,'activity','POST','/auth/activity',{});},15000+Math.random()*5000);
    while(Date.now()<plan.peakEnd){
      const phase=phaseAt(Date.now());
      await sleep(phase==='peak'?500+Math.random()*1500:3000+Math.random()*5000);
      if(Date.now()>=plan.peakEnd)break;
      await act(vu);
    }
    clearInterval(ping);
  }

  const heartbeat=setInterval(()=>process.send({type:'log',text:'signed in '+live.signedIn+'/'+people.length+' · SSE '+live.sse+' · WS '+live.ws}),30000);
  await Promise.all(people.map(person));
  clearInterval(heartbeat);
  // Count what is still open at the end, then close everything.
  const open={...live};
  for(const vu of people){vu.closing=true;vu.ws?.close();}
  for(const c of streams)c.abort();
  process.send({type:'done',stats,live:open});
  setTimeout(()=>process.exit(0),500);
});
