import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import Dropdown from './Dropdown.jsx';
import Icon from './Icon.jsx';
import Initials from './Initials.jsx';
import {loadDirectContacts} from '../contacts-directory.js';
import {SESSION} from '../inbox.js';
import {useMyCampaigns} from '../campaign-directory.js';
import './unassigned.css';

// Admins (Super Admin, Admin, Outsider, Sub-Admin), from the chat sidebar: the
// customers of the WhatsApp number open now that no user handles yet, i.e. with
// no customer assignment on this number (the Assign Contacts tab, the assignee
// chip in the chat list). Tick some and give them to a user who holds this
// number, or open one's chat.
// - The contacts are the number's own chat list (contacts-directory.js, the same
//   list as the Assign Contacts popup): notice-only chats and linked IDs with no
//   known phone are left out and counted.
// - Who is assigned, and who can be picked, come from useContactAssignees in
//   App.jsx (`assignees`): the users holding this number. The server limits both
//   to the caller's realm and to numbers they may open, so an Outsider's people
//   only ever see their own number's contacts and users.
// - Assigning goes one customer at a time through the same move as the chip
//   (PUT …/campaign-contacts/reassign; a manager: …/manager). A customer nobody
//   had simply gains a user.
//   A refusal that applies to the whole number (409 re-paired, 422 user lost the
//   number, 503) stops the run; the rest stay ticked to retry.
// Long lists are drawn 200 rows at a time, so slow machines stay smooth.
const PAGE=200;
const label=c=>c.name||'+'+c.phone;

export default function UnassignedContacts({assignees,onOpenChat,onClose}){
  const dialog=useRef(null);
  const [state,setState]=useState({loading:true,error:'',contacts:[],empty:0,unresolved:0});
  const [attempt,setAttempt]=useState(0);
  const [query,setQuery]=useState('');
  const [shown,setShown]=useState(PAGE);
  const [picked,setPicked]=useState(()=>new Set());
  const [target,setTarget]=useState('');
  const [run,setRun]=useState(null);   // {done,total} while assigning
  const [note,setNote]=useState(null); // {kind:'error'|'ok', text}
  const session=SESSION;
  const number=useMyCampaigns(true)?.sessions?.find(row=>row.name===session);
  useLayoutEffect(()=>{const el=dialog.current;el.showModal();return ()=>el.close();},[]);
  useEffect(()=>{
    const controller=new AbortController();
    setState(previous=>({...previous,loading:true,error:''}));
    loadDirectContacts(controller.signal,session)
      .then(({contacts,empty,unresolved})=>setState({loading:false,error:'',contacts,empty,unresolved}))
      .catch(error=>{if(!controller.signal.aborted)setState(previous=>({...previous,loading:false,error:error.message||'The contact list could not be loaded.'}));});
    return ()=>controller.abort();
  },[session,attempt]);

  const ready=assignees.ready && !state.loading;
  // Recomputed whenever an assignment changes (here, on the chip, on another tab).
  const unassigned=useMemo(()=>ready?state.contacts.filter(c=>!assignees.assigneesOf(c.phone).length):[],[ready,state.contacts,assignees]);
  const digits=query.replace(/\D/g,''),needle=query.trim().toLowerCase();
  const filtered=useMemo(()=>!needle?unassigned:unassigned.filter(c=>(digits&&c.phone.includes(digits))||c.name?.toLowerCase().includes(needle)),[unassigned,needle,digits]);
  useEffect(()=>setShown(PAGE),[needle]);
  // A ticked customer someone else assigned meanwhile is no longer listed: drop it.
  useEffect(()=>{
    const open=new Set(unassigned.map(c=>c.phone));
    setPicked(previous=>{const next=new Set([...previous].filter(phone=>open.has(phone)));return next.size===previous.size?previous:next;});
  },[unassigned]);
  const users=assignees.users;
  useEffect(()=>{if(target && !users.some(user=>user.username===target))setTarget('');},[users,target]);
  const allShown=filtered.length>0 && filtered.every(c=>picked.has(c.phone));
  const busy=!!run;
  function toggle(phone){setPicked(previous=>{const next=new Set(previous);if(!next.delete(phone))next.add(phone);return next;});}
  function toggleAll(){
    setPicked(previous=>{
      const next=new Set(previous);
      for(const c of filtered){if(allShown)next.delete(c.phone);else next.add(c.phone);}
      return next;
    });
  }
  async function assign(){
    const phones=unassigned.filter(c=>picked.has(c.phone)).map(c=>c.phone);
    const user=users.find(item=>item.username===target);
    if(!phones.length || !user || busy)return;
    setNote(null);
    let done=0,failed=0,stopped='';
    setRun({done,total:phones.length});
    for(const phone of phones){
      try{
        await assignees.reassign(phone,user.username);
        done++;
        setPicked(previous=>{const next=new Set(previous);next.delete(phone);return next;});
      }catch(error){
        failed++;
        if([409,422,503].includes(error.status)){stopped=error.message;break;}
      }
      setRun({done:done+failed,total:phones.length});
    }
    setRun(null);
    if(stopped)setNote({kind:'error',text:stopped+(done?' '+done+' assigned before it stopped.':'')});
    else if(failed)setNote({kind:'error',text:done+' assigned to '+user.name+', '+failed+' could not be. They are still ticked: try again.'});
    else setNote({kind:'ok',text:done+(done===1?' customer':' customers')+' assigned to '+user.name+'.'});
  }

  const count=picked.size;
  const title=number?.phone?'+'+number.phone:session;
  return <dialog ref={dialog} className="idle-dialog recipient-picker unassigned-dialog" aria-labelledby="unassigned-title"
    onCancel={event=>{event.preventDefault();if(!busy)onClose();}}>
    <h2 id="unassigned-title">Unassigned contacts</h2>
    <div className="recipient-picker-body">
      <p>Customers of <strong>{title}</strong>{number?.phone && <span className="unassigned-session"> · {session}</span>} that no user handles yet.
        Tick some and assign them to a user who holds this number, or open a chat.</p>
      {state.error ? <div className="unassigned-state error" role="alert">{state.error}<button type="button" onClick={()=>setAttempt(n=>n+1)}>Retry</button></div>
      : !ready ? <div className="unassigned-state" role="status"><span className="admin-spin" aria-hidden="true"/>Loading the contact list…</div>
      : <>
        <div className="unassigned-summary" role="status">
          <strong>{unassigned.length}</strong> of {state.contacts.length} contact{state.contacts.length===1?'':'s'} not assigned
          {(state.empty>0 || state.unresolved>0) && <small> · {[state.empty>0 && state.empty+' chat'+(state.empty===1?'':'s')+' with no messages',state.unresolved>0 && state.unresolved+' without a known phone'].filter(Boolean).join(', ')} not listed</small>}
        </div>
        {unassigned.length>0 && <div className="recipient-tools">
          <label className="recipient-search"><Icon name="search" size={16}/><span className="visually-hidden">Search contacts</span>
            <input type="search" placeholder="Search name or number" value={query} onChange={event=>setQuery(event.target.value)}/></label>
          <button type="button" disabled={!filtered.length || busy} onClick={toggleAll}>{allShown?'Clear shown':'Select shown'}</button>
        </div>}
        {unassigned.length>0 ? <ul className="recipient-list unassigned-list">
          {filtered.slice(0,shown).map(c=><li key={c.phone}>
            <label>
              <input type="checkbox" checked={picked.has(c.phone)} disabled={busy} onChange={()=>toggle(c.phone)}/>
              <Initials name={c.name||c.phone} size={30}/>
              <span className="unassigned-who"><strong>{label(c)}</strong>{c.name && <small>+{c.phone}</small>}</span>
            </label>
            <button type="button" className="row-icon" title="Open chat" aria-label={'Open chat with '+label(c)} disabled={busy} onClick={()=>onOpenChat(c.phone)}><Icon name="chat" size={16}/></button>
          </li>)}
          {!filtered.length && <li className="recipient-empty">No unassigned contact matches “{query}”.</li>}
        </ul>
        : <div className="unassigned-state done"><Icon name="check" size={22}/>Every contact of this number is assigned to a user.</div>}
        {filtered.length>shown && <button type="button" className="label-show-all" onClick={()=>setShown(value=>value+PAGE)}>Show more ({filtered.length-shown} not shown)</button>}
      </>}
    </div>
    {ready && !state.error && unassigned.length>0 && <div className="unassigned-assign">
      {users.length ? <>
        <Dropdown label="Assign to" placeholder="Assign to a user…" icon="person" value={target} disabled={busy} onChange={setTarget}
          options={users.map(user=>({value:user.username,label:user.name,description:'@'+user.username+(user.manager?' · Manager':'')}))}/>
        <button type="button" className="unassigned-go" disabled={!count || !target || busy} onClick={assign}>
          {run?'Assigning '+Math.min(run.done+1,run.total)+' of '+run.total+'…':count?'Assign '+count:'Tick contacts'}</button>
      </> : <p className="unassigned-nobody">No user holds this WhatsApp number yet. Assign it to someone on the Assign WA Num tab first.</p>}
    </div>}
    {note && <p className={'unassigned-note '+note.kind} role={note.kind==='error'?'alert':'status'}>{note.text}</p>}
    <div className="idle-actions unassigned-actions">
      <button type="button" className="idle-leave" disabled={busy} onClick={onClose}>Close</button>
    </div>
  </dialog>;
}
