import {useCallback,useEffect,useState} from 'react';
import {authorizedFetch} from './auth.js';

// Shared by the Dashboard, Kanban and Calendar tabs (server: backend/src/crm.js).
// A client is a customer assigned to a user; its stage is how far that user got.
// Colours are a checked categorical set (colour-blind safe in this order).
export const STAGES=[
  {key:'new',label:'New',color:'#6f5fd0',hint:'Assigned, not sorted yet'},
  {key:'interested',label:'Interested',color:'#1c9ad6',hint:'Wants to go ahead'},
  {key:'closed',label:'Closed',color:'#0f8f5a',hint:'Deal done'},
  {key:'waste',label:'Waste',color:'#e3871c',hint:'Not going anywhere'}
];
export const stageOf=key=>STAGES.find(stage=>stage.key===key)??STAGES[0];
export const ACTIONS=[{key:'call',label:'Call'},{key:'message',label:'Message'},{key:'other',label:'Other'}];
export const actionLabel=key=>ACTIONS.find(action=>action.key===key)?.label??'Reminder';

export async function crmApi(path,{method='GET',body}={}){
  let response;
  try{
    response=await authorizedFetch('/api/crm'+path,{method,cache:'no-store',
      ...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  }catch{throw new Error('Could not reach the server. Check your connection and try again.');}
  if(response.status===204)return null;
  const data=await response.json().catch(()=>null);
  if(!response.ok)throw Object.assign(new Error(typeof data?.error==='string'?data.error:'Something went wrong (HTTP '+response.status+').'),{status:response.status});
  return data;
}
const two=n=>String(n).padStart(2,'0');
// The user's own calendar day and clock, as the server stores them.
export const localDate=(d=new Date())=>d.getFullYear()+'-'+two(d.getMonth()+1)+'-'+two(d.getDate());
export const localTime=(d=new Date())=>two(d.getHours())+':'+two(d.getMinutes());
export const fromDate=text=>{const [y,m,d]=text.split('-').map(Number);return new Date(y,m-1,d);};
export const percent=(part,total)=>total?Math.round(part/total*100):0;
// What a reminder is about, in a few words.
export const reminderTitle=r=>actionLabel(r.action)+(r.phoneNumber?' +'+r.phoneNumber:r.clientDetails?' · '+r.clientDetails.slice(0,40):'');

// Window events: a reminder was added or changed (the bell reloads), and "show
// this reminder" (the bell asks the Calendar tab to open on it).
export const REMINDERS_CHANGED='whatix:reminders-changed';
export const OPEN_REMINDER='whatix:open-reminder';
export const announceReminders=()=>window.dispatchEvent(new Event(REMINDERS_CHANGED));
export const openReminder=reminder=>window.dispatchEvent(new CustomEvent(OPEN_REMINDER,{detail:reminder}));

// The bell: this user's reminders that have come due and were not looked at yet.
// Checked every minute while the page is visible.
export function useDueReminders(){
  const [alerts,setAlerts]=useState([]);
  const load=useCallback(async()=>{
    try{setAlerts((await crmApi('/reminders/due?at='+localDate()+'T'+localTime())).reminders);}
    catch{ /* keep what is shown; the next check tries again */ }
  },[]);
  useEffect(()=>{
    load();
    const tick=setInterval(()=>{if(document.visibilityState==='visible')load();},60000);
    const shown=()=>{if(document.visibilityState==='visible')load();};
    document.addEventListener('visibilitychange',shown);
    window.addEventListener(REMINDERS_CHANGED,load);
    return ()=>{clearInterval(tick);document.removeEventListener('visibilitychange',shown);window.removeEventListener(REMINDERS_CHANGED,load);};
  },[load]);
  const dismiss=useCallback(id=>{
    setAlerts(list=>list.filter(item=>item.id!==id));
    crmApi('/reminders/'+id+'/seen',{method:'POST'}).catch(()=>{});
  },[]);
  return {alerts,dismiss};
}
// The "whose data" choices for an admin's filter.
export const userOptions=users=>[{value:'',label:'All users'},...(users??[]).map(user=>({value:String(user.id),label:user.name,description:'@'+user.username}))];
