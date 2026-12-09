import {Suspense,lazy,useEffect,useId,useMemo,useRef,useState} from 'react';
import Icon from './Icon.jsx';
import {filesText,matchReplies,quickMediaFile,useQuickReplies} from '../quick-replies.js';
import './quick-replies.css';

// The "/" menu of the chat composer, as in the WhatsApp Business app: typing "/" at
// the start of the message or after a space lists the open number's quick replies,
// narrowed by what follows ("/tha" → /thanks). Up and Down choose, Enter or Tab
// inserts the message in place of "/tha", Esc closes it until the text changes.
// A click inserts too. Admins also get "Manage quick replies" (QuickRepliesDialog).
// A reply with photos or videos also fetches them all (quickMediaFile, through the open
// number's route, at most 3 at a time) and hands them, in order, to attach(files), App.jsx's
// addFiles, so they join the message being written with the text as the first one's caption.
// While they load a small note shows above the composer; if any fails none is added, the note
// says why and the inserted text stays. Files arriving after another chat or number was opened
// are not attached.
const ManageDialog=lazy(()=>import('./QuickRepliesDialog.jsx'));
const TOKEN=/(^|\s)\/([\p{L}\p{N}_-]{0,25})$/u;
export function useQuickReplyMenu({session,admin,message,setMessage,textarea,disabled,chatKey='',attach}){
  const store=useQuickReplies(session);
  const [caret,setCaret]=useState(0);
  const [closedAt,setClosedAt]=useState(null);   // the text when Esc was pressed
  const [active,setActive]=useState(0);
  const [managing,setManaging]=useState(false);
  // The photo or video of a picked reply: {busy, text} while loading, {error, text} on failure.
  const [mediaNote,setMediaNote]=useState(null);
  const attachRef=useRef(attach);attachRef.current=attach;
  const chatRef=useRef(chatKey);chatRef.current=chatKey;
  const fetching=useRef({run:0,controller:null});
  const listId=useId();
  const token=useMemo(()=>{
    const before=message.slice(0,Math.min(caret,message.length)),found=TOKEN.exec(before);
    return found?{start:before.length-found[2].length-1,query:found[2]}:null;
  },[message,caret]);
  const open=!!token && !disabled && closedAt!==message;
  const {load}=store;
  useEffect(()=>{if(open)load();},[open,load]);
  const matches=useMemo(()=>open?matchReplies(store.replies,token.query):[],[open,store.replies,token?.query]);
  useEffect(()=>setActive(0),[token?.query,open]);
  const scroller=useRef(null);
  useEffect(()=>{scroller.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({block:'nearest'});},[active]);
  // Another number (or leaving the chat view): a file still loading is no longer wanted.
  useEffect(()=>{
    const state=fetching.current;
    setMediaNote(null);
    return ()=>{state.run++;state.controller?.abort();};
  },[session]);
  useEffect(()=>{
    if(!mediaNote?.error)return;
    const timer=setTimeout(()=>setMediaNote(null),9000);
    return ()=>clearTimeout(timer);
  },[mediaNote]);
  async function addMedia(reply){
    const state=fetching.current,run=++state.run,chat=chatRef.current;
    state.controller?.abort();
    const controller=state.controller=new AbortController();
    const noun=filesText(reply.files);
    setMediaNote({busy:true,text:'Adding '+noun+' of /'+reply.shortcut+'…'});
    try{
      const files=new Array(reply.files.length);
      let next=0;
      const worker=async()=>{while(next<reply.files.length){const at=next++;files[at]=await quickMediaFile(session,reply.id,reply.files[at],{signal:controller.signal});}};
      await Promise.all(Array.from({length:Math.min(3,reply.files.length)},worker));
      if(run!==state.run)return;
      if(chatRef.current!==chat){setMediaNote({error:true,text:'The '+noun.replace(/^an? /,'')+' of /'+reply.shortcut+(reply.files.length>1?' were':' was')+' not added: another chat is open now.'});return;}
      attachRef.current?.(files);
      setMediaNote(null);
    }catch(err){
      if(run!==state.run || controller.signal.aborted)return;
      controller.abort();   // the others still loading are not wanted either
      setMediaNote({error:true,text:'The '+(reply.files.length>1?'photos and videos':noun.replace(/^an? /,''))+' of /'+reply.shortcut+' could not be added. '+(err.message||'')+' The text was kept.'});
    }
  }
  function insert(reply){
    const end=token.start+1+token.query.length;
    const next=message.slice(0,token.start)+reply.message+message.slice(end),at=token.start+reply.message.length;
    setMessage(next);setCaret(at);
    requestAnimationFrame(()=>{const field=textarea.current;if(field){field.focus();field.setSelectionRange(at,at);}});
    if(reply.files.length && attach)addMedia(reply);
  }
  // Called first by the textarea's onKeyDown: true when the menu used the key.
  function onKeyDown(event){
    if(!open || event.nativeEvent.isComposing)return false;
    if(event.key==='Escape'){event.preventDefault();setClosedAt(message);return true;}
    if(!matches.length)return false;
    if(event.key==='ArrowDown' || event.key==='ArrowUp'){
      event.preventDefault();
      setActive(index=>(index+(event.key==='ArrowDown'?1:-1)+matches.length)%matches.length);
      return true;
    }
    if((event.key==='Enter' && !event.shiftKey) || event.key==='Tab'){event.preventDefault();insert(matches[Math.min(active,matches.length-1)]);return true;}
    return false;
  }
  const track=event=>setCaret(event.currentTarget.selectionStart??0);
  const fieldProps={onSelect:track,onKeyUp:track,onClick:track,
    'aria-autocomplete':'list','aria-expanded':open,'aria-controls':open?listId:undefined,
    'aria-activedescendant':open && matches.length?listId+'-'+Math.min(active,matches.length-1):undefined};
  const menu=<>
    {open && <div className="quick-menu" role="presentation">
      <div className="quick-head"><Icon name="chat" size={14}/><strong>Quick replies</strong><span>{token.query?'/'+token.query:'Type to search'}</span></div>
      {store.replies===null?<p className="quick-empty" role="status">Loading…</p>
      :!matches.length?<p className="quick-empty" role="status">{store.error||(store.replies.length?'No quick reply matches /'+token.query+'.':'This number has no quick replies yet.'+(admin?'':' Ask an admin to add some.'))}</p>
      :<ul id={listId} role="listbox" aria-label="Quick replies" ref={scroller}>
        {matches.map((reply,index)=><li key={reply.id} id={listId+'-'+index} role="option" aria-selected={index===Math.min(active,matches.length-1)}
          onMouseDown={event=>event.preventDefault()} onMouseEnter={()=>setActive(index)} onClick={()=>insert(reply)}>
          <strong>/{reply.shortcut}</strong><span>{reply.files.length>0 && <i className="quick-media-mark" role="img" aria-label={'With '+filesText(reply.files)}
            title={'Adds '+filesText(reply.files)}><Icon name={reply.files.every(file=>file.kind==='video')?'video':'image'} size={13}/>{reply.files.length>1 && <b>{reply.files.length}</b>}</i>}
            {reply.message || <em>{(f=>f.charAt(0).toUpperCase()+f.slice(1))(filesText(reply.files))} only</em>}</span></li>)}
      </ul>}
      <div className="quick-foot"><small><kbd>↑</kbd><kbd>↓</kbd> choose · <kbd>Enter</kbd> insert · <kbd>Esc</kbd> close</small>
        {admin && <button type="button" onMouseDown={event=>event.preventDefault()} onClick={()=>{setClosedAt(message);setManaging(true);}}><Icon name="edit" size={14}/>Manage</button>}</div>
    </div>}
    {!open && mediaNote && <div className={'quick-status'+(mediaNote.error?' error':'')} role={mediaNote.error?'alert':'status'}>
      {mediaNote.busy ? <span className="quick-spinner" aria-hidden="true"/> : <Icon name="alert" size={14}/>}
      <span>{mediaNote.text}</span>
      {mediaNote.error && <button type="button" aria-label="Dismiss" onMouseDown={event=>event.preventDefault()} onClick={()=>setMediaNote(null)}><Icon name="close" size={13}/></button>}
    </div>}
  </>;
  // Rendered by the chat view OUTSIDE the composer's <form>: React passes events up through
  // its own tree (portals included), so a submit inside it would also send the message.
  const dialog=managing?<Suspense fallback={null}><ManageDialog session={session} onClose={()=>{setManaging(false);textarea.current?.focus();}}/></Suspense>:null;
  return {menu,dialog,onKeyDown,fieldProps,setCaret};
}
