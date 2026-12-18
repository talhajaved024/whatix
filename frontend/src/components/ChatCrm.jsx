import {Suspense,useCallback,useEffect,useRef,useState} from 'react';
import ChatLabelPicker from './ChatLabelPicker.jsx';
import Dropdown from './Dropdown.jsx';
import Icon from './Icon.jsx';
import {lazyComponent} from '../lazy.js';
import {onAssignmentsChanged} from '../campaign-directory.js';
import {CLIENTS_CHANGED,LIST_KINDS,STAGES,announceClients,announceReminders,crmApi,crmPath,fromDate,lastAnswer,localDate,pickOptions,stageOf,useCrmLists} from '../crm.js';
// crm.css (the reminder window's look) comes with the reminder window's own code: in the
// main stylesheet it would sit before styles.css and change other dialogs. The row's
// own few styles are in date-range.css.

// The reminder window (the Board's), downloaded only when the bulb is first pressed.
const ReminderDialog=lazyComponent(()=>import('./ReminderDialog.jsx'));

// The open chat's CRM controls, in one compact row of its header, working exactly
// as on the customer's Board card (PATCH /api/crm/clients/:id), so a change here
// shows on the Board and the Dashboard, and one made there shows here:
// - Campaign and Project: the CRM's campaign codes and projects (Add Campaign / Add Project).
// - Stage: New, Interested, Closed or Waste, the Board card's four dots, with the
//   current stage named beside them.
// - The bulb: a reminder for this client (the Board's reminder window), filed under
//   its project and campaign.
// - The client rows come from GET /api/crm/clients?session=&phone=, so the server's
//   rules apply: an admin sees the customer's assignments on this number for the
//   people they may see; a regular user only their own.
// - A customer held by several users is changed for all of them at once (each row is
//   one user's client). When they differ, the picker says "Several" and no stage dot is lit.
// - A customer nobody holds is not a CRM client yet: the controls stay disabled and say why.
// The Board, the Dashboard and this row tell each other at once (CLIENTS_CHANGED).
// - Assigning the customer while their chat is open enables the row at once (18 December
//   2026): it reads again when an assignment is saved in this browser (onAssignmentsChanged)
//   and when `holders` changes (who holds the customer, from the chat list's own data, which
//   also follows an assignment the server made: a manager's first message, the prime manager).
// - Labels: the customer's WhatsApp labels (ChatLabelPicker.jsx), the chat-list row menu's tick list.
//   `labels` comes from App.jsx (null: none). Labels are not CRM rows, so they stay usable when
//   nobody holds the customer; the server decides who may change them.
const KINDS=['campaigns','projects'];
const MIXED='__several';
export default function ChatCrm({session,phone,admin,alias,labels=null,labelsDisabled=false,holders=''}){
  const lists=useCrmLists();
  const path=crmPath('/clients',{session,phone});
  const [rows,setRows]=useState(()=>lastAnswer(path)?.clients??null);
  const [saving,setSaving]=useState('');const[error,setError]=useState('');
  // The reminder window while open, and the reminder just saved (a short toast).
  const [reminder,setReminder]=useState(null);const[saved,setSaved]=useState(null);
  const seq=useRef(0),busy=useRef(0);
  const held=useRef(holders),holdersNow=useRef(holders);
  holdersNow.current=holders;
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
    held.current=holdersNow.current;   // this read is the fresh one for these holders
    load();
    const again=()=>{if(document.visibilityState==='visible')load();};
    const poll=setInterval(again,60000);
    window.addEventListener(CLIENTS_CHANGED,load);
    const stop=onAssignmentsChanged(load);
    document.addEventListener('visibilitychange',again);
    return ()=>{clearInterval(poll);stop();window.removeEventListener(CLIENTS_CHANGED,load);document.removeEventListener('visibilitychange',again);};
  },[path,load]);
  // Who holds the customer changed (assigned, moved or unassigned): the client rows did too.
  useEffect(()=>{if(held.current!==holders){held.current=holders;load();}},[holders,load]);
  useEffect(()=>{if(!error)return;const timer=setTimeout(()=>setError(''),8000);return ()=>clearTimeout(timer);},[error]);
  useEffect(()=>{if(!saved)return;const timer=setTimeout(()=>setSaved(null),5000);return ()=>clearTimeout(timer);},[saved]);
  useEffect(()=>{setReminder(null);setSaved(null);},[phone]);
  // Every row (user) holding this customer gets the change; on failure all go back.
  async function change(what,patch,targets){
    if(!targets.length)return;
    const before=rows;
    setRows(list=>list.map(row=>targets.includes(row)?{...row,...patch}:row));
    setSaving(what);setError('');busy.current++;
    try{
      for(const row of targets)await crmApi('/clients/'+row.id,{method:'PATCH',body:what==='stage'?{stage:patch.stage}:{[Object.keys(patch)[0]]:Object.values(patch)[0]}});
    }catch(err){setRows(before);setError(err.message);}
    finally{busy.current--;setSaving('');announceClients();}
  }
  function file(kind,value){
    if(value===MIXED || !rows?.length)return;
    const {field,clientKey,clientLabel}=LIST_KINDS[kind];
    const itemId=value===''?null:Number(value),label=lists[kind].find(item=>item.id===itemId)?.[field]??null;
    change(kind,{[clientKey]:itemId,[clientLabel]:label},rows.filter(row=>row[clientKey]!==itemId));
  }
  const moveTo=stage=>rows?.length && change('stage',{stage,stageAt:new Date().toISOString()},rows.filter(row=>row.stage!==stage));
  const loaded=Array.isArray(rows),client=loaded && rows.length>0;
  const stages=client?[...new Set(rows.map(row=>row.stage||'new'))]:[];
  const stage=stages.length===1?stages[0]:null;
  // The bulb: a new reminder for this client, under its project and campaign (the first
  // holder's, when several users hold the customer; the window lets an admin choose).
  function remind(){
    const row=rows[0];
    setReminder({phoneNumber:String(phone),clientDetails:'',action:'call',note:'',dueDate:localDate(),dueTime:'',clientId:row.id,ownerId:row.userId,fromBoard:true,
      projectId:row.projectId?String(row.projectId):'',campaignId:row.campaignId?String(row.campaignId):''});
  }
  return <div className="chat-crm" role="group" aria-label="CRM of this customer">
    {KINDS.map(kind=>{
      const k=LIST_KINDS[kind];
      const ids=client?[...new Set(rows.map(row=>row[k.clientKey]??null))]:[null];
      const several=ids.length>1,id=ids[0];
      const current=!several && id?{id,label:rows.find(row=>row[k.clientKey]===id)?.[k.clientLabel]}:null;
      return <Dropdown key={kind} variant="compact" className={'chat-crm-pick '+kind} icon={k.icon} label={k.Noun} menuMinWidth={220}
        value={several?MIXED:id?String(id):''} placeholder={several?'Several '+k.noun+'s':k.none}
        options={pickOptions(kind,lists[kind],current)} disabled={!client || !!saving}
        onChange={value=>file(kind,value)}/>;
    })}
    {labels && <ChatLabelPicker customer={'+'+phone} labels={labels} disabled={labelsDisabled}/>}
    {client && <div className="chat-crm-stage" title={stage?'Stage: '+stageOf(stage).label:'Different stages for different users'}>
      <div className="crm-steps" role="group" aria-label={'Stage of +'+phone}>
        {STAGES.map(s=><button key={s.key} type="button" aria-pressed={stage===s.key} disabled={saving==='stage'} title={stage===s.key?s.label+' (current stage)':'Mark as '+s.label}
          aria-label={(stage===s.key?'Stage: ':'Mark as ')+s.label} style={{'--step':s.color}} onClick={()=>moveTo(s.key)}/>)}
      </div>
      <span className="chat-crm-stage-name" style={{'--step':stage?stageOf(stage).color:'#8aa197'}}>{stage?stageOf(stage).label:'Mixed'}</span>
    </div>}
    {client && <button type="button" className="chat-crm-bulb" title="Set a reminder for this client" aria-label={'Reminder for +'+phone} onClick={remind}>
      <Icon name="bulb" size={16}/></button>}
    {saving && <small className="chat-crm-note" role="status">Saving…</small>}
    {loaded && !client && <small className="chat-crm-note">{admin?'Not in the CRM yet: assign this customer first.':'Not one of your CRM clients.'}</small>}
    {client && admin && rows.length>1 && <small className="chat-crm-note" title={rows.map(row=>row.name||row.username).join(', ')}>{rows.length} users</small>}
    {error && <small className="chat-crm-note error" role="alert">{error}</small>}
    {reminder && <Suspense fallback={null}><ReminderDialog key={reminder.clientId} draft={reminder} clients={rows} aliases={alias?{[String(phone)]:alias}:{}} admin={admin} lists={lists}
      onClose={()=>setReminder(null)} onClientChanged={announceClients}
      onSaved={r=>{setReminder(null);setSaved(r);announceReminders();}}/></Suspense>}
    {saved && <div className="crm-toast" role="status">
      <Icon name="bulb" size={16}/>
      <span>Reminder set for <strong>{fromDate(saved.dueDate).toLocaleDateString([],{weekday:'short',day:'numeric',month:'short'})}{saved.dueTime?' '+saved.dueTime:''}</strong></span>
      <button type="button" className="crm-toast-close" aria-label="Dismiss" onClick={()=>setSaved(null)}><Icon name="close" size={14}/></button>
    </div>}
  </div>;
}
