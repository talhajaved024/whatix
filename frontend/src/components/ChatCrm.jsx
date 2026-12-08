import {useCallback,useEffect,useRef,useState} from 'react';
import Dropdown from './Dropdown.jsx';
import {CLIENTS_CHANGED,LIST_KINDS,announceClients,crmApi,crmPath,lastAnswer,pickOptions,useCrmLists} from '../crm.js';

// The open chat's Campaign and Project, under the date range in its header.
// They are the CRM's campaign codes and projects (Add Campaign / Add Project), and
// filing here is the same as on a Board card: PATCH /api/crm/clients/:id.
// - The client rows come from GET /api/crm/clients?session=&phone=, so the server's
//   rules apply: an admin sees the customer's assignments on this number for the
//   people they may see; a regular user only their own.
// - A customer held by several users is filed for all of them at once (each row is
//   one user's client). When they differ, the picker says "Several".
// - A customer nobody holds is not a CRM client yet, so there is nothing to file:
//   the pickers stay disabled and say why.
// The Board, the Dashboard and this picker tell each other at once (CLIENTS_CHANGED).
const KINDS=['campaigns','projects'];
const MIXED='__several';
export default function ChatCrm({session,phone,admin}){
  const lists=useCrmLists();
  const path=crmPath('/clients',{session,phone});
  const [rows,setRows]=useState(()=>lastAnswer(path)?.clients??null);
  const [saving,setSaving]=useState('');const[error,setError]=useState('');
  const seq=useRef(0),busy=useRef(0);
  const load=useCallback(async()=>{
    const mine=++seq.current;
    try{
      const body=await crmApi(path);
      // A change still saving would be undone on screen by an older answer.
      if(mine===seq.current && !busy.current)setRows(body.clients);
    }catch{if(mine===seq.current)setRows(previous=>previous??[]);}
  },[path]);
  useEffect(()=>{
    setRows(lastAnswer(path)?.clients??null);setError('');
    load();
    const again=()=>{if(document.visibilityState==='visible')load();};
    const poll=setInterval(again,60000);
    window.addEventListener(CLIENTS_CHANGED,load);
    document.addEventListener('visibilitychange',again);
    return ()=>{clearInterval(poll);window.removeEventListener(CLIENTS_CHANGED,load);document.removeEventListener('visibilitychange',again);};
  },[path,load]);
  useEffect(()=>{if(!error)return;const timer=setTimeout(()=>setError(''),8000);return ()=>clearTimeout(timer);},[error]);
  async function file(kind,value){
    if(value===MIXED || !rows?.length)return;
    const {field,clientKey,clientLabel}=LIST_KINDS[kind];
    const itemId=value===''?null:Number(value),label=lists[kind].find(item=>item.id===itemId)?.[field]??null;
    const before=rows,targets=rows.filter(row=>row[clientKey]!==itemId);
    if(!targets.length)return;
    setRows(list=>list.map(row=>({...row,[clientKey]:itemId,[clientLabel]:label})));
    setSaving(kind);setError('');busy.current++;
    try{
      for(const row of targets)await crmApi('/clients/'+row.id,{method:'PATCH',body:{[clientKey]:itemId}});
    }catch(err){setRows(before);setError(err.message);}
    finally{busy.current--;setSaving('');announceClients();}
  }
  const loaded=Array.isArray(rows),client=loaded && rows.length>0;
  return <div className="chat-crm" role="group" aria-label="CRM filing of this customer">
    {KINDS.map(kind=>{
      const k=LIST_KINDS[kind];
      const ids=client?[...new Set(rows.map(row=>row[k.clientKey]??null))]:[null];
      const several=ids.length>1,id=ids[0];
      const current=!several && id?{id,label:rows.find(row=>row[k.clientKey]===id)?.[k.clientLabel]}:null;
      return <div key={kind} className="chat-crm-field"><span aria-hidden="true">{k.Noun}</span>
        <Dropdown variant="compact" className="chat-crm-pick" icon={k.icon} label={k.Noun} menuMinWidth={220}
          value={several?MIXED:id?String(id):''} placeholder={several?'Several '+k.noun+'s':k.none}
          options={pickOptions(kind,lists[kind],current)} disabled={!client || !!saving}
          onChange={value=>file(kind,value)}/></div>;
    })}
    {saving && <small className="chat-crm-note" role="status">Saving…</small>}
    {loaded && !client && <small className="chat-crm-note">{admin?'Not in the CRM yet: assign this customer to a user (or to yourself) first.':'Not one of your CRM clients.'}</small>}
    {client && admin && rows.length>1 && <small className="chat-crm-note" title={rows.map(row=>row.name||row.username).join(', ')}>For {rows.length} users</small>}
    {error && <small className="chat-crm-note error" role="alert">{error}</small>}
  </div>;
}
