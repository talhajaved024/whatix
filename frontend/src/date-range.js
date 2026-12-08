// The date ranges of the app's screens. "shared": the open chat (and pop-up chats) load
// and show only messages inside it; the Dashboard shows only customers whose chat was
// last active inside it; the Calendar only reminders due inside it. "board": the CRM
// Board's own, so it can start on today without hiding older messages in the chat.
// - Each starts on its default (shared: the current month; board: today) and follows
//   the calendar (a new day, a new month) until the person picks dates of their own.
// - "Today", "This month" and "All" are one press away on every screen (DateRange.jsx).
// - A chosen range is kept for this browser tab (sessionStorage) and dropped at
//   sign-out, so the next person starts on the defaults.
// - Either end may be empty: no limit on that side. Both empty: everything.
// Dates are the person's own calendar days, as 'YYYY-MM-DD'.
import {useSyncExternalStore} from 'react';
import {onAuthChange} from './auth.js';

const two=n=>String(n).padStart(2,'0');
const iso=d=>d.getFullYear()+'-'+two(d.getMonth()+1)+'-'+two(d.getDate());
const valid=text=>typeof text==='string' && (text==='' || (/^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text+'T00:00:00'))));
export function monthRange(now=new Date()){
  return {from:iso(new Date(now.getFullYear(),now.getMonth(),1)),to:iso(new Date(now.getFullYear(),now.getMonth()+1,0))};
}
export function todayRange(now=new Date()){const day=iso(now);return {from:day,to:day};}
const DEFAULTS={shared:monthRange,board:todayRange};
const KEYS={shared:'whatix-date-range',board:'whatix-date-range:board'};
const same=(a,b)=>a.from===b.from && a.to===b.to;
function saved(key){
  try{
    const value=JSON.parse(sessionStorage.getItem(key)||'null');
    return value && valid(value.from) && valid(value.to)?{from:value.from,to:value.to}:null;
  }catch{return null;}
}
const scopes=new Map();
function scopeOf(name){
  if(!DEFAULTS[name])name='shared';
  if(!scopes.has(name))scopes.set(name,{name,custom:saved(KEYS[name]),snapshot:null,listeners:new Set()});
  return scopes.get(name);
}
function current(scope){
  const base=scope.custom??DEFAULTS[scope.name]();
  // The same object while nothing changed, so screens do not redraw for nothing.
  const {snapshot}=scope;
  if(!snapshot || snapshot.from!==base.from || snapshot.to!==base.to || snapshot.custom!==!!scope.custom)scope.snapshot={...base,custom:!!scope.custom};
  return scope.snapshot;
}
function changed(scope){
  try{if(scope.custom)sessionStorage.setItem(KEYS[scope.name],JSON.stringify(scope.custom));else sessionStorage.removeItem(KEYS[scope.name]);}catch{ /* private mode: kept for this page only */ }
  for(const listener of [...scope.listeners])listener();
}
// from/to: 'YYYY-MM-DD' or '' for no limit. Ends given the wrong way round are swapped.
// The default range itself is stored as "no choice", so it keeps following the calendar.
export function setDateRange(from,to,name='shared'){
  if(!valid(from) || !valid(to))return;
  if(from && to && from>to)[from,to]=[to,from];
  const scope=scopeOf(name);
  scope.custom=same({from,to},DEFAULTS[scope.name]())?null:{from,to};
  changed(scope);
}
export const resetDateRange=(name='shared')=>{const scope=scopeOf(name);scope.custom=null;changed(scope);};
// The presets, as DateRange.jsx offers them.
export const setToday=(name='shared')=>{const {from,to}=todayRange();setDateRange(from,to,name);};
export const setThisMonth=(name='shared')=>{const {from,to}=monthRange();setDateRange(from,to,name);};
export const isToday=range=>same(range,todayRange());
export const isThisMonth=range=>same(range,monthRange());
onAuthChange(signedIn=>{if(!signedIn)for(const name of Object.keys(DEFAULTS))if(scopeOf(name).custom)resetDateRange(name);});
export function useDateRange(name='shared'){
  const scope=scopeOf(name);
  return useSyncExternalStore(listener=>{scope.listeners.add(listener);return ()=>scope.listeners.delete(listener);},()=>current(scope),()=>current(scope));
}

const startOf=text=>{const [y,m,d]=text.split('-').map(Number);return new Date(y,m-1,d).getTime();};
// The range as times: fromMs (inclusive) and toMs (exclusive: the start of the day
// after `to`); null for an open end.
export function rangeBounds(range){
  return {fromMs:range.from?startOf(range.from):null,toMs:range.to?startOf(range.to)+86400000:null};
}
export const inRange=(ms,bounds)=>(bounds.fromMs===null || ms>=bounds.fromMs) && (bounds.toMs===null || ms<bounds.toMs);
// "1 Dec – 31 Dec 2026", "from 1 Dec 2026", "today", "7 Dec 2026", "all dates".
export function rangeLabel(range){
  const show=text=>new Date(startOf(text)).toLocaleDateString([],{day:'numeric',month:'short',year:'numeric'});
  if(!range.from && !range.to)return 'all dates';
  if(range.from && range.from===range.to)return range.from===todayRange().from?'today':show(range.from);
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
