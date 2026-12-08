import {useCallback,useEffect,useState} from 'react';
import {authorizedFetch,onAuthChange} from './auth.js';

// Quick replies of the open WhatsApp number (server: quick-replies.js), shown when
// "/" is typed in the chat. WAHA cannot read the ones saved in the WhatsApp Business
// app, so Whatix keeps its own list per number; admins manage it.
// The list is read when first needed and kept for this tab for a minute per number
// (wiped at sign-out). A change made here rereads it at once (QUICK_CHANGED).
// /api/quick-replies is a per-number route: authorizedFetch sends it to the open inbox.
const FRESH=60000;
const cache=new Map();   // session -> {at, replies}
onAuthChange(signedIn=>{if(!signedIn)cache.clear();});
export const QUICK_CHANGED='whatix:quick-replies-changed';
async function call(path='',{method='GET',body}={}){
  let response;
  try{
    response=await authorizedFetch('/api/quick-replies'+path,{method,cache:'no-store',
      ...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  }catch{throw new Error('Could not reach the server. Check your connection and try again.');}
  if(response.status===204)return null;
  const data=await response.json().catch(()=>null);
  if(!response.ok)throw Object.assign(new Error(typeof data?.error==='string'?data.error:'Something went wrong (HTTP '+response.status+').'),{status:response.status});
  return data;
}
const changed=session=>{cache.delete(session);window.dispatchEvent(new CustomEvent(QUICK_CHANGED,{detail:{session}}));};
export const quickApi={
  add:async(session,body)=>{const saved=await call('',{method:'POST',body});changed(session);return saved;},
  update:async(session,id,body)=>{const saved=await call('/'+encodeURIComponent(id),{method:'PUT',body});changed(session);return saved;},
  remove:async(session,id)=>{await call('/'+encodeURIComponent(id),{method:'DELETE'});changed(session);}
};
// {replies (null until read), error, load(force)}. Nothing is read until load() is called.
export function useQuickReplies(session){
  const [replies,setReplies]=useState(()=>cache.get(session)?.replies??null);
  const [error,setError]=useState('');
  const load=useCallback(async(force=false)=>{
    const known=cache.get(session);
    if(!force && known && Date.now()-known.at<FRESH){setReplies(known.replies);return;}
    try{
      const body=await call();
      const list=Array.isArray(body?.replies)?body.replies:[];
      cache.set(session,{at:Date.now(),replies:list});
      setReplies(list);setError('');
    }catch(err){setError(err.message);setReplies(previous=>previous??[]);}
  },[session]);
  useEffect(()=>{
    setReplies(cache.get(session)?.replies??null);
    const reread=event=>{if(event.detail?.session===session)load(true);};
    window.addEventListener(QUICK_CHANGED,reread);
    return ()=>window.removeEventListener(QUICK_CHANGED,reread);
  },[session,load]);
  return {replies,error,load};
}
// The replies matching what follows "/": shortcuts that start with it first, then
// those containing it, then those whose message contains it.
export function matchReplies(replies,query,limit=50){
  const q=query.toLowerCase(),score=reply=>{
    const shortcut=reply.shortcut.toLowerCase();
    return shortcut.startsWith(q)?0:shortcut.includes(q)?1:reply.message.toLowerCase().includes(q)?2:3;
  };
  return (replies??[]).map(reply=>[score(reply),reply]).filter(([rank])=>rank<3)
    .sort((a,b)=>a[0]-b[0] || a[1].shortcut.localeCompare(b[1].shortcut)).slice(0,limit).map(([,reply])=>reply);
}
