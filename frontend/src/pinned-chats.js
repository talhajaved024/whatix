import {useCallback,useEffect,useRef,useState} from "react";
import {authorizedFetch} from "./auth.js";
import {SESSION,useInboxSession} from "./inbox.js";

// The chats the signed-in person pinned to the top of their own chat list in the
// open WhatsApp number (the server's pinned-chats.js). Private to them and kept on
// the server, so their other devices show the same pins. Read when the number is
// opened and when the window is looked at again; a change shows at once and is
// put back if the server refuses it.
export const PIN_MAX=20;

export function usePinnedChats(){
  const session=useInboxSession();
  const [state,setState]=useState({session,pinned:[]});
  const saving=useRef(0);
  useEffect(()=>{
    const controller=new AbortController();
    setState(previous=>previous.session===session?previous:{session,pinned:[]});
    async function load(){
      if(saving.current)return;
      try{
        const response=await authorizedFetch("/api/pinned-chats",{cache:"no-store",signal:controller.signal});
        if(!response.ok){await response.body?.cancel();return;}
        const body=await response.json();
        if(controller.signal.aborted || saving.current || SESSION!==session || !Array.isArray(body?.pinned))return;
        setState(previous=>previous.session===session && previous.pinned.join()===body.pinned.join()?previous:{session,pinned:body.pinned});
      }catch{/* keep what is shown */}
    }
    load();
    const shown=()=>{if(document.visibilityState==="visible")load();};
    window.addEventListener("focus",shown);
    return ()=>{controller.abort();window.removeEventListener("focus",shown);};
  },[session]);
  // Pin or unpin one chat (its key in the chat list). Rejects with the server's reason.
  const toggle=useCallback(async(id,pinned)=>{
    if(SESSION!==session)throw new Error("This number changed. Try again.");
    let before;
    saving.current++;
    setState(previous=>{
      before=previous.pinned;
      return {...previous,pinned:pinned?[id,...previous.pinned.filter(item=>item!==id)]:previous.pinned.filter(item=>item!==id)};
    });
    try{
      const response=await authorizedFetch("/api/pinned-chats/"+encodeURIComponent(id),{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({pinned})});
      const body=await response.json().catch(()=>null);
      if(!response.ok || !Array.isArray(body?.pinned))throw new Error(typeof body?.error==="string"?body.error:response.status===403?"You cannot pin this chat.":"The chat could not be "+(pinned?"pinned":"unpinned")+" (HTTP "+response.status+").");
      setState(previous=>previous.session===session?{session,pinned:body.pinned}:previous);
    }catch(error){
      setState(previous=>previous.session===session && before?{session,pinned:before}:previous);
      throw error;
    }finally{saving.current--;}
  },[session]);
  return {pinned:state.session===session?state.pinned:[],toggle};
}
