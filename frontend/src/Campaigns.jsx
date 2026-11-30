import {useCallback,useEffect,useRef,useState} from 'react';
import Icon from './components/Icon.jsx';
import {crmApi} from './crm.js';
import './crm.css';

// Add Campaign, a sub-tab of CRM for admins and the Super Admin: the campaign codes of this realm. A code added here
// appears in the campaign list on every card of the CRM board, and as a filter
// on the dashboard. Removing a code leaves its clients under no campaign.
const date=iso=>iso?new Date(iso).toLocaleDateString([],{day:'numeric',month:'short',year:'numeric'}):'—';
export default function Campaigns({id,labelledBy,subtabs,onForbidden}){
  const [campaigns,setCampaigns]=useState(null);const[error,setError]=useState('');const[note,setNote]=useState('');
  const [code,setCode]=useState('');const[description,setDescription]=useState('');const[saving,setSaving]=useState(false);
  const [removing,setRemoving]=useState(null);const[deleting,setDeleting]=useState(false);
  const dialog=useRef(null),input=useRef(null);
  const failed=useCallback(err=>{if(err.status===403)onForbidden?.();else setError(err.message);},[onForbidden]);
  const load=useCallback(async()=>{
    try{setCampaigns((await crmApi('/campaigns')).campaigns);}
    catch(err){failed(err);}
  },[failed]);
  useEffect(()=>{load();},[load]);
  useEffect(()=>{const d=dialog.current;if(!d)return;if(removing&&!d.open)d.showModal();else if(!removing&&d.open)d.close();},[removing]);
  async function add(event){
    event.preventDefault();
    if(saving||!code.trim())return;
    setSaving(true);setError('');setNote('');
    try{
      const made=await crmApi('/campaigns',{method:'POST',body:{code,description}});
      setCode('');setDescription('');setNote('Campaign '+made.code+' added. It can now be chosen on the CRM board.');
      await load();input.current?.focus();
    }catch(err){failed(err);}
    finally{setSaving(false);}
  }
  async function remove(){
    if(!removing||deleting)return;
    const gone=removing;
    setDeleting(true);setError('');
    try{await crmApi('/campaigns/'+gone.id,{method:'DELETE'});setNote('Campaign '+gone.code+' removed.');}
    catch(err){if(err.status!==404)failed(err);}
    finally{setDeleting(false);setRemoving(null);load();}
  }
  return <section id={id} role="tabpanel" aria-labelledby={labelledBy} className="admin-panel crm-panel crm-campaigns">
    {subtabs}
    <header className="admin-head">
      <div><h1>Add Campaign</h1><p>{campaigns===null?'Loading…':campaigns.length+' campaign code'+(campaigns.length===1?'':'s')+' · chosen per client on the CRM board'}</p></div>
    </header>
    <form className="crm-campaign-form" onSubmit={add}>
      <label>Campaign code<input ref={input} value={code} maxLength={40} required placeholder="e.g. EID-2026" onChange={e=>setCode(e.target.value)}/></label>
      <label><span>Description <small>(optional)</small></span><input value={description} maxLength={200} placeholder="What this campaign is" onChange={e=>setDescription(e.target.value)}/></label>
      <button type="submit" className="crm-add" disabled={saving||!code.trim()}><Icon name="plus" size={16}/>{saving?'Adding…':'Add campaign'}</button>
    </form>
    {error&&<div className="admin-msg error" role="alert">{error}</div>}
    {note&&<div className="admin-msg" role="status">{note}</div>}
    {campaigns===null?<div className="admin-empty" aria-busy="true"><span className="admin-spin" aria-hidden="true"/>Loading…</div>
    :!campaigns.length?<div className="admin-empty"><h2>No campaigns yet</h2><p>Add a campaign code above. Users can then file each client under it on the CRM board.</p></div>
    :<div className="admin-table-wrap"><table className="admin-table">
      <caption className="idle-sr">Campaign codes</caption>
      <thead><tr><th scope="col">Code</th><th scope="col">Description</th><th scope="col">Clients</th><th scope="col">Added</th><th scope="col"><span className="idle-sr">Actions</span></th></tr></thead>
      <tbody>{campaigns.map(c=><tr key={c.id}>
        <th scope="row"><span className="crm-code">{c.code}</span></th>
        <td data-label="Description">{c.description||'—'}</td>
        <td data-label="Clients">{c.clients}</td>
        <td data-label="Added">{date(c.createdAt)}{c.createdBy&&<small className="crm-by"> by @{c.createdBy}</small>}</td>
        <td data-label="Actions"><span className="row-actions"><button type="button" className="row-icon danger" title="Remove campaign" aria-label={'Remove campaign '+c.code} onClick={()=>setRemoving(c)}><Icon name="trash" size={17}/></button></span></td>
      </tr>)}</tbody>
    </table></div>}
    <dialog ref={dialog} className="idle-dialog um-dialog" aria-labelledby="crm-campaign-remove" onCancel={e=>{if(deleting)e.preventDefault();else setRemoving(null);}} onClose={()=>setRemoving(null)}>
      {removing&&<>
        <h2 id="crm-campaign-remove">Remove {removing.code}?</h2>
        <p>{removing.clients?removing.clients+' client'+(removing.clients===1?' is':'s are')+' filed under this campaign. They stay with their users and keep their stage, but will be under no campaign.':'No client is filed under this campaign.'}</p>
        <div className="idle-actions">
          <button type="button" className="idle-leave" autoFocus disabled={deleting} onClick={()=>setRemoving(null)}>Cancel</button>
          <button type="button" className="um-danger" disabled={deleting} onClick={remove}>{deleting?'Removing…':'Remove campaign'}</button>
        </div>
      </>}
    </dialog>
  </section>;
}
