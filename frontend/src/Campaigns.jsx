import {useCallback,useEffect,useRef,useState} from 'react';
import Icon from './components/Icon.jsx';
import {announceClients,announceLists,announceReminders,crmApi} from './crm.js';
import './crm.css';

// Add Campaign and Add Project, sub-tabs of CRM for admins and the Super Admin:
// the campaign codes or projects of this realm. One added here appears in the
// matching picker on every card of the CRM board and in the reminder window,
// and as a filter on the dashboard, board and calendar. Removing one leaves its
// clients and reminders under none. Each is assigned to one or more regular
// users (the Assigned to column): they see it in their filters and can file
// their own clients under it. The pencil renames one or changes its description
// (PATCH): its clients and reminders stay filed under it, as they point at its ID,
// and every open list (board, dashboard, calendar, chat pickers) rereads.
const date=iso=>iso?new Date(iso).toLocaleDateString([],{day:'numeric',month:'short',year:'numeric'}):'—';
// pattern/rule: the server's own check (backend crm.js LISTS), so a bad name is caught before sending.
const KINDS={
  campaigns:{title:'Add Campaign',field:'code',noun:'campaign',Noun:'Campaign',label:'Campaign code',max:40,placeholder:'e.g. EID-2026',
    describe:'What this campaign is',unit:'campaign code',icon:'tag',chip:'crm-code',
    pattern:/^[\p{L}\p{N}][\p{L}\p{N} ._\/#-]*$/u,rule:'Use letters, digits, spaces or . _ - / #, and start with a letter or digit.'},
  projects:{title:'Add Project',field:'name',noun:'project',Noun:'Project',label:'Project name',max:60,placeholder:'e.g. Gaza Water Tanks',
    describe:'What this project is about',unit:'project',icon:'folder',chip:'crm-code project',
    pattern:/^[\p{L}\p{N}][\p{L}\p{N} ._\/#&()+,'-]*$/u,rule:'Use letters, digits, spaces or . _ - / # & ( ) + , \', and start with a letter or digit.'}
};
const tidy=text=>String(text??'').replace(/\s+/g,' ').trim();
const plural=(n,word)=>n+' '+word+(n===1?'':'s');
const initials=name=>String(name||'?').split(/\s+/).filter(Boolean).slice(0,2).map(part=>part[0].toUpperCase()).join('');
// Up to four avatars, then "+N"; the names are in the tooltip.
function Assignees({users}){
  if(!users?.length)return <span className="crm-assignees none">Nobody yet</span>;
  return <span className="crm-assignees" title={users.map(u=>u.name+' (@'+u.username+')').join(', ')}>
    {users.slice(0,4).map((u,i)=><i key={u.id} style={{'--n':i}} aria-hidden="true">{initials(u.name)}</i>)}
    {users.length>4&&<i className="more" aria-hidden="true">+{users.length-4}</i>}
    <span className="crm-assignees-text">{users.length===1?users[0].name:plural(users.length,'user')}</span>
  </span>;
}
// Choose the regular users an item is assigned to: searchable, tick any number, select all shown.
function AssignDialog({item,kind,label,onClose,onSaved}){
  const dialog=useRef(null);
  const [people,setPeople]=useState(null);const[chosen,setChosen]=useState(()=>new Set((item.users??[]).map(u=>u.id)));
  const [search,setSearch]=useState('');const[saving,setSaving]=useState(false);const[error,setError]=useState('');
  useEffect(()=>{const d=dialog.current;if(d&&!d.open)d.showModal();},[]);
  useEffect(()=>{crmApi('/clients').then(body=>setPeople(body.users??[])).catch(err=>setError(err.message));},[]);
  const needle=search.trim().toLowerCase();
  const shown=(people??[]).filter(p=>!needle||[p.name,p.username].some(v=>String(v).toLowerCase().includes(needle)));
  const toggle=id=>setChosen(set=>{const next=new Set(set);if(!next.delete(id))next.add(id);return next;});
  const allShown=shown.length>0&&shown.every(p=>chosen.has(p.id));
  async function save(){
    setSaving(true);setError('');
    try{onSaved(await crmApi('/'+kind+'/'+item.id+'/users',{method:'PUT',body:{userIds:[...chosen]}}));}
    catch(err){setError(err.message);setSaving(false);}
  }
  return <dialog ref={dialog} className="idle-dialog crm-dialog crm-assign-dialog" aria-labelledby="crm-assign-title" onCancel={e=>{if(saving)e.preventDefault();}} onClose={onClose}>
    <header className="crm-dialog-head">
      <span className="crm-dialog-icon assign" aria-hidden="true"><Icon name="userPlus" size={19}/></span>
      <div><h2 id="crm-assign-title">Assign {label}</h2><p>Users see it in their filters and can file their own clients under it.</p></div>
      <button type="button" className="crm-dialog-close" aria-label="Close" disabled={saving} onClick={()=>dialog.current?.close()}><Icon name="close" size={16}/></button>
    </header>
    <div className="crm-assign-tools">
      <label className="cp-search"><Icon name="search" size={16}/><span className="idle-sr">Search users</span>
        <input type="search" value={search} placeholder="Search name or username" onChange={e=>setSearch(e.target.value)}/></label>
      <button type="button" className="crm-assign-all" disabled={!shown.length} onClick={()=>setChosen(set=>{const next=new Set(set);for(const p of shown)allShown?next.delete(p.id):next.add(p.id);return next;})}>
        {allShown?'Clear shown':'Select all shown'}</button>
    </div>
    <ul className="crm-assign-list" aria-busy={people===null}>
      {people===null&&!error&&<li className="crm-assign-empty">Loading users…</li>}
      {people&&!people.length&&<li className="crm-assign-empty">There are no regular users to assign yet.</li>}
      {people&&people.length>0&&!shown.length&&<li className="crm-assign-empty">No user matches.</li>}
      {shown.map(p=><li key={p.id}><label className={chosen.has(p.id)?'on':undefined}>
        <input type="checkbox" checked={chosen.has(p.id)} onChange={()=>toggle(p.id)}/>
        <i className="crm-assign-avatar" aria-hidden="true">{initials(p.name)}</i>
        <span><strong>{p.name}</strong><small>@{p.username}</small></span>
        <span className="crm-assign-tick" aria-hidden="true"><Icon name="check" size={13}/></span></label></li>)}
    </ul>
    {error&&<p className="idle-error" role="alert">{error}</p>}
    <div className="idle-actions">
      <button type="button" className="idle-leave" disabled={saving} onClick={()=>dialog.current?.close()}>Cancel</button>
      <button type="button" className="idle-keep" disabled={saving||people===null} onClick={save}>{saving?'Saving…':chosen.size?'Assign to '+plural(chosen.size,'user'):'Assign to nobody'}</button>
    </div>
  </dialog>;
}
// Rename an item or change its description. Only what changed is sent.
function EditDialog({item,kind,onClose,onSaved}){
  const k=KINDS[kind];
  const dialog=useRef(null);
  const [name,setName]=useState(item[k.field]??'');const[description,setDescription]=useState(item.description??'');
  const [saving,setSaving]=useState(false);const[error,setError]=useState('');
  useEffect(()=>{const d=dialog.current;if(d&&!d.open)d.showModal();},[]);
  const nextName=tidy(name),nextDescription=tidy(description);
  const badName=!nextName?'Enter the '+k.label.toLowerCase()+'.':!k.pattern.test(nextName)?k.rule:'';
  const changed=nextName!==item[k.field] || nextDescription!==(item.description??'');
  async function save(event){
    event.preventDefault();
    if(saving||badName||!changed)return;
    setSaving(true);setError('');
    const body={...(nextName!==item[k.field]?{[k.field]:nextName}:{}),...(nextDescription!==(item.description??'')?{description:nextDescription}:{})};
    try{onSaved(await crmApi('/'+kind+'/'+item.id,{method:'PATCH',body}));}
    catch(err){setError(err.status===404?'This '+k.noun+' no longer exists. It may have been removed.':err.message);setSaving(false);}
  }
  return <dialog ref={dialog} className="idle-dialog crm-dialog crm-edit-dialog" aria-labelledby="crm-edit-title" onCancel={e=>{if(saving)e.preventDefault();}} onClose={onClose}>
    <form onSubmit={save} noValidate>
      <header className="crm-dialog-head">
        <span className={'crm-dialog-icon edit '+kind} aria-hidden="true"><Icon name="edit" size={18}/></span>
        <div><h2 id="crm-edit-title">Edit {k.noun}</h2><p>Its clients and reminders stay filed under it.</p></div>
        <button type="button" className="crm-dialog-close" aria-label="Close" disabled={saving} onClick={()=>dialog.current?.close()}><Icon name="close" size={16}/></button>
      </header>
      <div className="crm-form">
        <label>{k.label}<input value={name} maxLength={k.max} required autoFocus aria-invalid={!!(name&&badName)} aria-describedby={name&&badName?'crm-edit-rule':undefined}
          placeholder={k.placeholder} onChange={e=>setName(e.target.value)}/>
          {name&&badName&&<small id="crm-edit-rule" className="crm-edit-rule">{badName}</small>}</label>
        <label><span>Description <small>(optional)</small></span><input value={description} maxLength={200} placeholder={k.describe} onChange={e=>setDescription(e.target.value)}/></label>
      </div>
      {error&&<p className="idle-error" role="alert">{error}</p>}
      <div className="idle-actions">
        <button type="button" className="idle-leave" disabled={saving} onClick={()=>dialog.current?.close()}>Cancel</button>
        <button type="submit" className="idle-keep" disabled={saving||!!badName||!changed}>{saving?'Saving…':'Save changes'}</button>
      </div>
    </form>
  </dialog>;
}
export default function Campaigns({id,labelledBy,subtabs,onForbidden,kind='campaigns'}){
  const k=KINDS[kind];
  const [items,setItems]=useState(null);const[error,setError]=useState('');const[note,setNote]=useState('');
  const [name,setName]=useState('');const[description,setDescription]=useState('');const[saving,setSaving]=useState(false);
  const [removing,setRemoving]=useState(null);const[deleting,setDeleting]=useState(false);
  const [assigning,setAssigning]=useState(null);const[editing,setEditing]=useState(null);
  const dialog=useRef(null),input=useRef(null);
  const failed=useCallback(err=>{if(err.status===403)onForbidden?.();else setError(err.message);},[onForbidden]);
  const load=useCallback(async()=>{
    try{setItems((await crmApi('/'+kind))[kind]);}
    catch(err){failed(err);}
  },[failed,kind]);
  useEffect(()=>{load();},[load]);
  useEffect(()=>{const d=dialog.current;if(!d)return;if(removing&&!d.open)d.showModal();else if(!removing&&d.open)d.close();},[removing]);
  async function add(event){
    event.preventDefault();
    if(saving||!name.trim())return;
    setSaving(true);setError('');setNote('');
    try{
      const made=await crmApi('/'+kind,{method:'POST',body:{[k.field]:name,description}});
      setName('');setDescription('');setNote(k.Noun+' '+made[k.field]+' added. It can now be chosen on the CRM board and in reminders.');
      announceLists();
      await load();input.current?.focus();
    }catch(err){failed(err);}
    finally{setSaving(false);}
  }
  async function remove(){
    if(!removing||deleting)return;
    const gone=removing;
    setDeleting(true);setError('');
    try{await crmApi('/'+kind+'/'+gone.id,{method:'DELETE'});setNote(k.Noun+' '+gone[k.field]+' removed.');announceLists();}
    catch(err){if(err.status!==404)failed(err);}
    finally{setDeleting(false);setRemoving(null);load();}
  }
  const filed=item=>[item.clients&&plural(item.clients,'client'),item.reminders&&plural(item.reminders,'reminder')].filter(Boolean).join(' and ');
  return <section id={id} role="tabpanel" aria-labelledby={labelledBy} className="admin-panel crm-panel crm-campaigns">
    {subtabs}
    <header className="admin-head">
      <div><h1>{k.title}</h1><p>{items===null?'Loading…':plural(items.length,k.unit)+' · chosen per client on the CRM board, and per reminder'}</p></div>
    </header>
    <form className="crm-campaign-form" onSubmit={add}>
      <label>{k.label}<input ref={input} value={name} maxLength={k.max} required placeholder={k.placeholder} onChange={e=>setName(e.target.value)}/></label>
      <label><span>Description <small>(optional)</small></span><input value={description} maxLength={200} placeholder={k.describe} onChange={e=>setDescription(e.target.value)}/></label>
      <button type="submit" className="crm-add" disabled={saving||!name.trim()}><Icon name="plus" size={16}/>{saving?'Adding…':'Add '+k.noun}</button>
    </form>
    {error&&<div className="admin-msg error" role="alert">{error}</div>}
    {note&&<div className="admin-msg" role="status">{note}</div>}
    {items===null?<div className="admin-empty" aria-busy="true"><span className="admin-spin" aria-hidden="true"/>Loading…</div>
    :!items.length?<div className="admin-empty"><h2>No {k.noun}s yet</h2><p>Add a {k.unit} above. Users can then file each client under it on the CRM board, and tag reminders with it.</p></div>
    :<div className="admin-table-wrap"><table className="admin-table">
      <caption className="idle-sr">{k.Noun}s</caption>
      <thead><tr><th scope="col">{kind==='campaigns'?'Code':'Project'}</th><th scope="col">Description</th><th scope="col">Assigned to</th><th scope="col">Clients</th><th scope="col">Reminders</th><th scope="col">Added</th><th scope="col"><span className="idle-sr">Actions</span></th></tr></thead>
      <tbody>{items.map(item=><tr key={item.id}>
        <th scope="row"><span className={k.chip}><Icon name={k.icon} size={12}/>{item[k.field]}</span></th>
        <td data-label="Description">{item.description||'—'}</td>
        <td data-label="Assigned to"><button type="button" className="crm-assign-cell" title={'Choose who '+item[k.field]+' is assigned to'} onClick={()=>setAssigning(item)}>
          <Assignees users={item.users}/><span className="crm-assign-edit"><Icon name="userPlus" size={14}/>{item.users?.length?'Change':'Assign'}</span></button></td>
        <td data-label="Clients">{item.clients}</td>
        <td data-label="Reminders">{item.reminders??0}</td>
        <td data-label="Added">{date(item.createdAt)}{item.createdBy&&<small className="crm-by"> by @{item.createdBy}</small>}</td>
        <td data-label="Actions"><span className="row-actions"><button type="button" className="row-icon" title={'Edit '+k.noun} aria-label={'Edit '+k.noun+' '+item[k.field]} onClick={()=>setEditing(item)}><Icon name="edit" size={17}/></button>
          <button type="button" className="row-icon danger" title={'Remove '+k.noun} aria-label={'Remove '+k.noun+' '+item[k.field]} onClick={()=>setRemoving(item)}><Icon name="trash" size={17}/></button></span></td>
      </tr>)}</tbody>
    </table></div>}
    {assigning&&<AssignDialog key={assigning.id} item={assigning} kind={kind} label={assigning[k.field]} onClose={()=>setAssigning(null)}
      onSaved={saved=>{setAssigning(null);setItems(list=>list.map(item=>item.id===saved.id?saved:item));announceLists();
        setNote(k.Noun+' '+saved[k.field]+(saved.users.length?' is now assigned to '+saved.users.map(u=>u.name).join(', ')+'.':' is no longer assigned to anyone.'));}}/>}
    {editing&&<EditDialog key={editing.id} item={editing} kind={kind} onClose={()=>setEditing(null)}
      onSaved={saved=>{const before=editing;setEditing(null);
        // Keep the counts the list showed when the answer lacks them, then reread.
        setItems(list=>list?.map(item=>item.id===saved.id?{...item,...saved}:item)??list);
        setNote(before[k.field]!==saved[k.field]?k.Noun+' '+before[k.field]+' is now '+saved[k.field]+'. Its clients and reminders follow it.':k.Noun+' '+saved[k.field]+' updated.');
        announceLists();announceClients();announceReminders();load();}}/>}
    <dialog ref={dialog} className="idle-dialog um-dialog" aria-labelledby="crm-campaign-remove" onCancel={e=>{if(deleting)e.preventDefault();else setRemoving(null);}} onClose={()=>setRemoving(null)}>
      {removing&&<>
        <h2 id="crm-campaign-remove">Remove {removing[k.field]}?</h2>
        <p>{filed(removing)?filed(removing)+' '+(removing.clients+(removing.reminders??0)===1?'is':'are')+' filed under this '+k.noun+'. They stay as they are, with their users and stages, but will be under no '+k.noun+'.':'Nothing is filed under this '+k.noun+'.'}</p>
        <div className="idle-actions">
          <button type="button" className="idle-leave" autoFocus disabled={deleting} onClick={()=>setRemoving(null)}>Cancel</button>
          <button type="button" className="um-danger" disabled={deleting} onClick={remove}>{deleting?'Removing…':'Remove '+k.noun}</button>
        </div>
      </>}
    </dialog>
  </section>;
}
