import {Suspense,lazy,useEffect,useId,useMemo,useRef,useState} from 'react';
import Icon from './Icon.jsx';
import {matchReplies,useQuickReplies} from '../quick-replies.js';
import './quick-replies.css';

// The "/" menu of the chat composer, as in the WhatsApp Business app: typing "/" at
// the start of the message or after a space lists the open number's quick replies,
// narrowed by what follows ("/tha" → /thanks). Up and Down choose, Enter or Tab
// inserts the message in place of "/tha", Esc closes it until the text changes.
// A click inserts too. Admins also get "Manage quick replies" (QuickRepliesDialog).
const ManageDialog=lazy(()=>import('./QuickRepliesDialog.jsx'));
const TOKEN=/(^|\s)\/([\p{L}\p{N}_-]{0,25})$/u;
export function useQuickReplyMenu({session,admin,message,setMessage,textarea,disabled}){
  const store=useQuickReplies(session);
  const [caret,setCaret]=useState(0);
  const [closedAt,setClosedAt]=useState(null);   // the text when Esc was pressed
  const [active,setActive]=useState(0);
  const [managing,setManaging]=useState(false);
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
  function insert(reply){
    const end=token.start+1+token.query.length;
    const next=message.slice(0,token.start)+reply.message+message.slice(end),at=token.start+reply.message.length;
    setMessage(next);setCaret(at);
    requestAnimationFrame(()=>{const field=textarea.current;if(field){field.focus();field.setSelectionRange(at,at);}});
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
          <strong>/{reply.shortcut}</strong><span>{reply.message}</span></li>)}
      </ul>}
      <div className="quick-foot"><small><kbd>↑</kbd><kbd>↓</kbd> choose · <kbd>Enter</kbd> insert · <kbd>Esc</kbd> close</small>
        {admin && <button type="button" onMouseDown={event=>event.preventDefault()} onClick={()=>{setClosedAt(message);setManaging(true);}}><Icon name="edit" size={14}/>Manage</button>}</div>
    </div>}
  </>;
  // Rendered by the chat view OUTSIDE the composer's <form>: React passes events up through
  // its own tree (portals included), so a submit inside it would also send the message.
  const dialog=managing?<Suspense fallback={null}><ManageDialog session={session} onClose={()=>{setManaging(false);textarea.current?.focus();}}/></Suspense>:null;
  return {menu,dialog,onKeyDown,fieldProps,setCaret};
}
