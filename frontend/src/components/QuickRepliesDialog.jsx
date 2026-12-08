import {useEffect,useRef,useState} from 'react';
import Icon from './Icon.jsx';
import {quickApi,useQuickReplies} from '../quick-replies.js';
import '../campaigns.css';
import '../crm.css';
import './quick-replies.css';

// Admins: the open WhatsApp number's quick replies. Add, change and delete; each
// is a shortcut (typed after "/") and the message it inserts. Loaded on demand.
const SHORTCUT=/^[\p{L}\p{N}_-]{1,25}$/u;
const blank={id:null,shortcut:'',message:''};
export default function QuickRepliesDialog({session,onClose}){
  const dialog=useRef(null),first=useRef(null);
  const {replies,error:loadError,load}=useQuickReplies(session);
  const [form,setForm]=useState(blank);const[busy,setBusy]=useState('');const[error,setError]=useState('');const[search,setSearch]=useState('');
  const [removing,setRemoving]=useState(null);
  useEffect(()=>{const d=dialog.current;if(d && !d.open)d.showModal();load(true);},[load]);
  const shortcut=form.shortcut.trim().replace(/^\//,'');
  const valid=SHORTCUT.test(shortcut) && form.message.trim().length>0 && form.message.length<=2000;
  async function save(event){
    event.preventDefault();event.stopPropagation();   // never the chat's own form
    if(!valid || busy)return;
    setBusy('save');setError('');
    try{
      const body={shortcut,message:form.message};
      if(form.id)await quickApi.update(session,form.id,body);else await quickApi.add(session,body);
      setForm(blank);first.current?.focus();
    }catch(err){setError(err.message);}
    finally{setBusy('');}
  }
  async function remove(reply){
    setBusy(reply.id);setError('');
    try{await quickApi.remove(session,reply.id);if(form.id===reply.id)setForm(blank);setRemoving(null);}
    catch(err){setError(err.message);}
    finally{setBusy('');}
  }
  const needle=search.trim().toLowerCase();
  const shown=(replies??[]).filter(reply=>!needle || reply.shortcut.toLowerCase().includes(needle) || reply.message.toLowerCase().includes(needle));
  return <dialog ref={dialog} className="idle-dialog crm-dialog quick-dialog" aria-labelledby="quick-dialog-title" onCancel={e=>{if(busy)e.preventDefault();}} onClose={onClose}>
    <div className="crm-dialog-head">
      <span className="crm-dialog-icon assign" aria-hidden="true"><Icon name="chat" size={20}/></span>
      <div><h2 id="quick-dialog-title">Quick replies</h2><p>For this WhatsApp number. Type “/” in a chat to use them.</p></div>
      <button type="button" className="crm-dialog-close" aria-label="Close" disabled={!!busy} onClick={()=>dialog.current?.close()}><Icon name="close" size={16}/></button>
    </div>
    <form className="crm-form quick-form" onSubmit={save}>
      <label><span>Shortcut</span><span className="quick-shortcut"><b aria-hidden="true">/</b>
        <input ref={first} type="text" maxLength={26} required value={form.shortcut} placeholder="thanks" autoComplete="off" spellCheck={false}
          onChange={e=>setForm(f=>({...f,shortcut:e.target.value.replace(/\s/g,'')}))}/></span>
        <small className="quick-hint">Letters, digits, _ or -, up to 25, no spaces.</small></label>
      <label><span>Message</span><textarea rows={3} maxLength={2000} required value={form.message} placeholder="Thank you for contacting us! We will get back to you shortly."
        onChange={e=>setForm(f=>({...f,message:e.target.value}))}/><small className="quick-hint">{form.message.length} / 2000</small></label>
      {error && <p className="idle-error" role="alert">{error}</p>}
      <div className="idle-actions">
        <button type="button" className="idle-leave" disabled={!!busy} onClick={()=>{setForm(blank);setError('');}}>{form.id?'Cancel edit':'Clear'}</button>
        <button type="submit" className="idle-keep" disabled={!valid || !!busy}>{busy==='save'?'Saving…':form.id?'Save changes':'Add quick reply'}</button>
      </div>
    </form>
    <div className="quick-list-head"><h3>{replies?replies.length+' quick repl'+(replies.length===1?'y':'ies'):'Loading…'}</h3>
      {(replies?.length??0)>5 && <label className="cp-search"><Icon name="search" size={15}/><span className="idle-sr">Search quick replies</span>
        <input type="search" value={search} placeholder="Search" onChange={e=>setSearch(e.target.value)}/></label>}</div>
    {loadError && <p className="idle-error" role="alert">{loadError}</p>}
    <ul className="quick-list">
      {shown.map(reply=><li key={reply.id} className={form.id===reply.id?'editing':undefined}>
        <div><strong>/{reply.shortcut}</strong><p>{reply.message}</p>{reply.by && <small>by {reply.by}{reply.updatedAt?' · '+new Date(reply.updatedAt).toLocaleDateString([],{day:'numeric',month:'short',year:'numeric'}):''}</small>}</div>
        {removing===reply.id
          ?<span className="quick-confirm"><button type="button" className="danger" disabled={!!busy} onClick={()=>remove(reply)}>{busy===reply.id?'Deleting…':'Delete'}</button><button type="button" disabled={!!busy} onClick={()=>setRemoving(null)}>Keep</button></span>
          :<span className="row-actions">
            <button type="button" className="row-icon" title="Edit" aria-label={'Edit /'+reply.shortcut} disabled={!!busy} onClick={()=>{setForm({id:reply.id,shortcut:reply.shortcut,message:reply.message});setError('');first.current?.focus();}}><Icon name="edit" size={16}/></button>
            <button type="button" className="row-icon danger" title="Delete" aria-label={'Delete /'+reply.shortcut} disabled={!!busy} onClick={()=>setRemoving(reply.id)}><Icon name="trash" size={16}/></button>
          </span>}
      </li>)}
      {replies && !replies.length && <li className="quick-none">No quick replies yet. Add the ones you use in WhatsApp Business above.</li>}
      {replies && replies.length>0 && !shown.length && <li className="quick-none">Nothing matches “{search}”.</li>}
    </ul>
  </dialog>;
}
