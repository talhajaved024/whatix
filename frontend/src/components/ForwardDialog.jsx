import {useEffect,useLayoutEffect,useMemo,useRef,useState} from "react";
import {forwardMessage} from "../sender.js";
import Icon from "./Icon.jsx";

// Forward one message to other chats of the open WhatsApp number, as WhatsApp's own
// Forward does (the copy arrives marked "Forwarded"). At most FORWARD_MAX chats at a
// time, the same limit WhatsApp itself applies, so a forward can never become a bulk
// send. The chats offered are the ones in the person's own chat list; the server
// checks every one again. Chats are sent to one after another, each with its result,
// and the ones that failed can be tried again.
export const FORWARD_MAX=5;
const PAGE=200;

// chats: [{id, search}] (id: the chat's key in the chat list; search: lower-case text to match).
// renderName(id): how the chat is named in the list. onDone(sentTo): every chat was reached.
export default function ForwardDialog({preview,messageId,chats,renderName,onClose,onDone}){
  const dialog=useRef(null);
  const [picked,setPicked]=useState(()=>new Set());
  const [query,setQuery]=useState("");
  const [shown,setShown]=useState(PAGE);
  const [busy,setBusy]=useState(false);
  // chat id -> "sending" | "sent" | the reason it failed
  const [results,setResults]=useState(()=>new Map());
  const alive=useRef(true);
  useLayoutEffect(()=>{const el=dialog.current;el.showModal();return ()=>{alive.current=false;el.close();};},[]);
  const needle=query.trim().toLowerCase(),digits=query.replace(/[^\d]/g,"");
  const filtered=useMemo(()=>!needle?chats:chats.filter(chat=>chat.search.includes(needle) || (digits && chat.id.includes(digits))),[chats,needle,digits]);
  useEffect(()=>setShown(PAGE),[needle]);
  const full=picked.size>=FORWARD_MAX;
  const started=results.size>0;
  const failed=[...results].filter(([,state])=>state!=="sent" && state!=="sending").map(([id])=>id);
  function toggle(id){
    setPicked(previous=>{
      const next=new Set(previous);
      if(next.has(id))next.delete(id);
      else if(next.size<FORWARD_MAX)next.add(id);
      return next;
    });
  }
  async function send(ids){
    if(busy || !ids.length)return;
    setBusy(true);
    const done=[];
    let failures=0;
    for(const id of ids){
      if(!alive.current)return;
      setResults(previous=>new Map(previous).set(id,"sending"));
      try{await forwardMessage(id,messageId);done.push(id);if(alive.current)setResults(previous=>new Map(previous).set(id,"sent"));}
      catch(error){
        failures++;
        if(alive.current)setResults(previous=>new Map(previous).set(id,String(error.message||"Not forwarded").replace(/^HTTP \d+ · /,"").slice(0,160)));
      }
    }
    if(!alive.current)return;
    setBusy(false);
    if(!failures)onDone([...picked]);
  }
  const count=picked.size;
  return <dialog ref={dialog} className="idle-dialog recipient-picker forward-dialog" aria-labelledby="forward-title"
    onCancel={event=>{event.preventDefault();if(!busy)onClose();}}>
    <h2 id="forward-title">Forward message</h2>
    <div className="recipient-picker-body">
      <blockquote className="forward-preview"><Icon name="forward" size={15}/><span>{preview}</span></blockquote>
      {started ? <ul className="recipient-list forward-results" aria-live="polite">
        {[...results].map(([id,state])=><li key={id}><span className="forward-to">{renderName(id)}</span>
          <span className={"forward-state"+(state==="sent"?" ok":state==="sending"?"":" bad")}>{state==="sent"?"Forwarded":state==="sending"?"Forwarding…":state}</span></li>)}
      </ul> : <>
        <p>Choose up to <strong>{FORWARD_MAX}</strong> chats of this WhatsApp number. The message arrives marked as forwarded.</p>
        <div className="recipient-tools">
          <label className="recipient-search"><Icon name="search" size={16}/><span className="visually-hidden">Search chats</span>
            <input type="search" placeholder="Search name or number" value={query} autoFocus onChange={event=>setQuery(event.target.value)}/></label>
        </div>
        <p className={"recipient-count"+(full?" full":"")} role="status">{count} of {FORWARD_MAX} selected{full && " · untick a chat to choose another"}</p>
        <ul className="recipient-list">
          {filtered.slice(0,shown).map(({id})=><li key={id}>
            <label className={!picked.has(id) && full?"locked":undefined}>
              <input type="checkbox" checked={picked.has(id)} disabled={!picked.has(id) && full} onChange={()=>toggle(id)}/>
              <span>{renderName(id)}</span>
            </label>
          </li>)}
          {!filtered.length && <li className="recipient-empty">{chats.length?"No chat matches “"+query+"”.":"There is no other chat to forward to yet."}</li>}
        </ul>
        {filtered.length>shown && <button type="button" className="label-show-all" onClick={()=>setShown(value=>value+PAGE)}>
          Show more ({filtered.length-shown} not shown)</button>}
      </>}
    </div>
    <div className="idle-actions">
      <button type="button" className="idle-leave" disabled={busy} onClick={onClose}>{started && !busy?"Close":"Cancel"}</button>
      {started ? failed.length>0 && <button type="button" className="idle-keep" disabled={busy} onClick={()=>send(failed)}>Try the {failed.length} failed again</button>
        : <button type="button" className="idle-keep" disabled={!count || busy} onClick={()=>send([...picked])}>
          {count?"Forward to "+count+(count===1?" chat":" chats"):"Choose a chat"}</button>}
    </div>
  </dialog>;
}
