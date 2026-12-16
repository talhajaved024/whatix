import {useEffect,useLayoutEffect,useMemo,useRef,useState} from "react";
import {forwardMessage,sendText} from "../sender.js";
import {authorizedFetch} from "../auth.js";
import Icon from "./Icon.jsx";

// Forward one message to other chats of the open WhatsApp number, as WhatsApp's own
// Forward does (the copy arrives marked "Forwarded"). At most FORWARD_MAX chats at a
// time, the same limit WhatsApp itself applies, so a forward can never become a bulk
// send. The chats offered are the ones in the person's own chat list; the server
// checks every one again. Chats are sent to one after another, each with its result,
// and the ones that failed can be tried again.
// groups (admins): every group of the number is offered too (GET /api/chat-groups),
// whatever part of the chat list is paged in or filtered to a campaign; before
// 10 December 2026 a group not yet loaded in the list could not be chosen.
// An optional message (16 December 2026) goes to each chat right after the forwarded copy,
// as a message of its own, as WhatsApp's own "Add a message" on Forward does: WhatsApp
// cannot put a caption on a forwarded message. A chat whose copy went but whose message
// did not is retried with the message only, so nobody gets the copy twice.
export const FORWARD_MAX=5;
export const FORWARD_NOTE_MAX=4000;
const PAGE=200;

// chats: [{id, search}] (id: the chat's key in the chat list; search: lower-case text to match).
// renderName(id): how the chat is named in the list. onDone(sentTo,withMessage): every chat was reached.
const isGroup=id=>/@g\.us$/.test(id);
export default function ForwardDialog({preview,messageId,chats:listed,groups=false,renderName,onClose,onDone}){
  const dialog=useRef(null);
  const [picked,setPicked]=useState(()=>new Set());
  const [query,setQuery]=useState("");
  const [shown,setShown]=useState(PAGE);
  const [busy,setBusy]=useState(false);
  // chat id -> "sending" | "sent" | the reason it failed
  const [results,setResults]=useState(()=>new Map());
  const [note,setNote]=useState("");
  // Chats the copy already reached, so a retry sends only the message.
  const forwarded=useRef(new Set());
  const alive=useRef(true);
  // The number's groups, read once when the dialog opens: null while read, [] if none or refused.
  const [extra,setExtra]=useState(()=>groups?null:[]);
  useEffect(()=>{
    if(!groups)return;
    const controller=new AbortController();
    authorizedFetch("/api/chat-groups",{cache:"no-store",signal:controller.signal})
      .then(response=>response.ok?response.json():null)
      .then(body=>{if(!controller.signal.aborted)setExtra(Array.isArray(body?.groups)?body.groups.filter(g=>typeof g?.id==="string"&&isGroup(g.id)):[]);},
        ()=>{if(!controller.signal.aborted)setExtra([]);});
    return ()=>controller.abort();
  },[groups]);
  // The list's own chats first, in its order; then the groups it does not hold yet.
  const names=useMemo(()=>new Map((extra??[]).filter(g=>g.name).map(g=>[g.id,String(g.name).slice(0,200)])),[extra]);
  const chats=useMemo(()=>{
    if(!extra?.length)return listed;
    const have=new Set(listed.map(chat=>chat.id));
    return [...listed,...extra.filter(g=>!have.has(g.id)).map(g=>({id:g.id,search:(g.id+" "+(g.name||"")).toLowerCase()}))];
  },[listed,extra]);
  const nameOf=id=>{const shown=renderName(id);return shown===id&&names.has(id)?names.get(id):shown;};
  useLayoutEffect(()=>{const el=dialog.current;el.showModal();return ()=>{alive.current=false;el.close();};},[]);
  const needle=query.trim().toLowerCase(),digits=query.replace(/[^\d]/g,"");
  const filtered=useMemo(()=>!needle?chats:chats.filter(chat=>chat.search.includes(needle) || (digits && chat.id.includes(digits))),[chats,needle,digits]);
  useEffect(()=>setShown(PAGE),[needle]);
  const full=picked.size>=FORWARD_MAX;
  const started=results.size>0;
  const text=note.trim();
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
      const reason=error=>String(error.message||"").replace(/^HTTP \d+ · /,"").slice(0,160);
      try{
        if(!forwarded.current.has(id)){await forwardMessage(id,messageId);forwarded.current.add(id);}
        if(text){
          try{await sendText(id,text);}
          catch(error){throw Object.assign(new Error("Forwarded, but your message was not sent: "+(reason(error)||"try again")),{partial:true});}
        }
        done.push(id);
        if(alive.current)setResults(previous=>new Map(previous).set(id,"sent"));
      }catch(error){
        failures++;
        if(alive.current)setResults(previous=>new Map(previous).set(id,error.partial?error.message:reason(error)||"Not forwarded"));
      }
    }
    if(!alive.current)return;
    setBusy(false);
    if(!failures)onDone([...picked],!!text);
  }
  const count=picked.size;
  return <dialog ref={dialog} className="idle-dialog recipient-picker forward-dialog" aria-labelledby="forward-title"
    onCancel={event=>{event.preventDefault();if(!busy)onClose();}}>
    <h2 id="forward-title">Forward message</h2>
    <div className="recipient-picker-body">
      <blockquote className="forward-preview"><Icon name="forward" size={15}/><span>{preview}</span></blockquote>
      {started ? <ul className="recipient-list forward-results" aria-live="polite">
        {[...results].map(([id,state])=><li key={id}><span className="forward-to">{nameOf(id)}</span>
          <span className={"forward-state"+(state==="sent"?" ok":state==="sending"?"":" bad")}>{state==="sent"?(text?"Forwarded with your message":"Forwarded"):state==="sending"?"Forwarding…":state}</span></li>)}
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
              <span>{nameOf(id)}{isGroup(id)&&<small className="forward-kind">Group</small>}</span>
            </label>
          </li>)}
          {!filtered.length && extra!==null && <li className="recipient-empty">{chats.length?"No chat matches “"+query+"”.":"There is no other chat to forward to yet."}</li>}
          {extra===null && <li className="recipient-empty" aria-live="polite">Loading groups…</li>}
        </ul>
        {filtered.length>shown && <button type="button" className="label-show-all" onClick={()=>setShown(value=>value+PAGE)}>
          Show more ({filtered.length-shown} not shown)</button>}
      </>}
      {started && text && <blockquote className="forward-preview forward-note-preview"><Icon name="chat" size={15}/><span>{text}</span></blockquote>}
    </div>
    {/* Outside the scrolling list, so it is in view however long the list of chats. */}
    {!started && <label className="forward-note">
      <span>Add a message <small>(optional)</small></span>
      <textarea rows={2} maxLength={FORWARD_NOTE_MAX} value={note} disabled={busy} placeholder="Sent right after the forwarded message"
        onChange={event=>setNote(event.target.value)}
        onKeyDown={event=>{if(event.key==="Enter" && (event.ctrlKey||event.metaKey) && count && !busy){event.preventDefault();send([...picked]);}}}/>
      {note.length>FORWARD_NOTE_MAX-200 && <small className="forward-note-count">{note.length} / {FORWARD_NOTE_MAX}</small>}
    </label>}
    <div className="idle-actions">
      <button type="button" className="idle-leave" disabled={busy} onClick={onClose}>{started && !busy?"Close":"Cancel"}</button>
      {started ? failed.length>0 && <button type="button" className="idle-keep" disabled={busy} onClick={()=>send(failed)}>Try the {failed.length} failed again</button>
        : <button type="button" className="idle-keep" disabled={!count || busy} onClick={()=>send([...picked])}>
          {count?"Forward to "+count+(count===1?" chat":" chats"):"Choose a chat"}</button>}
    </div>
  </dialog>;
}
