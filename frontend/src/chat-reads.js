import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {authorizedFetch} from './auth.js';

// The signed-in person's own unread counts in the open WhatsApp number (server:
// chat-reads.js). One person opening a chat clears it for them only; everyone else
// who may open the chat keeps seeing it unread until they open it themselves.
// "Mark as unread" is per person too.
// - Read when the chat view mounts, every POLL while the tab is visible, when it
//   becomes visible, and shortly after a live message arrives (nudge).
// - enabled: null until the first answer; false when the server keeps no message copy
//   (MESSAGE_STORE=off) or cannot answer: the chat list then falls back to its old,
//   per-browser count of messages received live.
// - A change (read, mark unread) shows at once; an older answer still on its way is
//   dropped so it cannot bring a cleared count back.
// /api/chat-reads is a per-number route: authorizedFetch sends it to the open inbox.
const POLL=45000,NUDGE_MS=1500;
const empty={enabled:null,chats:new Map()};
async function post(path,body){
  let response;
  try{response=await authorizedFetch('/api/chat-reads'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});}
  catch{throw new Error('Could not reach the server. Check your connection and try again.');}
  if(!response.ok){
    const data=await response.json().catch(()=>null);
    throw new Error(typeof data?.error==='string'?data.error:'The chat could not be updated (HTTP '+response.status+').');
  }
}
// contacts: linked ID -> phone (the chat view's own map), so a linked-ID row finds the
// count the server keeps under the customer's phone. active: false while the chat view
// is hidden behind another tab (nothing is polled; read again when it is shown).
export function useChatReads(session,contacts,active=true){
  const [state,setState]=useState(empty);
  const seq=useRef(0),nudged=useRef(null);
  const load=useCallback(async()=>{
    const mine=++seq.current;
    try{
      const response=await authorizedFetch('/api/chat-reads',{cache:'no-store'});
      if(!response.ok)throw new Error('HTTP '+response.status);
      const body=await response.json();
      if(mine!==seq.current)return;
      setState({enabled:body?.enabled!==false,chats:new Map(Object.entries(body?.chats??{}))});
    }catch{
      // Keep what is shown; before any answer, fall back to the local count.
      if(mine===seq.current)setState(previous=>previous.enabled===null?{enabled:false,chats:new Map()}:previous);
    }
  },[]);
  useEffect(()=>{seq.current++;setState(empty);},[session]);   // another number: an answer for the last one is dropped
  useEffect(()=>{
    if(!active)return;
    load();
    const again=()=>{if(document.visibilityState==='visible')load();};
    const poll=setInterval(again,POLL);
    document.addEventListener('visibilitychange',again);
    return ()=>{clearInterval(poll);clearTimeout(nudged.current);document.removeEventListener('visibilitychange',again);};
  },[session,load,active]);
  const nudge=useCallback(()=>{clearTimeout(nudged.current);nudged.current=setTimeout(load,NUDGE_MS);},[load]);
  const lookup=useCallback(key=>{
    if(!key)return null;
    const found=state.chats.get(key);
    if(found || !key.endsWith('@lid'))return found??null;
    const phone=contacts?.get(key);
    return phone?state.chats.get(String(phone))??null:null;
  },[state.chats,contacts]);
  // The server's key for a row: its phone when a linked ID's phone is known.
  const keyOf=useCallback(key=>state.chats.has(key) || !key.endsWith('@lid')?key:contacts?.get(key)?String(contacts.get(key)):key,[state.chats,contacts]);
  const change=useCallback((key,next)=>{
    seq.current++;   // an answer already on its way is older than this change
    setState(previous=>{
      const chats=new Map(previous.chats),k=previous.chats.has(key) || !key.endsWith('@lid')?key:contacts?.get(key)?String(contacts.get(key)):key;
      if(next)chats.set(k,next);else chats.delete(k);
      return {...previous,chats};
    });
  },[contacts]);
  // Read up to upTo (ms): opening the chat. Failing is not shown: the next answer brings it back.
  const read=useCallback((key,upTo)=>{
    change(key,null);
    return post('/read',{chatId:keyOf(key),upTo}).catch(()=>load());
  },[change,keyOf,load]);
  const markUnread=useCallback(async key=>{
    change(key,{count:0,last:null,marked:true});
    try{await post('/unread',{chatId:keyOf(key)});}
    catch(error){load();throw error;}
  },[change,keyOf,load]);
  return useMemo(()=>({enabled:state.enabled,chats:state.chats,lookup,read,markUnread,nudge,reload:load}),[state,lookup,read,markUnread,nudge,load]);
}
