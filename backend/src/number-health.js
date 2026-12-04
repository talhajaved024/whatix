// Watches every WhatsApp number (WAHA session) and reports the ones that have
// stopped working, for the Super Admin's warning banner. A number that is not
// WORKING gets no messages in or out, so its clients are left unanswered until
// someone reconnects it on the Add Number tab.
//
// - A number counts as down once it has been out of WORKING for `graceMs`
//   (restarts pass through STARTING), or at once when WAHA reports FAILED.
// - WAHA itself not answering for `graceMs` is reported separately.
// - A number deleted on purpose (gone from WAHA) is forgotten, not reported.
// - Each number's state is saved on every change of status, so "down since" and
//   "last worked" survive a backend restart.
export async function numberHealth({directory,store,intervalMs=30_000,graceMs=90_000,now=Date.now,log=console}){
  const state=new Map();
  for(const name of await store.keys()){
    try{state.set(name,JSON.parse(await store.get(name)));}catch{ /* unreadable: start fresh */ }
  }
  let waha={ok:true,since:null},checkedAt=0,running=null,timer=null;
  async function save(name,entry){
    try{entry?await store.put(name,JSON.stringify(entry)):await store.drop(name);}
    catch{log.warn('Number health state could not be saved');}
  }
  async function round(){
    let rows;
    try{rows=await directory({fresh:true});}
    catch{
      if(waha.ok){waha={ok:false,since:now()};log.warn('WAHA is not answering: WhatsApp numbers cannot be checked');}
      checkedAt=now();
      return;
    }
    if(!waha.ok)log.warn('WAHA is answering again');
    waha={ok:true,since:null};
    checkedAt=now();
    const seen=new Set();
    for(const row of rows){
      seen.add(row.name);
      const before=state.get(row.name);
      const phone=/^(\d{6,15})(?::\d+)?@/.exec(row.me?.id||'')?.[1] || before?.phone || null;
      const working=row.status==='WORKING';
      const entry=working
        ?{status:row.status,since:null,lastWorkingAt:checkedAt,phone}
        :{status:row.status,since:before?.since ?? checkedAt,lastWorkingAt:before?.lastWorkingAt ?? null,phone};
      state.set(row.name,entry);
      if(!before || before.status!==entry.status || before.phone!==entry.phone){
        if(before && before.status!==entry.status)log.warn(`WhatsApp number ${row.name} is now ${entry.status} (was ${before.status})`);
        await save(row.name,entry);
      }
    }
    for(const name of [...state.keys()])if(!seen.has(name)){state.delete(name);await save(name,null);}
  }
  function check(){
    running??=round().finally(()=>{running=null;});
    return running;
  }
  function report(){
    const t=now();
    const numbers=[...state].filter(([,e])=>e.since!==null && (e.status==='FAILED' || t-e.since>=graceMs))
      .map(([name,e])=>({name,status:e.status,phone:e.phone,since:e.since,lastWorkingAt:e.lastWorkingAt}))
      .sort((a,b)=>a.since-b.since || a.name.localeCompare(b.name));
    const wahaDown=!waha.ok && t-waha.since>=graceMs;
    return {checkedAt,waha:{ok:!wahaDown,since:wahaDown?waha.since:null},numbers,total:state.size};
  }
  function start(){
    check().catch(()=>{});
    timer=setInterval(()=>check().catch(()=>{}),intervalMs);
    timer.unref?.();
  }
  return {start,check,report,stop(){clearInterval(timer);timer=null;}};
}
