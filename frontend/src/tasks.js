import {useCallback,useEffect,useState} from 'react';
import {authorizedFetch,onAuthChange} from './auth.js';
import {localDate} from './crm.js';

// Shared by the Tasks tab and the notification bell (server: backend/src/tasks.js).
// A task is given down the hierarchy (head of a realm -> admins and users; an admin ->
// users); the assignee moves it from To do to Done.
// Status colours are the checked set the CRM stages use; a priority always
// shows its name beside its colour.
export const STATUSES=[
  {key:'todo',label:'To do',color:'#6f5fd0',hint:'Not started'},
  {key:'in_progress',label:'In progress',color:'#1c9ad6',hint:'Being worked on'},
  {key:'done',label:'Done',color:'#0f8f5a',hint:'Finished'}
];
export const statusOf=key=>STATUSES.find(status=>status.key===key)??STATUSES[0];
export const PRIORITIES=[
  {key:'urgent',label:'Urgent',color:'#c8372d'},
  {key:'high',label:'High',color:'#c96a08'},
  {key:'normal',label:'Normal',color:'#1c7fb8'},
  {key:'low',label:'Low',color:'#74867d'}
];
export const priorityOf=key=>PRIORITIES.find(priority=>priority.key===key)??PRIORITIES[2];

// The latest answer to each task read, kept in memory for this tab, so the Tasks
// tab opened again shows its list at once and refreshes behind it. Wiped at sign-out.
const remembered=new Map();
onAuthChange(signedIn=>{if(!signedIn)remembered.clear();});
export const lastTasks=path=>remembered.get(path)??null;
export async function tasksApi(path='',{method='GET',body}={}){
  let response;
  try{
    response=await authorizedFetch('/api/tasks'+path,{method,cache:'no-store',
      ...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  }catch{throw new Error('Could not reach the server. Check your connection and try again.');}
  if(response.status===204)return null;
  const data=await response.json().catch(()=>null);
  if(!response.ok)throw Object.assign(new Error(typeof data?.error==='string'?data.error:'Something went wrong (HTTP '+response.status+').'),{status:response.status});
  if(method==='GET'){remembered.delete(path);remembered.set(path,data);if(remembered.size>30)remembered.delete(remembered.keys().next().value);}
  return data;
}
// How a due date reads next to today: {label, tone} with tone late, today, soon or ''.
export function dueInfo(task,today=localDate()){
  if(!task.dueDate)return null;
  const [y,m,d]=task.dueDate.split('-').map(Number),date=new Date(y,m-1,d);
  const [ty,tm,td]=today.split('-').map(Number);
  const days=Math.round((date-new Date(ty,tm-1,td))/86400000);
  const open=task.status!=='done';
  const label=days===0?'Today':days===1?'Tomorrow':days===-1?'Yesterday':date.toLocaleDateString([],{day:'numeric',month:'short',...(y!==ty?{year:'numeric'}:{})});
  return {label,days,tone:!open?'':days<0?'late':days===0?'today':days<=3?'soon':''};
}
export const checklistProgress=task=>({done:task.checklist.filter(item=>item.done).length,total:task.checklist.length});

// Window events: tasks changed (the bell reloads), and "show this task" (the
// bell asks the Tasks tab to open on it).
export const TASKS_CHANGED='whatix:tasks-changed';
export const OPEN_TASK='whatix:open-task';
export const announceTasks=()=>window.dispatchEvent(new Event(TASKS_CHANGED));
export const openTask=task=>window.dispatchEvent(new CustomEvent(OPEN_TASK,{detail:{id:task.id}}));

// The bell: tasks given to this user that they have not looked at yet.
// Checked every minute while the page is visible.
export function useNewTasks(){
  const [alerts,setAlerts]=useState([]);
  const load=useCallback(async()=>{
    try{setAlerts((await tasksApi('/unseen')).tasks);}
    catch{ /* keep what is shown; the next check tries again */ }
  },[]);
  useEffect(()=>{
    load();
    const tick=setInterval(()=>{if(document.visibilityState==='visible')load();},60000);
    const shown=()=>{if(document.visibilityState==='visible')load();};
    document.addEventListener('visibilitychange',shown);
    window.addEventListener(TASKS_CHANGED,load);
    return ()=>{clearInterval(tick);document.removeEventListener('visibilitychange',shown);window.removeEventListener(TASKS_CHANGED,load);};
  },[load]);
  const dismiss=useCallback(id=>{
    setAlerts(list=>list.filter(item=>item.id!==id));
    tasksApi('/seen',{method:'POST',body:{id}}).catch(()=>{});
  },[]);
  return {alerts,dismiss};
}
