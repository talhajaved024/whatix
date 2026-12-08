import {useCallback,useEffect,useMemo,useState} from 'react';
import {authorizedFetch} from './auth.js';

// The Super Admin's bell: Outsiders whose demo or subscription ends within 2 days
// (`due` from the server, NOTICE_DAYS in subscriptions.js) or has already ended, and
// owners who reached their realm's user limit and asked for more (kind 'users').
// Each alert is the subscription row with `kind` ('end' or 'users') and its own key.
// Read from GET /api/admin/subscriptions every 5 minutes while the page is visible,
// when it is shown again, and at once after a change on the Subscriptions tab.
// Dismissing hides an entry in this browser for that end date: a renewal, an
// extension or a new end brings it back when it is due again.
const READ_EVERY=5*60000;
const DISMISSED='whatix-subscription-alerts';
export const SUBSCRIPTIONS_CHANGED='whatix:subscriptions-changed';
export const OPEN_SUBSCRIPTION='whatix:open-subscription';
export const announceSubscriptions=()=>window.dispatchEvent(new Event(SUBSCRIPTIONS_CHANGED));
export const openSubscription=item=>window.dispatchEvent(new CustomEvent(OPEN_SUBSCRIPTION,{detail:{id:item.id}}));
// When a subscription ends, as people say it, by the calendar: "in about 3 hours",
// "today", "tomorrow", "on Thursday". Used by the realm's notice, the bell, the
// Subscriptions tab and the Users grid, so they always agree.
const HOUR=3600000;
export function endsInWords(endsAt,now=Date.now()){
  const ends=typeof endsAt==='number'?endsAt:Date.parse(endsAt),ms=ends-now;
  if(!(ms>0))return 'now';
  if(ms<HOUR)return 'in less than an hour';
  if(ms<6*HOUR){const hours=Math.round(ms/HOUR);return 'in about '+hours+' hour'+(hours===1?'':'s');}
  const day=time=>{const d=new Date(time);return new Date(d.getFullYear(),d.getMonth(),d.getDate()).getTime();};
  const days=Math.round((day(ends)-day(now))/(24*HOUR));
  return days<=0?'today':days===1?'tomorrow':days<7?'on '+new Date(ends).toLocaleDateString([],{weekday:'long'}):'in '+days+' days';
}
// A request is dismissed for that request: a new one (after an answer) shows again.
const keyOf=item=>item.kind==='users'?'users|'+item.id+'|'+item.usersRequest?.at:item.id+'|'+item.endsAt;
const readDismissed=()=>{try{const list=JSON.parse(localStorage.getItem(DISMISSED)||'[]');return Array.isArray(list)?list:[];}catch{return [];}};
export function useSubscriptionAlerts(enabled){
  const [items,setItems]=useState([]);
  const [dismissed,setDismissed]=useState(readDismissed);
  const load=useCallback(async()=>{
    try{
      const response=await authorizedFetch('/api/admin/subscriptions',{cache:'no-store'});
      if(!response.ok)return;
      const body=await response.json();
      if(Array.isArray(body?.subscriptions))setItems(body.subscriptions.flatMap(item=>[
        ...(item.due || item.status==='expired'?[{...item,kind:'end'}]:[]),
        ...(item.usersRequest?[{...item,kind:'users'}]:[])]));
    }catch{ /* keep what is shown; the next read tries again */ }
  },[]);
  useEffect(()=>{
    if(!enabled){setItems([]);return;}
    load();
    const poll=setInterval(()=>{if(document.visibilityState==='visible')load();},READ_EVERY);
    const shown=()=>{if(document.visibilityState==='visible')load();};
    const stored=event=>{if(event.key===DISMISSED)setDismissed(readDismissed());};
    document.addEventListener('visibilitychange',shown);
    window.addEventListener(SUBSCRIPTIONS_CHANGED,load);
    window.addEventListener('storage',stored);
    return ()=>{clearInterval(poll);document.removeEventListener('visibilitychange',shown);window.removeEventListener(SUBSCRIPTIONS_CHANGED,load);window.removeEventListener('storage',stored);};
  },[enabled,load]);
  const dismiss=useCallback(item=>{
    setDismissed(previous=>{
      // Only the newest 200 are kept; older ones belong to end dates long past.
      const next=[...previous.filter(key=>key!==keyOf(item)),keyOf(item)].slice(-200);
      try{localStorage.setItem(DISMISSED,JSON.stringify(next));}catch{ /* private mode: this tab only */ }
      return next;
    });
  },[]);
  const alerts=useMemo(()=>{const hidden=new Set(dismissed);return items.filter(item=>!hidden.has(keyOf(item)));},[items,dismissed]);
  return {alerts,dismiss};
}
