// Catch-up after a gap in listening to one WhatsApp number (stage 2 of the message
// store, message-store.js).
//
// Whatix's own copy of the number's messages is fed by WAHA's live event socket
// (upstream-hub.js). Whatever arrives while that socket is closed (server restart or
// deploy, WAHA restart, a dropped connection) never reaches the copy, so the
// per-person unread counts (chat-reads.js), which count from the copy, miss it: a
// night of customer messages showed as read in the morning.
//
// When the socket opens, the messages of the gap are read back from WAHA:
// 1. Where the gap starts: when the socket last closed (in memory), or after a
//    restart the newest customer message kept for this phone before the socket
//    opened (store.latest). Nothing kept yet: nothing to catch up. Never further back
//    than `windowDays` (what the unread counts look at), and `overlapSec` earlier, so
//    a message around the edge is not lost (rows are upserts, so overlap is free).
// 2. Which chats: WAHA's chat overview, newest first, a page at a time, keeping the
//    chats active since then and stopping at the first page with none (at most
//    `maxPages` pages and `maxChats` chats). Only chats WAHA lists are read, so no
//    empty "phantom" chat is ever created by asking for one it does not have.
// 3. For each, its messages since then (`filter.timestamp.gte`, no media, at most
//    `perChat`), a few chats at a time, handed to the store. The store writes them in
//    the background like live ones, and drops them if the session was paired to
//    another phone meanwhile (number isolation).
// A run that fails (WAHA busy) is tried again every `retryMs` while the socket stays
// open; the gap is only forgotten when a run covered it with the socket open
// throughout. One run at a time per number.
const CHAT=/^\d{1,30}(?:-\d{1,20})?@(c\.us|s\.whatsapp\.net|lid|g\.us)$/;
const idOf=chat=>typeof chat?.id==='string'?chat.id:typeof chat?.id?._serialized==='string'?chat.id._serialized:null;
const activity=chat=>Math.max(Number(chat?._chat?.t)||0,Number(chat?.lastMessage?.timestamp)||0);

// onIncoming(chatId): told of each chat that had messages from the customer (the prime
// manager's new customers, server.js).
export function messageCatchup({base,session,headers,store,account,onIncoming,request=(...args)=>fetch(...args),now=Date.now,
  pageSize=50,maxPages=10,maxChats=200,perChat=100,workers=3,windowDays=14,overlapSec=120,retryMs=60000,
  later=(fn,ms)=>{const timer=setTimeout(fn,ms);timer.unref?.();return ()=>clearTimeout(timer);}}){
  const root=base+'/api/'+encodeURIComponent(session);
  const seconds=()=>Math.floor(now()/1000);
  let open=false,openedAt=null,gapFrom=null,startCovered=false,epoch=0,running=null,again=false,cancelRetry=null,stopped=false;
  const stats={runs:0,chats:0,messages:0,failedChats:0,lastRunAt:null,lastFrom:null,lastError:null};
  async function json(path,timeoutMs){
    const response=await request(root+path,{headers:headers(),redirect:'error',signal:AbortSignal.timeout(timeoutMs)});
    if(!response.ok){await response.body?.cancel?.();throw Error('WAHA answered HTTP '+response.status);}
    return response.json();
  }
  async function run(){
    const phone=await account();
    if(!phone)throw Error('The number is not connected.');
    // No gap since the last covered run (the socket has stayed open): nothing to read.
    if(gapFrom===null && startCovered)return;
    let from=gapFrom ?? await store.latest(phone,openedAt ?? seconds());
    if(from===null || from===undefined)return;
    from=Math.max(from-overlapSec,seconds()-windowDays*86400);
    stats.lastFrom=from;
    // The chats active since `from`.
    const ids=[];
    for(let page=0;page<maxPages && ids.length<maxChats;page++){
      const rows=await json('/chats/overview?limit='+pageSize+'&offset='+page*pageSize,20000);
      if(!Array.isArray(rows))throw Error('WAHA returned an invalid chat list');
      let recent=0;
      for(const row of rows){
        const id=idOf(row);
        if(activity(row)<from || !id || !CHAT.test(id))continue;
        recent++;
        if(ids.length<maxChats && !ids.includes(id))ids.push(id);
      }
      if(!recent || rows.length<pageSize)break;
    }
    // Their messages since then, a few chats at a time.
    const queue=[...ids];
    await Promise.all(Array.from({length:Math.min(workers,queue.length)},async()=>{
      while(queue.length && !stopped){
        const id=queue.shift();
        try{
          const query=new URLSearchParams({limit:String(perChat),offset:'0',downloadMedia:'false','filter.timestamp.gte':String(from)});
          const messages=await json('/chats/'+encodeURIComponent(id)+'/messages?'+query,15000);
          if(!Array.isArray(messages))throw Error('WAHA returned an invalid message list');
          // Paired to another phone meanwhile: what was read is not this phone's to keep.
          if(String(await account())!==String(phone))throw Object.assign(Error('The number changed.'),{abort:true});
          stats.messages+=store.backfill(id,messages,phone);
          stats.chats++;
          await store.flush();   // a chat at a time, so the store's queue never fills with catch-up
          if(onIncoming && messages.some(message=>message && !message.fromMe))try{await onIncoming(id);}catch{ /* never stops the catch-up */ }
        }catch(error){
          if(error?.abort){queue.length=0;throw error;}
          stats.failedChats++;
        }
      }
    }));
  }
  function trigger(){
    if(stopped || !open)return running;
    if(running){again=true;return running;}
    cancelRetry?.();cancelRetry=null;
    running=(async()=>{
      do{
        again=false;
        const started=epoch;
        stats.runs++;stats.lastRunAt=now();
        try{
          await run();
          // Covered only if the socket stayed open the whole time.
          if(started===epoch && open){gapFrom=null;startCovered=true;}
          stats.lastError=null;
        }catch(error){
          stats.lastError=String(error?.message||error).slice(0,200);
          if(open && !stopped && !again)cancelRetry=later(()=>{cancelRetry=null;trigger();},retryMs);
        }
      }while(again && open && !stopped);
    })().finally(()=>{running=null;});
    return running;
  }
  return {
    // From the hub (upstream-hub.js onState): the socket opened, or stopped being open.
    state(isOpen){
      if(stopped)return;
      if(isOpen){
        open=true;
        if(openedAt===null)openedAt=seconds();
        trigger();
        return;
      }
      if(open)epoch++;
      open=false;
      // Until the gap before the first open is covered, the next run still starts there.
      if(gapFrom===null && startCovered)gapFrom=seconds();
      cancelRetry?.();cancelRetry=null;
    },
    trigger,
    idle:()=>running??Promise.resolve(),
    status:()=>({...stats,gapFrom,running:!!running}),
    // The number was re-paired or removed: the gap belonged to the old phone.
    reset(){gapFrom=null;startCovered=false;openedAt=open?seconds():null;epoch++;},
    stop(){stopped=true;cancelRetry?.();cancelRetry=null;}
  };
}
