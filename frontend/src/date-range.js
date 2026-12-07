// The date range every screen shares: the open chat (and pop-up chats) load and
// show only messages inside it; the Dashboard and the CRM Board show only
// customers whose chat was last active inside it; the Calendar only reminders
// due inside it.
// - It starts as the current month (first to last day) and stays "this month"
//   across midnight and month changes until the person picks dates of their own.
// - A chosen range is kept for this browser tab (sessionStorage) and dropped at
//   sign-out, so the next person starts on the current month.
// - Either end may be empty: no limit on that side. Both empty: everything.
// Dates are the person's own calendar days, as 'YYYY-MM-DD'.
import {useSyncExternalStore} from 'react';
import {onAuthChange} from './auth.js';

const KEY='whatix-date-range';
const two=n=>String(n).padStart(2,'0');
const iso=d=>d.getFullYear()+'-'+two(d.getMonth()+1)+'-'+two(d.getDate());
const valid=text=>typeof text==='string' && (text==='' || (/^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text+'T00:00:00'))));
export function monthRange(now=new Date()){
  return {from:iso(new Date(now.getFullYear(),now.getMonth(),1)),to:iso(new Date(now.getFullYear(),now.getMonth()+1,0))};
}
function saved(){
  try{
    const value=JSON.parse(sessionStorage.getItem(KEY)||'null');
    return value && valid(value.from) && valid(value.to)?{from:value.from,to:value.to}:null;
  }catch{return null;}
}
let custom=saved(),snapshot=null;
const listeners=new Set();
function current(){
  const base=custom??monthRange();
  // The same object while nothing changed, so screens do not redraw for nothing.
  if(!snapshot || snapshot.from!==base.from || snapshot.to!==base.to || snapshot.custom!==!!custom)snapshot={...base,custom:!!custom};
  return snapshot;
}
function changed(){
  try{if(custom)sessionStorage.setItem(KEY,JSON.stringify(custom));else sessionStorage.removeItem(KEY);}catch{ /* private mode: kept for this page only */ }
  for(const listener of [...listeners])listener();
}
// from/to: 'YYYY-MM-DD' or '' for no limit. Ends given the wrong way round are swapped.
export function setDateRange(from,to){
  if(!valid(from) || !valid(to))return;
  if(from && to && from>to)[from,to]=[to,from];
  const month=monthRange();
  custom=from===month.from && to===month.to?null:{from,to};
  changed();
}
export const resetDateRange=()=>{custom=null;changed();};
onAuthChange(signedIn=>{if(!signedIn && custom)resetDateRange();});
export function useDateRange(){
  return useSyncExternalStore(listener=>{listeners.add(listener);return ()=>listeners.delete(listener);},current,current);
}

const startOf=text=>{const [y,m,d]=text.split('-').map(Number);return new Date(y,m-1,d).getTime();};
// The range as times: fromMs (inclusive) and toMs (exclusive: the start of the day
// after `to`); null for an open end.
export function rangeBounds(range){
  return {fromMs:range.from?startOf(range.from):null,toMs:range.to?startOf(range.to)+86400000:null};
}
export const inRange=(ms,bounds)=>(bounds.fromMs===null || ms>=bounds.fromMs) && (bounds.toMs===null || ms<bounds.toMs);
// "1 Dec – 31 Dec 2026", "from 1 Dec 2026", "all dates".
export function rangeLabel(range){
  const show=text=>new Date(startOf(text)).toLocaleDateString([],{day:'numeric',month:'short',year:'numeric'});
  if(!range.from && !range.to)return 'all dates';
  if(!range.to)return 'from '+show(range.from);
  if(!range.from)return 'up to '+show(range.to);
  return show(range.from)+' – '+show(range.to);
}
// The range as WAHA's message filter, to append to a messages request ("" for
// everything). A range that reaches today has no upper limit, so a message that
// arrives now is never left out by a clock a few seconds apart.
export function rangeQuery(range,now=Date.now()){
  const {fromMs,toMs}=rangeBounds(range);
  return (fromMs===null?'':'&filter.timestamp.gte='+Math.floor(fromMs/1000))+(toMs===null || toMs>now?'':'&filter.timestamp.lte='+(Math.floor(toMs/1000)-1));
}
// Whether a message time (ms) is shown: as rangeQuery, open-ended once the range reaches today.
export function showsTime(ms,range,now=Date.now()){
  if(!Number.isFinite(ms))return true;
  const {fromMs,toMs}=rangeBounds(range);
  return (fromMs===null || ms>=fromMs) && (toMs===null || toMs>now || ms<toMs);
}
