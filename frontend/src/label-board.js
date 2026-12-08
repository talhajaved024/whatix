// The WhatsApp Business labels of one WhatsApp number with the customers carrying
// each: the server's /api/label-board (one copy per number, shared by everyone; a
// regular user gets their own labels and customers only). Read by the CRM board,
// the Dashboard and the chat list's row menu, which all share the last answer.
import {useCallback,useEffect,useRef,useState} from 'react';
import {authorizedFetch,onAuthChange} from './auth.js';
import {campaignApi} from './inbox.js';
import {labelPalette} from './business-labels.js';

const POLL=30000;
const remembered=new Map();
onAuthChange(signedIn=>{if(!signedIn)remembered.clear();});
export const colorOf=label=>/^#[0-9a-f]{6}$/i.test(label.colorHex||'')?label.colorHex:labelPalette[label.color]||labelPalette[0];
export const keyOf=member=>member.phone||'lid:'+member.lid;
const order=(a,b)=>!a.phone===!b.phone?(a.phone||a.lid).localeCompare(b.phone||b.lid):a.phone?-1:1;

// The board after a customer's labels changed, before the server confirms it.
function changed(data,member,add,remove){
  const key=keyOf(member);
  return {...data,labels:data.labels.map(label=>{
    const has=label.members.some(m=>keyOf(m)===key);
    if(remove.includes(label.id) && has)return {...label,total:Math.max(0,label.total-1),members:label.members.filter(m=>keyOf(m)!==key)};
    if(add.includes(label.id) && !has)return {...label,total:label.total+1,members:[...label.members,member].sort(order)};
    return label;
  })};
}

// Also read by the Dashboard, which shares the remembered answer.
export function useLabelBoard(session){
  const [state,setState]=useState(()=>({session,data:remembered.get(session)??null,error:''}));
  const [reload,setReload]=useState(0);
  // Changes still being saved: an answer read meanwhile would undo them on screen.
  const saving=useRef(0);
  useEffect(()=>{
    if(!session)return;
    const controller=new AbortController();
    setState(previous=>previous.session===session?previous:{session,data:remembered.get(session)??null,error:''});
    async function load(){
      if(saving.current)return;
      try{
        const response=await authorizedFetch(campaignApi(session,'/api/label-board'),{cache:'no-store',signal:controller.signal});
        const body=await response.json().catch(()=>null);
        if(controller.signal.aborted || saving.current)return;
        if(!response.ok || !Array.isArray(body?.labels))throw new Error(typeof body?.error==='string'?body.error:'The WhatsApp labels could not be loaded (HTTP '+response.status+').');
        remembered.set(session,body);
        // The same answer again changes nothing on screen.
        setState(previous=>previous.session===session && previous.data?.at===body.at && previous.data?.stamp===body.stamp && !previous.error?previous:{session,data:body,error:''});
      }catch(error){
        if(!controller.signal.aborted)setState(previous=>({...previous,session,error:error.message||'The WhatsApp labels could not be loaded.'}));
      }
    }
    load();
    const poll=setInterval(()=>{if(document.visibilityState==='visible')load();},POLL);
    return ()=>{controller.abort();clearInterval(poll);};
  },[session,reload]);
  // Add and remove labels of one customer: shown at once, then saved.
  const change=useCallback(async(member,add,remove)=>{
    saving.current++;
    setState(previous=>previous.session===session && previous.data?{...previous,data:changed(previous.data,member,add,remove)}:previous);
    try{
      const response=await authorizedFetch(campaignApi(session,'/api/business-labels/chat-labels'),{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({contactId:member.phone||member.lid+'@lid',add,remove})});
      if(!response.ok){
        const body=await response.json().catch(()=>null);
        throw new Error(typeof body?.error==='string'?body.error:response.status===403?'You cannot change the labels of this customer.':'The labels could not be changed (HTTP '+response.status+').');
      }
    }finally{
      saving.current--;
      // Read again either way: to confirm it, or to put the card back.
      if(!saving.current)setReload(n=>n+1);
    }
  },[session]);
  return {...(state.session===session?state:{session,data:null,error:''}),change};
}

