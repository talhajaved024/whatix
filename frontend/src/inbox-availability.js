import {useEffect,useState} from 'react';
import {authorizedFetch} from './auth.js';
import {bindHistory,rememberHistory,sweepHistory} from './history.js';

// How long an inbox that was verified stays on screen without a good answer. One
// slow or failed check (WhatsApp busy with a message, a network blip, a status
// event) must not take the chat away and rebuild it: only an outage this long does.
const GRACE_MS=20000;
// Whether `session` (the open inbox) is connected, as {account} once checked:
// undefined while this session is being checked, account null if unavailable.
export function useInboxAvailability(username,session){
  const [verified,setVerified]=useState(null);
  useEffect(()=>{
    if(!username)return;
    let active=true,request,timer,swept,good=false,failingSince=0;
    // The same answer again keeps the same object, so the 5 s check re-renders nothing.
    const report=account=>setVerified(previous=>previous && previous.username===username && previous.session===session && previous.account===account
      ?previous:{username,session,account});
    const unavailable=()=>{good=false;failingSince=0;report(null);};
    // No good answer this time. `refused`: the server said this inbox is not this
    // user's (any more), which is shown at once. Otherwise a verified inbox is
    // kept until the trouble has lasted GRACE_MS.
    function failed(refused){
      if(refused || !good){unavailable();return;}
      failingSince||=Date.now();
      if(Date.now()-failingSince>=GRACE_MS)unavailable();
    }
    function cancel(){
      clearTimeout(timer);
      request?.abort();
    }
    async function check(){
      cancel();
      const controller=new AbortController();
      request=controller;
      if(!navigator.onLine)failed(false);
      else try{
        const response=await authorizedFetch('/api/inbox-availability',{cache:'no-store',
          signal:AbortSignal.any([controller.signal,AbortSignal.timeout(8000)])});
        const account=response.ok?(await response.json()).account:null;
        if(!active || controller.signal.aborted)return;
        // Refused: this user no longer holds this inbox's campaign. Re-read
        // their campaigns now, so the view moves on without waiting.
        if(response.status===403)window.dispatchEvent(new Event('whatix-campaigns-changed'));
        // Saved chats of a number that was removed, re-paired or taken from this user are
        // deleted from this browser: at once when the answer here changes, else every 5 minutes.
        if(account && bindHistory(account))rememberHistory(account,username,session);
        if(response.ok || response.status===403 || response.status===409){
          sweepHistory(username,authorizedFetch,{force:swept!==account});
          swept=account;
        }
        if(!account)failed(response.status===403);
        else if(bindHistory(account)){good=true;failingSince=0;report(account);}
        else{
          // A session name has been paired to a different phone. Dispose of
          // in-flight work and all module-level contact, media and history caches.
          unavailable();
          location.reload();
          return;
        }
      }catch{if(active && !controller.signal.aborted)failed(false);}
      // Paused while the tab is hidden; showing it again checks at once (visibilitychange below).
      if(active && !controller.signal.aborted && !document.hidden)timer=setTimeout(check,5000);
    }
    const visible=()=>{if(!document.hidden)check();};
    check();
    // Going offline, and a WhatsApp status event (whatix-inbox-status), ask again
    // at once; what is on screen stays unless the answer (or the grace) says otherwise.
    window.addEventListener('offline',check);
    window.addEventListener('online',check);
    window.addEventListener('whatix-inbox-status',check);
    window.addEventListener('focus',check);
    window.addEventListener('pageshow',check);
    document.addEventListener('visibilitychange',visible);
    return ()=>{
      active=false;cancel();
      window.removeEventListener('offline',check);
      window.removeEventListener('online',check);
      window.removeEventListener('whatix-inbox-status',check);
      window.removeEventListener('focus',check);
      window.removeEventListener('pageshow',check);
      document.removeEventListener('visibilitychange',visible);
    };
  },[username,session]);
  return username && verified?.username===username && verified.session===session?verified:undefined;
}
