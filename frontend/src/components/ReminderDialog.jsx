import {useEffect,useMemo,useRef,useState} from 'react';
import Dropdown from './Dropdown.jsx';
import FollowUps from './FollowUps.jsx';
import Icon from './Icon.jsx';
import StageSwitch from './StageSwitch.jsx';
import '../crm.css';
import {ACTIONS,actionLabel,announceReminders,clientFor,crmApi,fromDate,pickOptions,stageOf} from '../crm.js';

// The reminder window, shared by the Calendar and the Board. Besides the sticky
// note itself (what to do, which client, details, note, date and time) it holds:
// - the project and campaign the reminder belongs to. An admin chooses them
//   (filled from the client's own when a client is chosen and nothing is chosen
//   yet). A regular user's reminder always has its client's (the server works
//   them out), shown as fixed labels;
// - for a chosen client: its board stage, changed here at once, and its
//   follow-ups, logged here at once;
// - opened from a board card (`draft.fromBoard`): that client is already chosen,
//   and the user's other reminders about it are listed to open and edit instead.
// A reminder can be changed at any time, done or past, by its writer and by the
// head of the realm (`r.editable`, someone else's: `byOwner`). It stays the
// writer's: the window names them, and the caller passes admin=false for a
// regular user's reminder (its project and campaign come from its client).
//
// draft: {id?, phoneNumber, clientId?, ownerId?, clientDetails, action, note,
//   dueDate, dueTime, projectId, campaignId, fromBoard?} (ids as strings, '' for none)
// clients: the clients this person may see (crm /clients); loaded here when not given.
export const blankReminder=(date,extra)=>({phoneNumber:'',clientDetails:'',action:'call',note:'',dueDate:date,dueTime:'',projectId:'',campaignId:'',...extra});
export const reminderDraft=r=>({id:r.id,phoneNumber:r.phoneNumber?String(r.phoneNumber):'',ownerId:r.userId,clientDetails:r.clientDetails,action:r.action,
  note:r.note,dueDate:r.dueDate,dueTime:r.dueTime??'',projectId:r.projectId?String(r.projectId):'',campaignId:r.campaignId?String(r.campaignId):'',
  projectName:r.projectName,campaignCode:r.campaignCode,
  ...(!r.mine&&r.editable?{byOwner:true,ownerName:r.name||r.username||''}:{})});
const shortDate=text=>fromDate(text).toLocaleDateString([],{weekday:'short',day:'numeric',month:'short'});

// The client choices: the numbers assigned to this user (for an admin, the
// clients they can see), each under the user's own name for it when they have
// set one. A number saved earlier that is no longer assigned stays listed.
function clientOptions(clients,aliases,admin,current){
  const seen=new Set(),options=[{value:'',label:'No client',description:'A reminder without a client number'}];
  for(const c of clients){
    const phone=String(c.phoneNumber);
    if(seen.has(phone))continue;
    seen.add(phone);
    const name=aliases[phone];
    options.push({value:phone,label:name||'+'+phone,description:[name?'+'+phone:null,admin?'assigned to '+(c.name||c.username):null].filter(Boolean).join(' · ')||undefined});
  }
  if(current && !seen.has(current))options.push({value:current,label:aliases[current]||'+'+current,description:(aliases[current]?'+'+current+' · ':'')+'not assigned now'});
  return options;
}

export default function ReminderDialog({draft,clients:given,aliases={},admin,lists,onClose,onSaved,onClientChanged}){
  const dialog=useRef(null);
  const [form,setForm]=useState(draft);const[saving,setSaving]=useState(false);const[error,setError]=useState('');
  const [loaded,setLoaded]=useState(null);
  const clients=given??loaded??[];
  useEffect(()=>{const d=dialog.current;if(d&&!d.open)d.showModal();},[]);
  useEffect(()=>{if(!given)crmApi('/clients').then(body=>setLoaded(body.clients)).catch(()=>setLoaded([]));},[given]);
  const edit=(key,value)=>setForm(f=>({...f,[key]:value}));
  const options=useMemo(()=>clientOptions(clients,aliases,admin,draft.phoneNumber),[clients,aliases,admin,draft.phoneNumber]);
  const client=clientFor(clients,form.phoneNumber,{id:form.phoneNumber===draft.phoneNumber?draft.clientId:undefined,userId:draft.ownerId});
  // Choosing a client files the reminder under that client's project and campaign,
  // unless one is already chosen.
  function chooseClient(value){
    const row=clientFor(clients,value,{userId:draft.ownerId});
    setForm(f=>({...f,phoneNumber:value,
      projectId:f.projectId||(row?.projectId?String(row.projectId):''),campaignId:f.campaignId||(row?.campaignId?String(row.campaignId):'')}));
  }
  // The board stage, changed at once (not with Save).
  const [stage,setStage]=useState(null);const[staging,setStaging]=useState(false);const[stageNote,setStageNote]=useState('');
  useEffect(()=>{setStage(client?.stage??null);setStageNote('');},[client?.id,client?.stage]);
  async function moveStage(next){
    if(!client||staging)return;
    const before=stage;
    setStage(next);setStaging(true);setError('');setStageNote('');
    try{await crmApi('/clients/'+client.id,{method:'PATCH',body:{stage:next}});setStageNote('Moved to '+stageOf(next).label+' on the board.');onClientChanged?.();}
    catch(err){setStage(before);setError(err.message);}
    finally{setStaging(false);}
  }
  // A follow-up just logged: what happened becomes the reminder's note, so the
  // bell shows the latest follow-up. A saved reminder gets it at once (its note
  // alone, so the client's users are told); a new one carries it when added.
  // The note can still be edited afterwards; that never changes the follow-up.
  const [noteFromFollowUp,setNoteFromFollowUp]=useState('');
  async function followUpLogged(info){
    setForm(f=>({...f,note:info}));
    if(!form.id){setNoteFromFollowUp('Filled in from the follow-up. It is saved when you add the reminder.');return;}
    setNoteFromFollowUp('Saving the follow-up as the reminder’s note…');
    try{
      await crmApi('/reminders/'+form.id,{method:'PATCH',body:{note:info}});
      setNoteFromFollowUp('Saved from the follow-up. The notification now shows it.');
      announceReminders();
    }catch(err){setNoteFromFollowUp('');setError(err.message);}
  }
  // From a board card: this user's reminders about the client, to open instead of a new one.
  const [others,setOthers]=useState(null);
  useEffect(()=>{
    if(!draft.fromBoard||!draft.phoneNumber)return;
    crmApi('/reminders/client?phone='+draft.phoneNumber).then(body=>setOthers(body.reminders.filter(r=>r.mine||r.editable))).catch(()=>setOthers([]));
  },[draft.fromBoard,draft.phoneNumber]);
  const openOther=r=>{setForm({...reminderDraft(r),fromBoard:true,clientId:draft.clientId});setError('');setNoteFromFollowUp('');};
  const startNew=()=>{setForm({...draft,id:undefined});setError('');setNoteFromFollowUp('');};

  async function save(event){
    event.preventDefault();
    if(saving)return;
    setSaving(true);setError('');
    const id=value=>value?Number(value):null;
    const body={phoneNumber:form.phoneNumber?Number(form.phoneNumber):null,clientDetails:form.clientDetails,action:form.action,note:form.note,
      dueDate:form.dueDate,dueTime:form.dueTime||null,...(admin?{projectId:id(form.projectId),campaignId:id(form.campaignId)}:{})};
    try{onSaved(await crmApi(form.id?'/reminders/'+form.id:'/reminders',{method:form.id?'PATCH':'POST',body}));}
    catch(err){setError(err.message);setSaving(false);}
  }
  const name=form.phoneNumber?aliases[form.phoneNumber]:null;
  return <dialog ref={dialog} className="idle-dialog crm-dialog crm-reminder-dialog" aria-labelledby="crm-reminder-title" onCancel={e=>{if(saving)e.preventDefault();}} onClose={onClose}>
    <form onSubmit={save}>
      <header className="crm-dialog-head">
        <span className="crm-dialog-icon" aria-hidden="true"><Icon name="bulb" size={20}/></span>
        <div><h2 id="crm-reminder-title">{form.id?'Edit reminder':'New reminder'}</h2>
          {draft.fromBoard&&form.phoneNumber&&<p>For {name||'+'+form.phoneNumber}{name?' · +'+form.phoneNumber:''}</p>}
          {form.byOwner&&<p className="crm-dialog-owner"><Icon name="person" size={12}/>By {form.ownerName||'another user'} · it stays theirs</p>}</div>
        <button type="button" className="crm-dialog-close" aria-label="Close" disabled={saving} onClick={()=>dialog.current?.close()}><Icon name="close" size={16}/></button>
      </header>
      {draft.fromBoard&&others?.length>0&&<div className="crm-others" role="group" aria-label="Your reminders for this client">
        <small>Your reminders for this client</small>
        <div>
          <button type="button" className={'crm-other new'+(!form.id?' on':'')} aria-pressed={!form.id} onClick={startNew}><Icon name="plus" size={12}/>New</button>
          {others.map(r=><button key={r.id} type="button" className={'crm-other '+r.action+(form.id===r.id?' on':'')+(r.done?' done':'')} aria-pressed={form.id===r.id} onClick={()=>openOther(r)}
            title={r.note||r.clientDetails||actionLabel(r.action)}><i aria-hidden="true"/>{actionLabel(r.action)} · {shortDate(r.dueDate)}{r.dueTime?' '+r.dueTime:''}</button>)}
        </div>
      </div>}
      <div className="crm-form">
        <fieldset className="crm-actions"><legend>Remind me to</legend>
          {ACTIONS.map(action=><label key={action.key} className={form.action===action.key?'on':undefined}>
            <input type="radio" name="crm-action" value={action.key} checked={form.action===action.key} onChange={()=>edit('action',action.key)}/>{action.label}</label>)}
        </fieldset>
        <div className="crm-field"><span>Client number</span>
          <Dropdown label="Client number" value={form.phoneNumber} options={options} onChange={chooseClient} searchable={options.length>6}
            searchPlaceholder="Search number or name" emptyText="No client matches" placeholder="Choose a client"/>
          {options.length<2&&clients.length===0&&<small>{admin?'No clients are assigned yet.':'No clients are assigned to you yet. You can still write a reminder without a number.'}</small>}</div>
        {client&&<div className="crm-client-card">
          <div className="crm-client-card-row">
            <span className="crm-client-card-label">Board stage{stage==='new'&&<em> · New</em>}</span>
            <StageSwitch stage={stage} busy={staging} onChange={moveStage} label={'Board stage of +'+client.phoneNumber}/>
          </div>
          {stageNote&&<small className="crm-stage-note" role="status"><Icon name="check" size={12}/>{stageNote}</small>}
          <FollowUps client={client} onChange={()=>onClientChanged?.()} onLogged={followUpLogged}/>
        </div>}
        {!admin?<div className="crm-tags-pick fixed" title="Set by an admin on the client">
          {[['Project','folder',client?.projectName,'No project','projects'],['Campaign','tag',client?.campaignCode,'No campaign','campaigns']].map(([label,icon,value,none,kind])=>
            <div key={label} className="crm-field"><span><Icon name={icon} size={13}/>{label}</span>
              <span className={'crm-fixed-tag '+kind+(value?' set':'')}>{value||none}</span></div>)}
          <small>{client?(form.byOwner?'Taken from the client of '+(form.ownerName||'this user')+'.':'Taken from the client. Only an admin can change them.'):'A reminder with a client takes that client’s project and campaign.'}</small>
        </div>
        :<div className="crm-tags-pick">
          <div className="crm-field"><span><Icon name="folder" size={13}/>Project</span>
            <Dropdown label="Project" value={form.projectId} options={pickOptions('projects',lists.projects,{id:Number(form.projectId)||null,label:form.projectName})}
              onChange={value=>edit('projectId',value)} placeholder="No project"/></div>
          <div className="crm-field"><span><Icon name="tag" size={13}/>Campaign</span>
            <Dropdown label="Campaign" value={form.campaignId} options={pickOptions('campaigns',lists.campaigns,{id:Number(form.campaignId)||null,label:form.campaignCode})}
              onChange={value=>edit('campaignId',value)} placeholder="No campaign"/></div>
        </div>}
        <label>Client details<textarea rows={2} maxLength={500} value={form.clientDetails} placeholder="Name, what they want, where things stand" onChange={e=>edit('clientDetails',e.target.value)}/></label>
        <label>Note<textarea rows={3} maxLength={1000} value={form.note} placeholder="What to say or check" className={noteFromFollowUp?'from-follow-up':undefined}
          onChange={e=>{edit('note',e.target.value);setNoteFromFollowUp('');}}/>
          {noteFromFollowUp&&<small className="crm-note-sync" role="status"><Icon name="check" size={12}/>{noteFromFollowUp}</small>}</label>
        <div className="crm-when">
          <label>Date<input type="date" required value={form.dueDate} onChange={e=>edit('dueDate',e.target.value)}/></label>
          <label><span>Time <small>(optional)</small></span><input type="time" value={form.dueTime} onChange={e=>edit('dueTime',e.target.value)}/></label>
        </div>
      </div>
      {error&&<p className="idle-error" role="alert">{error}</p>}
      <div className="idle-actions">
        <button type="button" className="idle-leave" disabled={saving} onClick={()=>dialog.current?.close()}>Cancel</button>
        <button type="submit" className="idle-keep" disabled={saving}>{saving?'Saving…':form.id?'Save changes':'Add reminder'}</button>
      </div>
    </form>
  </dialog>;
}
