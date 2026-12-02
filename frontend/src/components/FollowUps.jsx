import {useCallback,useEffect,useRef,useState} from 'react';
import Icon from './Icon.jsx';
import {FOLLOW_UPS,ago,crmApi,followUpLabel} from '../crm.js';

// The follow-ups made with one client (a customer on one of our WhatsApp
// numbers): how many, the trail of them, and a quick way to log the next one.
// Each one is saved the moment it is logged, apart from the reminder around it.
// Everyone who can see the client sees the same count; each person can take
// back only their own entries.
const SHOWN=3,PIPS=12;
const when=iso=>new Date(iso).toLocaleString([],{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
// onChange(count): told only after this person logs or removes one (the parent
// may then reload what shows the count), never on an ordinary load.
// onLogged(note): told what happened in a follow-up just logged (the reminder
// window copies it into the reminder's note). What happened is required.
// Both are read through refs, so a parent passing new functions on every render
// does not make this reload: the list is fetched again only when the client changes.
export default function FollowUps({client,onChange,onLogged}){
  const [data,setData]=useState(null);const[error,setError]=useState('');
  const [adding,setAdding]=useState(false);const[action,setAction]=useState('call');const[note,setNote]=useState('');
  const [saving,setSaving]=useState(false);const[all,setAll]=useState(false);const[bump,setBump]=useState(0);
  const input=useRef(null);
  const changed=useRef(onChange),logged=useRef(onLogged);
  useEffect(()=>{changed.current=onChange;logged.current=onLogged;},[onChange,onLogged]);
  const [missing,setMissing]=useState(false);
  const query='?session='+encodeURIComponent(client.session)+'&phone='+client.phoneNumber;
  useEffect(()=>{
    let live=true;
    setData(null);setError('');setAll(false);
    crmApi('/followups'+query).then(body=>{if(live)setData(body);}).catch(err=>{if(live)setError(err.message);});
    return ()=>{live=false;};
  },[query]);
  const take=useCallback(body=>{setData(body);changed.current?.(body.count);},[]);
  useEffect(()=>{if(adding)input.current?.focus();},[adding]);
  async function log(){
    if(saving)return;
    const info=note.trim();
    if(!info){setMissing(true);input.current?.focus();return;}
    setSaving(true);setError('');
    try{
      take(await crmApi('/followups',{method:'POST',body:{session:client.session,phoneNumber:client.phoneNumber,action,note:info}}));
      setNote('');setAdding(false);setBump(n=>n+1);
      logged.current?.(info);
    }catch(err){setError(err.message);}
    finally{setSaving(false);}
  }
  async function remove(item){
    setError('');
    try{await crmApi('/followups/'+item.id,{method:'DELETE'});}
    catch(err){if(err.status!==404){setError(err.message);return;}}
    try{take(await crmApi('/followups'+query));}catch(err){setError(err.message);}
  }
  const count=data?.count??0,items=data?.followUps??[],last=items[0];
  // Oldest to newest, the most recent ones only.
  const pips=items.slice(0,PIPS).reverse();
  return <section className="crm-fu" aria-label="Follow-ups">
    <div className="crm-fu-head">
      <div key={bump} className={'crm-fu-count'+(bump?' bumped':'')+(count?'':' none')} aria-live="polite">
        <strong>{data?count:'–'}</strong><span>follow-up{count===1?'':'s'}</span></div>
      <div className="crm-fu-summary">
        {!data&&!error?<small>Loading…</small>
        :last?<><small>Last: <b>{followUpLabel(last.action)}</b> · {ago(last.at)}{last.by?' · '+last.by.name:''}</small>
          {pips.length>0&&<span className="crm-fu-pips" aria-hidden="true">{pips.map(item=><i key={item.id} className={item.action}/>)}
            {count>PIPS&&<em>+{count-PIPS}</em>}</span>}</>
        :<small>No follow-ups with this client yet.</small>}
      </div>
      {!adding&&<button type="button" className="crm-fu-add" disabled={!data} onClick={()=>setAdding(true)}><Icon name="plus" size={14}/>Log follow-up</button>}
    </div>
    {adding&&<div className="crm-fu-compose">
      <div className="crm-fu-channels" role="group" aria-label="How you followed up">
        {FOLLOW_UPS.map(item=><button key={item.key} type="button" className={item.key} aria-pressed={action===item.key} onClick={()=>setAction(item.key)}>
          <i aria-hidden="true"/>{item.label}</button>)}
      </div>
      <div className="crm-fu-line">
        <input ref={input} type="text" maxLength={500} value={note} placeholder="What happened? (required)" aria-label="What happened in this follow-up"
          required aria-invalid={missing||undefined} aria-describedby="crm-fu-hint" className={missing?'missing':undefined}
          onChange={e=>{setNote(e.target.value);if(e.target.value.trim())setMissing(false);}} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();log();}if(e.key==='Escape'){e.preventDefault();e.stopPropagation();setAdding(false);}}}/>
        <button type="button" className="crm-fu-save" disabled={saving} onClick={log}>{saving?'Saving…':'Log'}</button>
        <button type="button" className="crm-fu-cancel" disabled={saving} aria-label="Cancel" onClick={()=>{setAdding(false);setMissing(false);}}><Icon name="close" size={14}/></button>
      </div>
      <small id="crm-fu-hint" className={'crm-fu-hint'+(missing?' missing':'')}>{missing?'Write what happened before logging it.':'What you write here also becomes the reminder’s note.'}</small>
    </div>}
    {error&&<p className="crm-fu-error" role="alert">{error}</p>}
    {items.length>0&&<ol className="crm-fu-list">
      {(all?items:items.slice(0,SHOWN)).map((item,i)=><li key={item.id} className={item.action}>
        <span className="crm-fu-dot" aria-hidden="true"/>
        <div><p><b>{followUpLabel(item.action)}</b><span>#{count-i}</span><time dateTime={item.at}>{when(item.at)}</time></p>
          <small>{item.by?item.by.name:'Former user'}{item.note?' — ':''}{item.note&&<q>{item.note}</q>}</small></div>
        {item.mine&&<button type="button" className="crm-fu-remove" title="Remove this follow-up" aria-label={'Remove follow-up #'+(count-i)} onClick={()=>remove(item)}><Icon name="close" size={12}/></button>}
      </li>)}
    </ol>}
    {items.length>SHOWN&&<button type="button" className="crm-fu-more" onClick={()=>setAll(v=>!v)}>{all?'Show fewer':'Show all '+items.length}</button>}
  </section>;
}
