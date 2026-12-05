import WebSocket from 'ws';

// One WAHA WebSocket per inbox, shared by every open browser stream of that
// inbox (audit PERF-02). Before, each stream opened its own socket, so WAHA
// load grew with the number of open tabs and a WAHA outage made every tab
// reconnect every 3 s.
//
// - Opens on the first subscriber and closes `lingerMs` after the last one
//   leaves, unless one comes back meanwhile: a page reload (the only tab of an
//   inbox) then never closes it, so no event is missed in between.
// - Each event is parsed once and handed to every subscriber. A subscriber
//   that changes an event (per-user media links) must copy it first.
// - `ready()` is called when the socket is open (at once for a subscriber
//   that joins an open socket); `lost()` when it drops. Streams end on `lost`,
//   as they did when they owned the socket, so browsers reconnect and resync.
// - Failed attempts back off 1 s, 2 s, 4 s … up to 30 s, however many tabs are
//   trying; a connection that worked and then dropped is retried after 1 s.
// - `onState(open)` is told when the socket opens and when it stops being open
//   (dropped, or closed with the last subscriber), so shared state such as the
//   chat list (chat-list.js) knows when events may have been missed.
export function upstreamHub({url,onEvent=()=>{},onState=()=>{},minDelayMs=1000,maxDelayMs=30000,lingerMs=15000,Socket=WebSocket}){
  const subscribers=new Set();
  let socket=null,open=false,timer=null,delay=minDelayMs,lastAttempt=null,linger=null;
  function connect(){
    timer=null;
    if(!subscribers.size || socket)return;
    lastAttempt=Date.now();
    const current=socket=new Socket(url());
    current.on('open',()=>{
      if(socket!==current)return;
      open=true;delay=minDelayMs;
      try{onState(true);}catch{ /* bookkeeping must not stop delivery */ }
      for(const subscriber of [...subscribers])subscriber.ready?.();
    });
    current.on('message',raw=>{
      if(socket!==current)return;
      let event;try{event=JSON.parse(raw.toString());}catch{return;}
      try{onEvent(event);}catch{ /* shared bookkeeping must not stop delivery */ }
      for(const subscriber of [...subscribers])subscriber.event(event);
    });
    const down=()=>{
      if(socket!==current)return;
      // A socket that never opened is a failed attempt: wait longer next time.
      // One that was working and dropped (WAHA restart) is retried quickly.
      delay=open?minDelayMs:Math.min(delay*2,maxDelayMs);
      const was=open;
      socket=null;open=false;
      if(was){try{onState(false);}catch{ /* bookkeeping must not stop delivery */ }}
      current.removeAllListeners?.();
      current.on?.('error',()=>{});
      for(const subscriber of [...subscribers])subscriber.lost?.();
      schedule();
    };
    current.on('error',down);
    current.on('close',down);
  }
  // Connects as soon as the back-off since the last attempt allows.
  function schedule(){
    if(timer || socket || !subscribers.size)return;
    const wait=lastAttempt===null?0:Math.max(0,lastAttempt+delay-Date.now());
    if(!wait){connect();return;}
    timer=setTimeout(connect,wait);
    timer.unref?.();
  }
  return {
    subscribe(subscriber){
      clearTimeout(linger);linger=null;
      subscribers.add(subscriber);
      if(open)queueMicrotask(()=>{if(subscribers.has(subscriber))subscriber.ready?.();});
      // Right after a failure this waits out the back-off instead of hammering WAHA.
      else schedule();
      return ()=>{
        if(!subscribers.delete(subscriber) || subscribers.size)return;
        clearTimeout(timer);timer=null;
        const close=()=>{
          linger=null;
          if(subscribers.size || !socket)return;
          const current=socket,was=open;socket=null;open=false;current.removeAllListeners?.();current.on?.('error',()=>{});current.close();
          if(was){try{onState(false);}catch{ /* bookkeeping only */ }}
        };
        if(lingerMs>0 && open){linger=setTimeout(close,lingerMs);linger.unref?.();}
        else close();
      };
    },
    // The number was removed: closed now, lingering or not; its streams end.
    close(){
      clearTimeout(linger);linger=null;clearTimeout(timer);timer=null;
      const current=socket,was=open;socket=null;open=false;
      if(current){current.removeAllListeners?.();current.on?.('error',()=>{});current.close();}
      const ending=[...subscribers];subscribers.clear();
      for(const subscriber of ending)subscriber.lost?.();
      if(was){try{onState(false);}catch{ /* bookkeeping only */ }}
    },
    get size(){return subscribers.size;},
    get open(){return open;}
  };
}
