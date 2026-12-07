import {useSyncExternalStore} from 'react';
import {onAuthChange} from './auth.js';

// Pop-up chat windows for customers, docked at the bottom of the window beside
// team chat (components/CustomerChats.jsx). A chat button outside the Chat tab
// (CRM board, Calendar, Whatix AI) opens one, so the person stays where they are.
// - A window is one customer on one WhatsApp number: {key, session, phone,
//   minimized, focus}. Newest first; at most MAX open, the oldest closes.
// - Kept in memory for this tab only and closed at sign-out, so the next person on
//   this browser never finds a conversation left open.
// - Nothing here grants access: every read and send is checked by the server
//   against the number and the customer, as in the Chat tab.
const MAX=3;
let windows=[],tick=0;
const listeners=new Set();
const publish=next=>{windows=next;for(const listener of [...listeners])listener();};
onAuthChange(signedIn=>{if(!signedIn && windows.length)publish([]);});
const validSession=name=>typeof name==='string' && /^[a-zA-Z0-9_-]{1,100}$/.test(name);
// On a phone a window covers the width of the screen: only one stays open.
const narrow=()=>typeof matchMedia==='function' && matchMedia('(max-width:719px)').matches;

export function openCustomerChat(session,phone){
  const digits=String(phone??'').replace(/^\+/,'');
  if(!validSession(session) || !/^[1-9]\d{5,19}$/.test(digits))return false;
  const key=session+':'+digits,one=narrow();
  const others=windows.filter(item=>item.key!==key).map(item=>one && !item.minimized?{...item,minimized:true}:item);
  publish([{key,session,phone:digits,minimized:false,focus:++tick},...others].slice(0,MAX));
  return true;
}
export function minimizeCustomerChat(key){
  const one=narrow();
  publish(windows.map(item=>item.key===key?{...item,minimized:!item.minimized,focus:item.minimized?++tick:item.focus}
    :one && !item.minimized?{...item,minimized:true}:item));
}
export const closeCustomerChat=key=>publish(windows.filter(item=>item.key!==key));
const subscribe=listener=>{listeners.add(listener);return ()=>listeners.delete(listener);};
export const useCustomerChats=()=>useSyncExternalStore(subscribe,()=>windows);
