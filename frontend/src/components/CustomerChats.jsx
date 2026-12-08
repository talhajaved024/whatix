// Pop-up chat windows for customers, docked beside team chat (customer-chats.js):
// one customer's conversation on one WhatsApp number, with its history, that can be
// answered, minimized and closed without leaving the screen it was opened from.
// - History: the newest PAGE messages, and older ones on request. Read from the
//   number the window belongs to, which need not be the one open in the Chat tab.
// - New messages: the newest page is read again every POLL_MS while the window is
//   open and the tab is visible, slower once the chat has been quiet, and every
//   MINIMIZED_MS while minimized (for its unread badge). Nothing is read while the
//   tab is hidden. A page whose rows did not change re-renders nothing.
// - Admins: a customer's messages can sit under a WhatsApp linked ID as well as
//   the phone. The server says which IDs it knows (no WhatsApp request) and each
//   is read; regular users' chats are always addressed by phone.
// - Sending: text, and photos, videos and files. A file is added with the paperclip,
//   by dropping it on the window, or by pasting it (a screenshot, a copied image);
//   it waits above the message box until Send, and the typed text goes as the
//   caption of the first one. At most ATTACH_MAX files per message. Voice notes and
//   bulk sends stay in the Chat tab ("Open in Chat" goes there).
// - No read receipt is sent from a pop-up: the customer's messages stay unread on
//   WhatsApp until opened in the Chat tab.
// - The server checks every read and send against the number and the customer.
import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from "react";
import {authorizedFetch} from "../auth.js";
import {campaignApi} from "../inbox.js";
import {sendFile,sendImage,sendText,sendVideo,uploadSizeError} from "../sender.js";
import {carriesFiles,fileKind,namedFile,readBase64,transferFiles} from "../attachments.js";
import {byTime,historicalMessage,pageTimestamps} from "../waha-history.js";
import {useMyCampaigns} from "../campaign-directory.js";
import {useContactAliases} from "../contact-aliases.js";
import {closeCustomerChat,minimizeCustomerChat,useCustomerChats} from "../customer-chats.js";
import {linkify} from "../linkify.jsx";
import {rangeLabel,rangeQuery,useDateRange} from "../date-range.js";
import Icon from "./Icon.jsx";
import "./team-chat.css";

const ATTACH_MAX=5;
const PAGE=30,POLL_MS=8000,QUIET_POLL_MS=20000,QUIET_AFTER=8,MINIMIZED_MS=30000,KEEP=400;
const clock=at=>new Date(at).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"});
const day=at=>new Date(at).toLocaleDateString([],{weekday:"short",day:"numeric",month:"short"});

// filter: the shared date range as WAHA's message filter (date-range.js), so only that period is read.
async function readPage(session,chatId,offset,signal,filter=""){
  const root=campaignApi(session,"/api/"+encodeURIComponent(session)+"/chats/"+encodeURIComponent(chatId)+"/messages?limit="+PAGE+"&offset="+offset+filter+"&downloadMedia=");
  let response=await authorizedFetch(root+"true",{signal,cache:"no-store"});
  // WhatsApp could not fetch a file in time: the messages without their media.
  if([502,503,504].includes(response.status)){
    await response.body?.cancel();
    signal.throwIfAborted();
    response=await authorizedFetch(root+"false",{signal,cache:"no-store"});
  }
  if(!response.ok){
    await response.body?.cancel();
    throw Object.assign(new Error(response.status===403?"You don’t have access to this chat."
      :response.status===409?"This WhatsApp number is not connected right now."
      :"The conversation could not be loaded (HTTP "+response.status+")."),{status:response.status});
  }
  const rows=await response.json();
  if(!Array.isArray(rows))throw new Error("The conversation could not be read.");
  const mediaUrl=path=>campaignApi(session,path);
  const times=pageTimestamps(rows);
  return {full:rows.length>=PAGE,items:rows.map((msg,index)=>historicalMessage(chatId,msg,times[index],mediaUrl)).filter(Boolean)};
}

// The chat IDs to read for this customer: the phone, and for an admin any linked ID
// the server already knows to be the same customer.
async function chatIds(session,phone,admin,signal){
  const own=phone+"@c.us";
  if(!admin)return [own];
  try{
    const response=await authorizedFetch(campaignApi(session,"/api/chat-ids/"+phone),{signal,cache:"no-store"});
    if(!response.ok){await response.body?.cancel();return [own];}
    const ids=(await response.json())?.ids;
    const valid=Array.isArray(ids)?ids.filter(id=>typeof id==="string" && /^\d{1,20}@(?:c\.us|lid)$/.test(id)).slice(0,3):[];
    return valid.includes(own)?valid:[own,...valid].slice(0,3);
  }catch(error){
    if(signal.aborted)throw error;
    return [own];
  }
}

// What changes on screen about a message: used to skip updates that change nothing.
const stamp=item=>item.id+"|"+(item.results?.[0]?.ack??"")+"|"+(item.src||"")+"|"+(item.text||"").length;

function useConversation(session,phone,admin,minimized,range){
  const filter=rangeQuery(range);
  const [state,setState]=useState({items:[],loading:true,error:"",older:null,loadingOlder:false});
  const [attempt,setAttempt]=useState(0);
  const live=useRef(null);
  const quiet=useRef(minimized);
  quiet.current=minimized;
  useEffect(()=>{
    const controller=new AbortController(),{signal}=controller;
    let timer,unchanged=0,ids=null,busy=false;
    const merge=(found,more)=>setState(previous=>{
      const map=new Map(previous.items.map(item=>[item.id,item]));
      let changed=false;
      for(const item of found){
        const before=map.get(item.id);
        // A row read without its media never replaces one that has it.
        if(before && (stamp(before)===stamp(item) || (before.src && !item.src)))continue;
        map.set(item.id,item);changed=true;
      }
      unchanged=changed?0:unchanged+1;
      const older=more===undefined?previous.older:more;
      if(!changed && !previous.loading && !previous.error && older===previous.older)return previous;
      const items=changed?[...map.values()].sort(byTime).slice(-KEEP):previous.items;
      return {...previous,items,loading:false,error:"",older};
    });
    async function newest(first){
      if(busy)return;
      busy=true;
      try{
        ids??=await chatIds(session,phone,admin,signal);
        const pages=await Promise.all(ids.map(id=>readPage(session,id,0,signal,filter)));
        if(signal.aborted)return;
        merge(pages.flatMap(page=>page.items),first?(pages.some(page=>page.full)?PAGE:null):undefined);
      }catch(error){
        if(signal.aborted)return;
        // A failed refresh keeps what is shown; only the first read reports it.
        if(first)setState(previous=>({...previous,loading:false,error:error.message}));
        else unchanged++;
      }finally{busy=false;}
    }
    const wait=()=>quiet.current?MINIMIZED_MS:unchanged>=QUIET_AFTER?QUIET_POLL_MS:POLL_MS;
    function schedule(delay=wait()){
      clearTimeout(timer);
      timer=setTimeout(async()=>{
        if(document.visibilityState==="visible")await newest(false);
        if(!signal.aborted)schedule();
      },delay);
    }
    const shown=()=>{if(document.visibilityState==="visible")schedule(300);};
    setState({items:[],loading:true,error:"",older:null,loadingOlder:false});
    newest(true).then(()=>{if(!signal.aborted)schedule();});
    document.addEventListener("visibilitychange",shown);
    live.current={
      soon:()=>{unchanged=0;schedule(1200);},
      older:async offset=>{
        setState(previous=>({...previous,loadingOlder:true}));
        try{
          const pages=await Promise.all((ids??[phone+"@c.us"]).map(id=>readPage(session,id,offset,signal,filter)));
          if(signal.aborted)return;
          merge(pages.flatMap(page=>page.items),pages.some(page=>page.full)?offset+PAGE:null);
        }catch{/* the button stays, to try again */}
        if(!signal.aborted)setState(previous=>({...previous,loadingOlder:false}));
      }};
    return ()=>{controller.abort();clearTimeout(timer);document.removeEventListener("visibilitychange",shown);live.current=null;};
  // A new date range starts the window again with that period.
  },[session,phone,admin,attempt,filter]);
  // Expanded again: the newest messages now, not at the next slow check.
  useEffect(()=>{if(!minimized)live.current?.soon();},[minimized]);
  return {...state,retry:()=>setAttempt(n=>n+1),soon:()=>live.current?.soon(),loadOlder:()=>{if(state.older!==null)live.current?.older(state.older);}};
}

function Media({item}){
  const [failed,setFailed]=useState(false);
  const name=item.filename||"Attachment";
  if(!item.src || failed)return <span className="cc-file is-missing"><Icon name="document" size={15}/>{item.kind==="image"?"Photo":item.kind==="video"?"Video":item.kind==="voice"?"Voice message":name}</span>;
  if(item.kind==="image")return <a className="cc-photo" href={item.src} target="_blank" rel="noopener noreferrer" aria-label="Open photo in a new tab">
    <img src={item.src} alt={name} loading="lazy" decoding="async" onError={()=>setFailed(true)}/></a>;
  if(item.kind==="voice")return <audio className="cc-audio" src={item.src} controls preload="none" onError={()=>setFailed(true)}/>;
  if(item.kind==="video")return <video className="cc-video" src={item.src} controls playsInline preload="none" onError={()=>setFailed(true)}/>;
  return <a className="cc-file" href={item.src} download={name}><Icon name="document" size={15}/>{name}</a>;
}

const TICKS={1:"sent",2:"delivered",3:"read",4:"read"};
const TICK_LABEL={sent:"Sent",delivered:"Delivered",read:"Read"};
function Ticks({ack}){
  const status=TICKS[ack];
  if(!status)return null;
  return <span className={"tc-ticks is-"+status} role="img" aria-label={TICK_LABEL[status]} title={TICK_LABEL[status]}>
    <svg viewBox="0 0 18 11" width="17" height="11" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      {status==="sent"?<path d="m4 5.5 3 3 6-6.5"/>:<><path d="m1 5.5 3 3 6-6.5"/><path d="m7.5 8.2.3.3 6-6.5"/></>}
    </svg>
  </span>;
}

function Thread({items,pending,name,older,loadingOlder,onOlder,period}){
  const box=useRef(null);
  const last=(pending.at(-1)||items.at(-1))?.id;
  // The newest message stays in view; reading older ones is not interrupted.
  const pinned=useRef(true);
  useLayoutEffect(()=>{const el=box.current;if(el && pinned.current)el.scrollTop=el.scrollHeight;},[last]);
  const rows=useMemo(()=>[...items,...pending],[items,pending]);
  if(!rows.length)return <div className="tc-thread tc-thread-empty"><Icon name="chat" size={30}/><strong>{name}</strong><span>{period?"No messages with this customer in "+period+".":"No messages with this customer yet."}</span></div>;
  return <div className="tc-thread" ref={box} role="log" aria-live="polite" aria-label={"Conversation with "+name}
    onScroll={e=>{const el=e.currentTarget;pinned.current=el.scrollHeight-el.scrollTop-el.clientHeight<60;}}>
    {older!==null && <button type="button" className="tc-link cc-older" disabled={loadingOlder} onClick={onOlder}>{loadingOlder?"Loading…":"Load older messages"}</button>}
    {rows.map((item,index)=>{
      const mine=!item.sender,before=rows[index-1],next=rows[index+1];
      const newDay=!before || day(before.timestamp)!==day(item.timestamp);
      const tail=!next || !next.sender!==mine || next.timestamp-item.timestamp>120000;
      return <div key={item.id} className="cc-row">
        {newDay && <span className="cc-day">{day(item.timestamp)}</span>}
        <div className={"tc-msg"+(mine?" is-mine":"")+(tail?" is-tail":"")+(item.failed?" is-failed":"")}>
          <div className="tc-bubble" title={clock(item.timestamp)}>{item.kind && <Media item={item}/>}{linkify(item.text)}</div>
          {(tail || item.failed || item.sending) && <span className="tc-meta">{item.failed?item.failed:item.sending?"Sending…":<>{clock(item.timestamp)}{mine && <Ticks ack={item.results?.[0]?.ack}/>}</>}</span>}
        </div>
      </div>;
    })}
  </div>;
}

// files: what waits to be sent ([{file, kind, src}]); onFiles(list of File) adds more.
function Composer({disabled,placeholder,onSend,focus,files,onFiles,onRemove,note}){
  const [text,setText]=useState("");
  const field=useRef(null),picker=useRef(null);
  useEffect(()=>{if(focus)field.current?.focus();},[focus]);
  useLayoutEffect(()=>{
    const el=field.current;if(!el)return;
    el.style.height="auto";el.style.height=Math.min(el.scrollHeight,110)+"px";
    el.style.overflowY=el.scrollHeight>110?"auto":"hidden";
  },[text]);
  const submit=event=>{
    event?.preventDefault();
    const value=text.trim();
    if((!value && !files.length) || disabled)return;
    // Kept in the box when the message could not be started (a file that is too large).
    if(onSend(value)!==false)setText("");
  };
  // A pasted picture is attached; pasted text goes into the box as usual (a copy
  // from Word or Excel carries a picture of the text too, which is not wanted).
  const pasted=event=>{
    if(event.clipboardData?.getData("text/plain"))return;
    const found=transferFiles(event.clipboardData);
    if(!found.length)return;
    event.preventDefault();
    onFiles(found);
  };
  return <form className="tc-composer cc-composer" onSubmit={submit} onPaste={pasted}>
    {files.length>0 && <div className="cc-attachments" role="list" aria-label="Attached files">
      {files.map(item=><span key={item.src} role="listitem" className={"cc-attached is-"+item.kind} title={item.file.name}>
        {item.kind==="image"?<img src={item.src} alt={item.file.name}/>:<><Icon name={item.kind==="video"?"video":"document"} size={16}/><span>{item.file.name}</span></>}
        <button type="button" aria-label={"Remove "+item.file.name} disabled={disabled} onClick={()=>onRemove(item)}><Icon name="close" size={12}/></button>
      </span>)}
    </div>}
    {note && <small className="cc-note" role="alert">{note}</small>}
    <button type="button" className="tc-send cc-clip" disabled={disabled} aria-label="Attach a photo, video or file" title="Attach a photo, video or file. You can also drop or paste one here."
      onClick={()=>picker.current?.click()}><Icon name="clip"/></button>
    <input ref={picker} type="file" multiple hidden aria-label="Choose files to attach" onChange={event=>{const chosen=Array.from(event.target.files);event.target.value="";onFiles(chosen);}}/>
    <textarea ref={field} rows={1} value={text} maxLength={4000} disabled={disabled} placeholder={files.length?"Add a caption…":placeholder} aria-label={files.length?"Caption":placeholder}
      onChange={e=>setText(e.target.value)}
      onKeyDown={e=>{if(e.key==="Enter" && !e.shiftKey && !e.nativeEvent.isComposing)submit(e);}}/>
    <button type="submit" className="tc-send" disabled={disabled || (!text.trim() && !files.length)} aria-label="Send message"><Icon name="send"/></button>
  </form>;
}

function CustomerWindow({item,admin,name,numberLine,onOpenFull}){
  const {key,session,phone,minimized,focus}=item;
  const range=useDateRange();
  const chat=useConversation(session,phone,admin,minimized,range);
  // Sent from here and not yet in the history: shown at once, dropped when the history has them.
  const [pending,setPending]=useState([]);
  const counter=useRef(0);
  const alive=useRef(true);
  useEffect(()=>()=>{alive.current=false;},[]);
  useEffect(()=>{
    setPending(previous=>{
      if(!previous.length)return previous;
      const ids=new Set(chat.items.map(row=>row.id));
      const next=previous.filter(row=>row.failed || row.sending || !(ids.has(row.id) ||
        chat.items.some(other=>!other.sender && other.text===row.text && other.timestamp>=row.timestamp-15000)));
      return next.length===previous.length?previous:next;
    });
  },[chat.items]);
  // Unread: the customer's messages that came while this window was minimized.
  const seenAt=useRef(Date.now());
  useEffect(()=>{if(!minimized)seenAt.current=Date.now();},[minimized,chat.items]);
  useEffect(()=>{if(minimized)seenAt.current=Date.now();},[minimized]);
  const unread=minimized?chat.items.reduce((count,row)=>count+Number(!!row.sender && row.timestamp>seenAt.current),0):0;
  // Files waiting to be sent with the next message, and why one could not be added.
  const [files,setFiles]=useState([]);
  const [note,setNote]=useState("");
  const [dropping,setDropping]=useState(false);
  const depth=useRef(0),urls=useRef(new Set());
  useEffect(()=>()=>{for(const url of urls.current)URL.revokeObjectURL(url);},[]);
  useEffect(()=>{if(!note)return;const timer=setTimeout(()=>setNote(""),7000);return ()=>clearTimeout(timer);},[note]);
  const waiting=useRef(0);
  waiting.current=files.length;
  const addFiles=useCallback(found=>{
    const usable=found.filter(file=>file && file.size>0);
    if(!usable.length)return;
    const room=Math.max(0,ATTACH_MAX-waiting.current);
    setNote(usable.length>room?"Up to "+ATTACH_MAX+" files can go in one message.":"");
    const added=usable.slice(0,room).map(raw=>{
      const file=namedFile(raw),src=URL.createObjectURL(file);
      urls.current.add(src);
      return {file,kind:fileKind(file),src};
    });
    waiting.current+=added.length;
    if(added.length)setFiles(previous=>[...previous,...added]);
  },[]);
  const removeFile=useCallback(item=>{
    setFiles(previous=>previous.filter(other=>other!==item));
    URL.revokeObjectURL(item.src);urls.current.delete(item.src);
  },[]);
  // One message per file, in order; the text is the caption of the first.
  const send=useCallback(text=>{
    const queue=files;
    const tooLarge=queue.map(item=>uploadSizeError(item.kind,phone,item.file,text)).find(Boolean);
    if(tooLarge){setNote("This file is too large to send. Choose a smaller one.");return false;}
    setFiles([]);setNote("");
    const rows=(queue.length?queue:[null]).map((item,index)=>({id:"pending:"+(++counter.current),text:index?"":text,timestamp:Date.now()+index,sending:true,
      ...(item?{kind:item.kind,src:item.src,filename:item.file.name,file:item.file}:{})}));
    setPending(previous=>[...previous,...rows.map(({file,...row})=>row)]);
    (async()=>{
      for(const row of rows){
        if(!alive.current)return;
        try{
          let receipt;
          if(row.file){
            const payload={filename:row.file.name,mimetype:row.file.type||"application/octet-stream",data:await readBase64(row.file)};
            receipt=row.kind==="image"?await sendImage(phone,payload,row.text,session)
              :row.kind==="video"?await sendVideo(phone,payload,row.text,false,session)
              :await sendFile(phone,payload,row.text,session);
          }else receipt=await sendText(phone,row.text,session);
          if(!alive.current)return;
          const sent=typeof receipt?.id==="string"?receipt.id:receipt?.id?._serialized;
          setPending(previous=>previous.map(item=>item.id===row.id?{...item,id:sent?"remote:"+sent:row.id,sending:false,results:[{ack:1}]}:item));
          chat.soon();
        }catch(error){
          if(alive.current)setPending(previous=>previous.map(item=>item.id===row.id?{...item,sending:false,failed:"Not sent. "+String(error.message||"").slice(0,140)}:item));
        }
      }
    })();
  },[files,phone,session,chat.soon]);
  // Files dragged onto the window. Dropped anywhere else in the app they are ignored,
  // never opened by the browser in place of the app.
  useEffect(()=>{
    const guard=event=>{if(carriesFiles(event))event.preventDefault();};
    const ended=()=>{depth.current=0;setDropping(false);};
    window.addEventListener("dragover",guard);window.addEventListener("drop",guard);window.addEventListener("dragend",ended);
    return ()=>{window.removeEventListener("dragover",guard);window.removeEventListener("drop",guard);window.removeEventListener("dragend",ended);};
  },[]);
  const ready=!minimized && !chat.loading && !chat.error;
  const dropTarget={
    onDragEnter:event=>{if(!carriesFiles(event))return;event.preventDefault();event.stopPropagation();depth.current++;if(ready)setDropping(true);},
    onDragOver:event=>{if(!carriesFiles(event))return;event.preventDefault();event.stopPropagation();event.dataTransfer.dropEffect=ready?"copy":"none";},
    onDragLeave:event=>{if(!carriesFiles(event))return;event.stopPropagation();depth.current=Math.max(0,depth.current-1);if(!depth.current)setDropping(false);},
    onDrop:event=>{if(!carriesFiles(event))return;event.preventDefault();event.stopPropagation();depth.current=0;setDropping(false);if(ready)addFiles(transferFiles(event.dataTransfer));}
  };
  const subtitle=chat.loading?"Loading…":numberLine;
  return <section className={"tc-window cc-window"+(minimized?" is-minimized":"")+(unread?" has-unread":"")+(dropping?" is-dropping":"")} aria-label={"Customer chat with "+name} {...dropTarget}>
    {dropping && <div className="cc-drop" aria-hidden="true"><Icon name="image" size={26}/><strong>Drop to attach</strong></div>}
    <header className="tc-head">
      <button type="button" className="tc-head-main" onClick={()=>minimizeCustomerChat(key)} aria-expanded={!minimized} aria-label={(minimized?"Expand ":"Minimize ")+"chat with "+name}>
        <span className="tc-avatar cc-avatar" aria-hidden="true"><Icon name="person" size={17}/></span>
        <span className="tc-head-text"><strong>{name}</strong><small>{subtitle}</small></span>
        {minimized && unread>0 && <span className="tc-badge">{unread>99?"99+":unread}</span>}
      </button>
      {onOpenFull && !minimized && <button type="button" className="tc-icon" onClick={()=>{onOpenFull(session,phone);closeCustomerChat(key);}} aria-label="Open in the Chat tab" title="Open in the Chat tab (voice notes, read receipts)"><Icon name="expand"/></button>}
      <button type="button" className="tc-icon" onClick={()=>minimizeCustomerChat(key)} aria-label={minimized?"Expand":"Minimize"}><span className="tc-minus" aria-hidden="true"/></button>
      <button type="button" className="tc-icon" onClick={()=>closeCustomerChat(key)} aria-label={"Close chat with "+name}><Icon name="close"/></button>
    </header>
    {!minimized && <>
      {chat.error?<div className="tc-thread tc-thread-empty" role="alert"><Icon name="alert" size={28}/><span>{chat.error}</span><button type="button" className="tc-link" onClick={chat.retry}>Try again</button></div>
        :chat.loading?<div className="tc-thread tc-thread-empty" role="status"><span className="admin-spin" aria-hidden="true"/><span>Loading the conversation…</span></div>
        :<Thread items={chat.items} pending={pending} name={name} period={range.from||range.to?rangeLabel(range):''} older={chat.older} loadingOlder={chat.loadingOlder} onOlder={chat.loadOlder}/>}
      <Composer focus={focus} disabled={chat.loading || !!chat.error} placeholder={"Message "+name} onSend={send} files={files} onFiles={addFiles} onRemove={removeFile} note={note}/>
    </>}
  </section>;
}

// admin: Super Admin, Admin, Outsider or Sub-Admin (reads linked-ID chats too).
// onOpenFull(session, phone): open this customer in the Chat tab.
export default function CustomerChats({admin,onOpenFull}){
  const windows=useCustomerChats();
  const open=windows.length>0;
  const numbers=useMyCampaigns(open)?.sessions;
  const aliases=useContactAliases(open);
  return windows.map(item=>{
    const number=numbers?.find(row=>row.name===item.session);
    return <CustomerWindow key={item.key} item={item} admin={admin} onOpenFull={onOpenFull}
      name={aliases?.get(item.phone) || "+"+item.phone}
      numberLine={(aliases?.get(item.phone)?"+"+item.phone+" · ":"")+"on "+(number?.phone?"+"+number.phone:item.session)}/>;
  });
}
