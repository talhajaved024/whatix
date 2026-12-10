import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {authorizedFetch} from './auth.js';
import {SESSION,useInboxSession} from './inbox.js';
import {announceAssignments,onAssignmentsChanged} from './campaign-directory.js';

// Admins: who is assigned each customer in the WhatsApp number open now, and
// which users hold that number (the people a customer can be moved to). The
// chat list's assignee chip reads this; picking a user moves the customer to
// them on the server, so the Assign Contacts tab shows the same thing.
// Kept current: on load, on switching numbers, every 30 s while the page is
// visible, right after a move, and as soon as an assignment changes on the
// Assign Contacts or Assign WA Num tab (or in another tab of this browser).
const POLL=30000;
const failure=async(response,fallback)=>{
  const body=await response.json().catch(()=>null);
  return Object.assign(new Error(typeof body?.error==='string'?body.error:fallback+' (HTTP '+response.status+').'),{status:response.status});
};

// me ({username, name}): the signed-in admin or manager. They are offered first in
// the list of users, as "(me)", and picking them takes the customer themselves
// (the server's /campaign-contacts/self). Then the other managers who hold this
// number (GET /campaign-contacts/managers, marked manager:true): picking one gives
// them the customer (PUT /campaign-contacts/manager, by ID), 10 December 2026.
// Then the regular users (/campaign-contacts/reassign).
export function useContactAssignees(enabled,me){
  const session=useInboxSession();
  // {session, phone, byNumber: Map(digits -> [username]), users: [{id,name,username}]}
  const [state,setState]=useState(null);
  const request=useRef(0);
  const load=useCallback(async()=>{
    if(!enabled)return;
    const id=++request.current,name=SESSION;
    try{
      // The managers are read alongside; without them the users can still be picked.
      const managers=authorizedFetch('/api/campaign-contacts/managers',{cache:'no-store'})
        .then(response=>response.ok?response.json():null).then(body=>Array.isArray(body?.managers)?body.managers:[],()=>[]);
      const contacts=await authorizedFetch('/api/campaign-contacts',{cache:'no-store'});
      if(!contacts.ok)throw await failure(contacts,'Assignments could not be loaded');
      const {phone,assignments}=await contacts.json();
      const holders=await authorizedFetch('/api/admin/users?'+new URLSearchParams({role:'user',campaign:name,campaignPhone:String(phone)}),{cache:'no-store'});
      if(!holders.ok)throw await failure(holders,'Users could not be loaded');
      const {users}=await holders.json();
      const heads=await managers;
      if(id!==request.current)return;
      const byNumber=new Map(),ids=new Map();
      for(const row of Array.isArray(assignments)?assignments:[]){
        const key=String(row.phoneNumber);
        byNumber.set(key,[...(byNumber.get(key)??[]),row.username]);
        ids.set(key+'|'+row.username,row.id);
      }
      setState({session:name,phone:String(phone),byNumber,ids,
        users:[...heads.filter(m=>Number.isSafeInteger(m?.id) && typeof m.username==='string').map(({id,name,username})=>({id,name:name||username,username,manager:true})),
          ...(Array.isArray(users)?users:[]).map(({id,name,username})=>({id,name:name||username,username}))]});
    }catch{
      // Keep showing what was loaded; a number that went away shows nothing.
      if(id===request.current)setState(previous=>previous?.session===name?previous:null);
    }
  },[enabled]);
  useEffect(()=>{
    if(!enabled){setState(null);return;}
    setState(previous=>previous?.session===session?previous:null);
    load();
    const tick=setInterval(()=>{if(document.visibilityState==='visible')load();},POLL);
    const shown=()=>{if(document.visibilityState==='visible')load();};
    document.addEventListener('visibilitychange',shown);
    // A burst of saves (assigning many contacts) reloads once, just after the last one.
    let soon;
    const stop=onAssignmentsChanged(()=>{clearTimeout(soon);soon=setTimeout(load,300);});
    return ()=>{clearInterval(tick);clearTimeout(soon);stop();document.removeEventListener('visibilitychange',shown);};
  },[enabled,session,load]);
  // A message from a customer nobody holds yet: the prime manager may just have been given
  // them, so read again shortly (one read per burst) instead of waiting for the next poll.
  // The chat list's Assigned / Un-Assigned tabs then move the row within seconds.
  const nudged=useRef(0);
  useEffect(()=>()=>clearTimeout(nudged.current),[]);
  const nudge=useCallback(()=>{clearTimeout(nudged.current);nudged.current=setTimeout(load,2500);},[load]);

  // Move one customer to `username` only. Resolves with the server's answer.
  const reassign=useCallback(async(number,username)=>{
    if(!state || state.session!==SESSION)throw new Error('This number changed. Try again.');
    const self=!!me?.username && username===me.username;
    const manager=self?null:state.users.find(user=>user.manager && user.username===username);
    const response=await authorizedFetch('/api/campaign-contacts/'+(self?'self':manager?'manager':'reassign'),{method:'PUT',
      headers:{'Content-Type':'application/json','X-Campaign-Phone':state.phone},
      body:JSON.stringify(self?{phoneNumber:Number(number)}:manager?{phoneNumber:Number(number),userId:manager.id}:{phoneNumber:Number(number),username})});
    if(!response.ok){
      const error=await failure(response,'The customer could not be moved');
      if(response.status===409 || response.status===422)load();
      throw error;
    }
    const result=await response.json();
    announceAssignments();   // other tabs of this browser follow
    setState(previous=>{
      if(previous?.session!==state.session)return previous;
      const byNumber=new Map(previous.byNumber);
      byNumber.set(String(number),[result.username]);
      const ids=new Map(previous.ids);
      ids.set(String(number)+'|'+result.username,result.id);
      return {...previous,byNumber,ids};
    });
    return result;
  },[state,load,me?.username]);

  // Take one customer away from `username`: nobody else gains it.
  const unassign=useCallback(async(number,username)=>{
    if(!state || state.session!==SESSION)throw new Error('This number changed. Try again.');
    const id=state.ids.get(String(number)+'|'+username);
    if(id==null){load();throw new Error('This assignment changed. Try again.');}
    const response=await authorizedFetch('/api/campaign-contacts/'+encodeURIComponent(id),{method:'DELETE',headers:{'X-Campaign-Phone':state.phone}});
    // 404: someone already removed it, which is what was asked for.
    if(!response.ok && response.status!==404){
      const error=await failure(response,'The customer could not be unassigned');
      if(response.status===409 || response.status===422)load();
      throw error;
    }
    announceAssignments();
    setState(previous=>{
      if(previous?.session!==state.session)return previous;
      const byNumber=new Map(previous.byNumber),left=(byNumber.get(String(number))??[]).filter(name=>name!==username);
      if(left.length)byNumber.set(String(number),left);else byNumber.delete(String(number));
      return {...previous,byNumber};
    });
  },[state,load]);

  const current=enabled && state?.session===session ? state : null;
  const myName=me?.username?(me.name||me.username)+' (me)':'';
  const users=useMemo(()=>!current?[]:me?.username?[{id:null,username:me.username,name:myName,self:true},...current.users.filter(user=>user.username!==me.username)]:current.users,
    [current,me?.username,myName]);
  return {
    ready:!!current,
    users,
    assigneesOf:number=>current?.byNumber.get(String(number))??[],
    reassign,
    unassign,
    nudge
  };
}
