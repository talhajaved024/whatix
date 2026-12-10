import {useCallback,useEffect,useState} from 'react';
import {authorizedFetch,onAuthChange} from './auth.js';
import {useInboxSession} from './inbox.js';
import {useMyCampaigns} from './campaign-directory.js';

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

// The latest answer to each CRM read, kept in memory for this tab: a screen
// opened again shows what it showed last at once, and refreshes behind it, so
// switching tabs never flashes "Loading…". Wiped at sign-out, so the next
// person on this browser never sees it.
const remembered=new Map();
onAuthChange(signedIn=>{if(!signedIn)remembered.clear();});
export const lastAnswer=path=>remembered.get(path)??null;
export async function crmApi(path,{method='GET',body}={}){
  let response;
  try{
    response=await authorizedFetch('/api/crm'+path,{method,cache:'no-store',
      ...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  }catch{throw new Error('Could not reach the server. Check your connection and try again.');}
  if(response.status===204)return null;
  const data=await response.json().catch(()=>null);
  if(!response.ok)throw Object.assign(new Error(typeof data?.error==='string'?data.error:'Something went wrong (HTTP '+response.status+').'),{status:response.status});
  if(method==='GET'){remembered.delete(path);remembered.set(path,data);if(remembered.size>30)remembered.delete(remembered.keys().next().value);}
  return data;
}
// A CRM path with its filters, empty ones left out. The same filters always give
// the same path, so a screen's first paint can use the answer remembered for it.
export function crmPath(base,params){
  const query=new URLSearchParams();
  for(const [key,value] of Object.entries(params))if(value!==undefined && value!==null && value!=='')query.set(key,value);
  return base+(query.size?'?'+query:'');
}

// The WhatsApp number the Dashboard, Board and Calendar are narrowed to (the
// server's ?session=). It starts on the number open in the chat and follows the
// chat whenever that changes; the person may pick another one, or All numbers.
// One choice for the three screens, kept in memory for this tab.
// The choices are the numbers this person may open (/api/my-campaigns, already
// limited by role and realm): the Super Admin's own, an Outsider's own, those
// allotted to an admin or Sub-Admin, those assigned to a regular user. With one
// number or none there is nothing to choose: the lookup hides and shows everything.
let picked=null;   // {inbox, value}
onAuthChange(signedIn=>{if(!signedIn)picked=null;});
export function useCrmNumber(){
  const inbox=useInboxSession();
  const mine=useMyCampaigns(true);
  const sessions=Array.isArray(mine?.sessions)?mine.sessions:null;
  const [value,setValue]=useState(()=>picked?.inbox===inbox?picked.value:inbox);
  useEffect(()=>{
    if(picked?.inbox===inbox)return;
    picked={inbox,value:inbox};setValue(inbox);
  },[inbox]);
  const choose=useCallback(next=>{picked={inbox,value:next};setValue(next);},[inbox]);
  const single=!!sessions && sessions.length<=1;
  // Not (or no longer) one of theirs: everything.
  const current=single || (sessions && value && !sessions.some(row=>row.name===value))?'':value;
  const phoneOf=name=>{const row=sessions?.find(item=>item.name===name);return row?.phone?'+'+row.phone:name;};
  const options=[{value:'',label:'All numbers',description:'Every WhatsApp number you can see',icon:'phone'},
    ...(sessions??(current?[{name:current}]:[])).map(row=>({value:row.name,label:row.phone?'+'+row.phone:row.name,
      description:[row.name,row.name===inbox?'open in chat':'',row.status && row.status!=='WORKING'?'offline':''].filter(Boolean).join(' · ')}))];
  // The one number a per-number view (the board's Labels view) is about: the chosen
  // one, or the only one this person has. '' while "All numbers" of several is chosen.
  const target=current || (single && sessions[0]?.name) || '';
  return {value:current,choose,options,shown:!!sessions && !single,label:current?phoneOf(current):'',target,targetLabel:target?phoneOf(target):''};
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
export const userOptions=users=>[{value:'',label:'All users'},...(users??[]).map(user=>({value:String(user.id),label:user.name,description:'@'+user.username+(user.isAdmin?' · Admin':'')}))];

// The two lists admins keep for their realm (the Add Campaign and Add Project
// tabs). A client, and a reminder, can be filed under one of each.
export const LIST_KINDS={
  campaigns:{field:'code',noun:'campaign',Noun:'Campaign',icon:'tag',all:'All campaigns',none:'No campaign',noneHint:'Not filed under a campaign',
    clientKey:'campaignId',clientLabel:'campaignCode'},
  projects:{field:'name',noun:'project',Noun:'Project',icon:'folder',all:'All projects',none:'No project',noneHint:'Not filed under a project',
    clientKey:'projectId',clientLabel:'projectName'}
};
// Told when an admin adds or removes a campaign or project, so every open list rereads.
export const LISTS_CHANGED='whatix:crm-lists-changed';
// Told when a client's stage, campaign or project changes (the chat's pickers, the
// Board), so the Board, the Dashboard and an open chat reread at once.
export const CLIENTS_CHANGED='whatix:crm-clients-changed';
export const announceClients=()=>window.dispatchEvent(new Event(CLIENTS_CHANGED));
export const announceLists=()=>window.dispatchEvent(new Event(LISTS_CHANGED));
// The campaign codes and projects of this realm, for pickers and filters. Reread
// every minute while the page is visible, and at once when one is added or removed.
// realm: the Super Admin's Dashboard reading one of his own realms (?realm=, read only).
export function useCrmLists(realm){
  const [lists,setLists]=useState({campaigns:[],projects:[]});
  useEffect(()=>{
    let live=true;
    const of=realm?'?realm='+encodeURIComponent(realm):'';
    if(realm)setLists({campaigns:[],projects:[]});
    const read=()=>Promise.all([crmApi('/campaigns'+of),crmApi('/projects'+of)])
      .then(([a,b])=>{if(live)setLists({campaigns:a.campaigns,projects:b.projects});}).catch(()=>{});
    read();
    const poll=setInterval(()=>{if(document.visibilityState==='visible')read();},60000);
    window.addEventListener(LISTS_CHANGED,read);
    return ()=>{live=false;clearInterval(poll);window.removeEventListener(LISTS_CHANGED,read);};
  },[realm]);
  return lists;
}
// Filter choices: everything, each item, or the rows under none.
export function filterOptions(kind,items){
  const k=LIST_KINDS[kind];
  return [{value:'',label:k.all},...items.map(item=>({value:String(item.id),label:item[k.field],description:item.description||undefined})),
    {value:'none',label:k.none,description:k.noneHint}];
}
// Picker choices for filing something: none, or one item. `current` ({id,label})
// keeps a saved choice listed after its item was removed elsewhere.
export function pickOptions(kind,items,current){
  const k=LIST_KINDS[kind];
  const options=[{value:'',label:k.none},...items.map(item=>({value:String(item.id),label:item[k.field],description:item.description||undefined}))];
  if(current?.id && !items.some(item=>item.id===current.id))options.push({value:String(current.id),label:current.label||k.Noun});
  return options;
}
export const filterLabel=(kind,items,value)=>value==='none'?LIST_KINDS[kind].none:items.find(item=>String(item.id)===value)?.[LIST_KINDS[kind].field]??LIST_KINDS[kind].Noun;

// Follow-ups: one contact made with a client, logged with a note (server: crm.js FOLLOW_UPS).
export const FOLLOW_UPS=[{key:'call',label:'Call'},{key:'message',label:'Message'},{key:'meeting',label:'Meeting'},{key:'other',label:'Other'}];
export const followUpLabel=key=>FOLLOW_UPS.find(item=>item.key===key)?.label??'Follow-up';
// "just now", "5 min ago", "3 h ago", "yesterday", "4 days ago", then the date.
export function ago(iso){
  const ms=Date.now()-Date.parse(iso);
  if(!(ms>=0))return '';
  const min=Math.floor(ms/60000);
  if(min<1)return 'just now';
  if(min<60)return min+' min ago';
  const hours=Math.floor(min/60);
  if(hours<24)return hours+' h ago';
  const days=Math.floor(hours/24);
  return days===1?'yesterday':days<30?days+' days ago':new Date(iso).toLocaleDateString([],{day:'numeric',month:'short',year:'numeric'});
}
// The client a reminder is about, among the clients this person may see: the
// reminder owner's own client when there is one (a customer can sit with
// several users on several numbers), else any client with that number.
export function clientFor(clients,phone,{id,userId}={}){
  if(!phone)return null;
  const same=(clients??[]).filter(client=>String(client.phoneNumber)===String(phone));
  return same.find(client=>client.id===id)??same.find(client=>client.userId===userId)??same[0]??null;
}
