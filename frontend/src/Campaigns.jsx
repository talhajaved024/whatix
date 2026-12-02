import {useCallback,useEffect,useRef,useState} from 'react';
import Icon from './components/Icon.jsx';
import {announceLists,crmApi} from './crm.js';
import './crm.css';

// Add Campaign and Add Project, sub-tabs of CRM for admins and the Super Admin:
// the campaign codes or projects of this realm. One added here appears in the
// matching picker on every card of the CRM board and in the reminder window,
// and as a filter on the dashboard, board and calendar. Removing one leaves its
// clients and reminders under none.
const date=iso=>iso?new Date(iso).toLocaleDateString([],{day:'numeric',month:'short',year:'numeric'}):'—';
const KINDS={
  campaigns:{title:'Add Campaign',field:'code',noun:'campaign',Noun:'Campaign',label:'Campaign code',max:40,placeholder:'e.g. EID-2026',
    describe:'What this campaign is',unit:'campaign code',icon:'tag',chip:'crm-code'},
  projects:{title:'Add Project',field:'name',noun:'project',Noun:'Project',label:'Project name',max:60,placeholder:'e.g. Gaza Water Tanks',
    describe:'What this project is about',unit:'project',icon:'folder',chip:'crm-code project'}
};
const plural=(n,word)=>n+' '+word+(n===1?'':'s');
export default function Campaigns({id,labelledBy,subtabs,onForbidden,kind='campaigns'}){
  const k=KINDS[kind];
  const [items,setItems]=useState(null);const[error,setError]=useState('');const[note,setNote]=useState('');
  const [name,setName]=useState('');const[description,setDescription]=useState('');const[saving,setSaving]=useState(false);
  const [removing,setRemoving]=useState(null);const[deleting,setDeleting]=useState(false);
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
      <thead><tr><th scope="col">{kind==='campaigns'?'Code':'Project'}</th><th scope="col">Description</th><th scope="col">Clients</th><th scope="col">Reminders</th><th scope="col">Added</th><th scope="col"><span className="idle-sr">Actions</span></th></tr></thead>
      <tbody>{items.map(item=><tr key={item.id}>
        <th scope="row"><span className={k.chip}><Icon name={k.icon} size={12}/>{item[k.field]}</span></th>
        <td data-label="Description">{item.description||'—'}</td>
        <td data-label="Clients">{item.clients}</td>
        <td data-label="Reminders">{item.reminders??0}</td>
        <td data-label="Added">{date(item.createdAt)}{item.createdBy&&<small className="crm-by"> by @{item.createdBy}</small>}</td>
        <td data-label="Actions"><span className="row-actions"><button type="button" className="row-icon danger" title={'Remove '+k.noun} aria-label={'Remove '+k.noun+' '+item[k.field]} onClick={()=>setRemoving(item)}><Icon name="trash" size={17}/></button></span></td>
      </tr>)}</tbody>
    </table></div>}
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
