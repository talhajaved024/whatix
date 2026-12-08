import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import Icon from './components/Icon.jsx';
import {authorizedFetch} from './auth.js';
import {announceSubscriptions,endsInWords} from './subscription-alerts.js';
import ReceiptPicker from './receipts/ReceiptPicker.jsx';
import ReceiptViewer from './receipts/ReceiptViewer.jsx';
import {putReceipt,shrinkReceipt} from './receipts/receipt-image.js';
import './campaigns.css';
import './crm.css';
import './subscriptions.css';

// Subscriptions (Super Admin only; server: subscriptions.js). Each Outsider's realm
// runs on a 15-day demo from the day it is registered, then on a monthly
// subscription. Payment is taken outside Whatix: the Super Admin records it here by
// renewing for a number of months. When the period is over nobody of that realm can
// sign in until it is renewed; nothing of theirs is erased.
// - A realm can be tagged "Our own": one we run ourselves under an Outsider account.
//   It is outside the subscription and never ends.
// - The list shows the ones that need attention first (over, then ending soonest).
// - Pressing an Outsider opens their subscription: renew, add demo days, end it now,
//   and the history of every change.
// - People: each realm may have so many people, its owner included (20 unless set
//   otherwise, usually after a payment for extra users). When the owner reaches the
//   limit their request shows here and in the bell, until the limit is changed or the
//   request is dismissed. A realm of our own has no limit.
// - Renewal requests: an owner whose subscription is ending or over asks for a renewal
//   (with an optional message). It shows on the realm's row, in its dialog and in the
//   bell until it is renewed, given demo days, tagged as our own or dismissed.
//   It says what is asked: a paid renewal (possibly with the owner's payment receipt)
//   or more demo days.
// - Payment receipts: renewing files the owner's receipt under the renewal. Recording a
//   renewal or a user-limit payment can carry one (shrunk in the browser, sent after
//   the entry is saved), and any paid history entry can get one attached, replaced or
//   removed later. A receipt's picture is only downloaded when it is opened.
const POLL=60000;
const PAID=['renewed','users_limit'];
const adminReceipt=(id,receiptId)=>'/api/admin/subscriptions/'+id+'/receipts/'+receiptId;
const entryReceipt=(id,eventId)=>'/api/admin/subscriptions/'+id+'/events/'+eventId+'/receipt';
const FILTERS=[['','All'],['demo','Demo'],['active','Active'],['expired','Expired'],['soon','Ending soon'],['requests','Requests'],['own','Our own']];
const MONTHS=[1,3,6,12];
const STATUS={demo:'Demo',active:'Active',expired:'Expired',own:'Our own',none:'Not set'};
const day=iso=>iso?new Date(iso).toLocaleDateString([],{day:'numeric',month:'short',year:'numeric'}):'';
const stamp=iso=>new Date(iso).toLocaleString([],{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'});
const plural=(count,word)=>count+' '+word+(count===1?'':'s');
async function api(path='',body,method=body===undefined?'GET':'POST'){
  let response;
  try{
    response=await authorizedFetch('/api/admin/subscriptions'+path,{method,cache:'no-store',
      ...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  }catch{throw new Error('Could not reach the server. Check your connection and try again.');}
  const data=await response.json().catch(()=>null);
  if(!response.ok)throw Object.assign(new Error(typeof data?.error==='string'?data.error:'Something went wrong (HTTP '+response.status+').'),{status:response.status});
  return data;
}
// What is left, in words.
function remaining(item){
  if(item.status==='own')return 'Our own realm · no subscription, never ends';
  if(item.status==='none')return 'No subscription recorded';
  if(item.status==='expired')return 'Ended '+day(item.endsAt)+' · sign-in is blocked';
  // Within 2 days (due) the hours count: the realm is being told at every sign-in.
  if(item.due)return 'Ends '+endsInWords(item.endsAt)+' · '+stamp(item.endsAt);
  return (item.daysLeft===1?'1 day left':item.daysLeft+' days left')+' · until '+(item.due?stamp(item.endsAt):day(item.endsAt));
}
// due (2 days or less): the realm's people see a notice at sign-in and the bell lists it.
const tone=item=>item.status+(item.due?' due':item.endingSoon?' soon':'');
function Badge({item}){
  return <span className={'sub-badge '+tone(item)}>{STATUS[item.status]}{item.due?' · payment due':item.endingSoon&&' · ending soon'}</span>;
}
function eventText(event){
  if(event.kind==='renewed')return 'Renewed for '+plural(event.months,'month');
  if(event.kind==='demo_started')return 'Demo started ('+plural(event.days,'day')+')';
  if(event.kind==='demo_extended')return 'Demo extended by '+plural(event.days,'day');
  if(event.kind==='own_set')return 'Marked as our own realm';
  if(event.kind==='own_cleared')return 'No longer our own realm'+(event.days?' · new '+event.days+'-day demo':'');
  if(event.kind==='users_limit')return 'User limit set to '+event.users;
  return 'Ended';
}

function SubscriptionDialog({id,demoDays,onClose,onChanged}){
  const dialog=useRef(null);
  const [item,setItem]=useState(null);const[error,setError]=useState('');const[busy,setBusy]=useState(false);
  // Which form is open: 'renew', 'demo', 'end' or 'own' (tag or untag as our own realm).
  const [mode,setMode]=useState('');
  const [months,setMonths]=useState(1);const[days,setDays]=useState(7);const[amount,setAmount]=useState('');const[note,setNote]=useState('');
  const [limit,setLimit]=useState(20);
  // The receipt to file with the payment being recorded; the receipt being looked at
  // ({path, subtitle}); the history entry a chosen picture goes to; one armed for removal.
  const [receipt,setReceipt]=useState(null);const[viewing,setViewing]=useState(null);
  const fileInput=useRef(null);const attachTo=useRef(null);const[removing,setRemoving]=useState(null);
  useEffect(()=>{if(removing===null)return;const timer=setTimeout(()=>setRemoving(null),5000);return ()=>clearTimeout(timer);},[removing]);
  useEffect(()=>{const d=dialog.current;if(d&&!d.open)d.showModal();},[]);
  useEffect(()=>{let live=true;api('/'+id).then(body=>{if(live)setItem(body);}).catch(err=>{if(live)setError(err.message);});return ()=>{live=false;};},[id]);
  const open=next=>{setMode(mode===next?'':next);setError('');setNote('');setAmount('');setReceipt(null);if(next==='users')setLimit(Math.max(item.userLimit,item.usedUsers)+1);};
  // The owner's request ('users-request' or 'renewal-request') answered without a change.
  async function dismissRequest(which='users-request'){
    if(busy)return;
    setBusy(true);setError('');
    try{setItem(await api('/'+id+'/'+which,undefined,'DELETE'));onChanged();}
    catch(err){setError(err.message);}
    finally{setBusy(false);}
  }
  async function submit(event){
    event.preventDefault();
    if(busy)return;
    setBusy(true);setError('');
    try{
      const body=mode==='renew'?{months:Number(months),amount:amount.trim()||undefined,note:note.trim()||undefined}
        :mode==='demo'?{days:Number(days),note:note.trim()||undefined}
        :mode==='users'?{limit:Number(limit),amount:amount.trim()||undefined,note:note.trim()||undefined}:mode==='own'?{own:!item.own,note:note.trim()||undefined}:{note:note.trim()||undefined};
      const saved=await api('/'+id+'/'+mode,body);
      setItem(saved);setMode('');onChanged();
      // The receipt goes under the entry just recorded (the newest of its kind).
      const entry=receipt && (mode==='renew' || mode==='users') && saved.history.find(e=>e.kind===(mode==='renew'?'renewed':'users_limit'));
      if(entry){
        try{setItem(await putReceipt(entryReceipt(id,entry.id),receipt));}
        catch(err){setError('Saved, but the receipt was not filed: '+err.message+' Attach it from the history below.');}
      }
      setReceipt(null);
    }catch(err){setError(err.message);}
    finally{setBusy(false);}
  }
  // A history entry's receipt: attach or replace (a picture chosen now), or remove.
  function chooseFor(eventId){attachTo.current=eventId;fileInput.current?.click();}
  async function attachChosen(event){
    const file=event.target.files?.[0],eventId=attachTo.current;
    event.target.value='';
    if(!file || !eventId || busy)return;
    setBusy(true);setError('');
    try{setItem(await putReceipt(entryReceipt(id,eventId),await shrinkReceipt(file)));}
    catch(err){setError(err.message);}
    finally{setBusy(false);}
  }
  async function removeReceipt(eventId){
    if(removing!==eventId){setRemoving(eventId);return;}
    setRemoving(null);setBusy(true);setError('');
    try{setItem(await api('/'+id+'/events/'+eventId+'/receipt',undefined,'DELETE'));}
    catch(err){setError(err.message);}
    finally{setBusy(false);}
  }
  const paid=item?.plan==='monthly',over=item?.status==='expired'||item?.status==='none';
  return <dialog ref={dialog} className="idle-dialog crm-dialog sub-dialog" aria-labelledby="sub-dialog-title" onCancel={e=>{if(busy)e.preventDefault();}} onClose={onClose}>
    <div className="crm-dialog-head">
      <span className="crm-dialog-icon assign" aria-hidden="true"><Icon name="calendar" size={20}/></span>
      <div><h2 id="sub-dialog-title">{item?item.name||item.username:'Subscription'}</h2>{item&&<p>@{item.username} · {plural(item.usedUsers,'user')} in this realm, owner included</p>}</div>
      <button type="button" className="crm-dialog-close" aria-label="Close" disabled={busy} onClick={()=>dialog.current?.close()}><Icon name="close" size={16}/></button>
    </div>
    {!item?<div className="admin-empty" aria-busy={!error}>{error?<p className="idle-error" role="alert">{error}</p>:<><span className="admin-spin" aria-hidden="true"/>Loading…</>}</div>:<>
      <div className={'sub-now '+tone(item)}>
        <Badge item={item}/><strong>{remaining(item)}</strong>
        {item.banned&&<small>This Outsider is also banned on the Users tab; renewing does not lift a ban.</small>}
        {item.status==='expired'&&!item.banned&&<small>Nobody of this realm can sign in. Renew to give access back; nothing of theirs was erased.</small>}
        {item.due&&<small>Everyone of this realm is shown an “ends soon” notice each time they sign in, until you renew.</small>}
      </div>
      {item.renewalRequest&&<div className="sub-users asked sub-renewal" role="status">
        <Icon name="calendar" size={16}/>
        <span><strong>{item.renewalRequest.kind==='demo'?'The owner asks for more demo days':item.plan==='monthly'?'The owner asks for a renewal':'The owner asks to start a paid subscription'}</strong> · {stamp(item.renewalRequest.at)}{item.renewalRequest.tries>1?' ('+item.renewalRequest.tries+' tries)':''}
          {item.renewalRequest.note&&<q>{item.renewalRequest.note}</q>}
          {item.renewalRequest.receipt&&<button type="button" className="receipt-chip" onClick={()=>setViewing({path:adminReceipt(id,item.renewalRequest.receipt.id),subtitle:'Sent by @'+item.username+' with the renewal request'})}>
            <Icon name="clip" size={12}/>View payment receipt</button>}
          <small>{item.renewalRequest.kind==='demo'?'Adding demo days'+(item.plan==='monthly'?'':' or renewing'):'Renewing'+(item.plan==='monthly'?'':' or adding demo days')} answers it.
            {item.renewalRequest.receipt&&' Renewing files the receipt under the renewal; anything else deletes it.'}</small></span>
        <button type="button" className="sub-act" disabled={busy} onClick={()=>dismissRequest('renewal-request')}>Dismiss</button>
      </div>}
      {!item.own&&item.userLimit!=null&&<div className={'sub-users'+(item.usersRequest?' asked':item.usedUsers>=item.userLimit?' full':'')}>
        <Icon name="users" size={16}/>
        <span><strong>{item.usedUsers} of {item.userLimit} users</strong> in use, owner included.
          {item.usersRequest&&<> The owner asked for more users on {stamp(item.usersRequest.at)}{item.usersRequest.tries>1?' ('+item.usersRequest.tries+' tries)':''}.</>}</span>
        {item.usersRequest&&<button type="button" className="sub-act" disabled={busy} onClick={()=>dismissRequest()}>Dismiss request</button>}
      </div>}
      <div className="sub-actions">
        {item.own?<button type="button" className={'sub-act'+(mode==='own'?' on':'')} aria-expanded={mode==='own'} onClick={()=>open('own')}><Icon name="close" size={15}/>Remove the “Our own” tag</button>:<>
        <button type="button" className={'sub-act primary'+(mode==='renew'?' on':'')} aria-expanded={mode==='renew'} onClick={()=>open('renew')}><Icon name="plus" size={15}/>{paid?'Renew':'Start monthly subscription'}</button>
        {!paid&&<button type="button" className={'sub-act'+(mode==='demo'?' on':'')} aria-expanded={mode==='demo'} onClick={()=>open('demo')}><Icon name="calendar" size={15}/>Add demo days</button>}
        <button type="button" className={'sub-act'+(mode==='users'?' on':'')} aria-expanded={mode==='users'} onClick={()=>open('users')}><Icon name="users" size={15}/>Change user limit</button>
        {!over&&<button type="button" className={'sub-act danger'+(mode==='end'?' on':'')} aria-expanded={mode==='end'} onClick={()=>open('end')}><Icon name="close" size={15}/>End now</button>}
        <button type="button" className={'sub-act'+(mode==='own'?' on':'')} aria-expanded={mode==='own'} onClick={()=>open('own')}><Icon name="check" size={15}/>Mark as our own</button>
        </>}
      </div>
      {mode&&<form className="crm-form sub-form" onSubmit={submit}>
        {mode==='renew'&&<>
          <fieldset className="crm-actions sub-months"><legend>Payment received for</legend>
            {MONTHS.map(count=><label key={count} className={Number(months)===count?'on':undefined}>
              <input type="radio" name="sub-months" value={count} checked={Number(months)===count} onChange={()=>setMonths(count)}/>{plural(count,'month')}</label>)}
          </fieldset>
          <div className="crm-when">
            <label><span>Months</span><input type="number" min={1} max={24} step={1} required value={months} onChange={e=>setMonths(e.target.value)}/></label>
            <label><span>Amount <small>(optional)</small></span><input type="text" maxLength={40} value={amount} placeholder="e.g. 5000 PKR" onChange={e=>setAmount(e.target.value)}/></label>
          </div>
          <p className="sub-hint">{over?'The new period starts today.':'The months are added after the '+day(item.endsAt)+', so no day already given is lost.'}
            {item.renewalRequest?.receipt&&(receipt?' The receipt below replaces the one the owner sent.':' The payment receipt the owner sent is filed with this renewal.')}</p>
          <ReceiptPicker value={receipt} onChange={setReceipt} disabled={busy} label={item.renewalRequest?.receipt?'Use another receipt':'Attach payment receipt'}/>
        </>}
        {mode==='users'&&<>
          <div className="crm-when">
            <label><span>Users allowed <small>(owner included)</small></span><input type="number" min={1} max={10000} step={1} required value={limit} onChange={e=>setLimit(e.target.value)}/></label>
            <label><span>Amount <small>(optional)</small></span><input type="text" maxLength={40} value={amount} placeholder="e.g. 2000 PKR" onChange={e=>setAmount(e.target.value)}/></label>
          </div>
          <p className={'sub-hint'+(Number(limit)<item.usedUsers?' warn':'')}>{Number(limit)<item.usedUsers
            ?'This realm already has '+item.usedUsers+' users. Nobody is removed, but no one new can be added until it has fewer than '+Number(limit)+'.'
            :'In use now: '+item.usedUsers+'. With '+(Number(limit)||0)+' allowed, '+Math.max(0,(Number(limit)||0)-item.usedUsers)+' more can be added.'+(item.usersRequest?' This answers the owner’s request.':'')}</p>
          <ReceiptPicker value={receipt} onChange={setReceipt} disabled={busy}/>
        </>}
        {mode==='demo'&&<label><span>Extra demo days</span><input type="number" min={1} max={90} step={1} required value={days} onChange={e=>setDays(e.target.value)}/></label>}
        {mode==='own'&&<p className="sub-hint">{item.own
          ?'This realm goes back on the subscription it had before. If that period is already over, a new '+demoDays+'-day demo starts now, so nobody is cut off on the spot.'
          :'Use this for a realm you run yourselves. It is taken out of the subscription: it never ends and needs no renewal.'+(over?' Its people can sign in again at once.':'')}</p>}
        {mode==='end'&&<p className="sub-hint warn">Everyone of this realm is signed out now and cannot sign in again until you renew. Their data is kept.</p>}
        <label><span>Note <small>(optional)</small></span><input type="text" maxLength={300} value={note} placeholder={mode==='renew'?'e.g. bank transfer, invoice number':mode==='users'?'e.g. 2 extra users, bank transfer':'Why'} onChange={e=>setNote(e.target.value)}/></label>
        <div className="idle-actions">
          <button type="button" className="idle-leave" disabled={busy} onClick={()=>setMode('')}>Cancel</button>
          <button type="submit" className={'idle-keep'+(mode==='end'?' sub-danger':'')} disabled={busy}>{busy?'Saving…':mode==='users'?'Set limit to '+(Number(limit)||0):mode==='renew'?'Record '+plural(Number(months)||0,'month'):mode==='demo'?'Add '+plural(Number(days)||0,'day'):mode==='own'?(item.own?'Remove the tag':'Mark as our own'):'End subscription now'}</button>
        </div>
      </form>}
      {error&&<p className="idle-error" role="alert">{error}</p>}
      <h3 className="sub-history-title">History</h3>
      <ol className="sub-history">
        {item.history.map(event=><li key={event.id} className={event.kind}>
          <div><strong>{eventText(event)}</strong>{event.amount&&<span className="sub-amount">{event.amount}</span>}</div>
          <small>{stamp(event.createdAt)}{event.actor&&' · by '+event.actor}{!['ended','own_set','users_limit'].includes(event.kind)&&(event.kind!=='own_cleared'||event.days)&&' · runs until '+day(event.endsAt)}</small>
          {event.note&&<p>{event.note}</p>}
          {PAID.includes(event.kind)&&<div className="sub-entry-receipt">
            {event.receiptId&&<button type="button" className="receipt-chip" onClick={()=>setViewing({path:adminReceipt(id,event.receiptId),subtitle:eventText(event)+' · '+stamp(event.createdAt)})}>
              <Icon name="clip" size={12}/>Receipt</button>}
            <button type="button" className="receipt-small" disabled={busy} onClick={()=>chooseFor(event.id)}>{event.receiptId?'Replace':'Attach receipt'}</button>
            {event.receiptId&&<button type="button" className="receipt-small danger" disabled={busy} onClick={()=>removeReceipt(event.id)}>{removing===event.id?'Press again to remove':'Remove'}</button>}
          </div>}
        </li>)}
        {!item.history.length&&<li className="sub-none">Nothing recorded yet.</li>}
      </ol>
      <input ref={fileInput} type="file" accept="image/*" hidden onChange={attachChosen}/>
      {viewing&&<ReceiptViewer path={viewing.path} subtitle={viewing.subtitle} onClose={()=>setViewing(null)}/>}
    </>}
  </dialog>;
}

export default function Subscriptions({id,labelledBy,focus}){
  const [data,setData]=useState(null);const[error,setError]=useState('');
  const [filter,setFilter]=useState('');const[search,setSearch]=useState('');
  const [opened,setOpened]=useState(null);
  // An Outsider chosen in the bell opens at once (a new object each time, so the same one opens again).
  useEffect(()=>{if(focus?.id)setOpened(focus.id);},[focus]);
  const seq=useRef(0);
  const load=useCallback(async()=>{
    const mine=++seq.current;
    try{const body=await api();if(mine===seq.current){setData(body);setError('');}}
    catch(err){if(mine===seq.current)setError(err.message);}
  },[]);
  useEffect(()=>{
    load();
    const poll=setInterval(()=>{if(document.visibilityState==='visible')load();},POLL);
    const shown=()=>{if(document.visibilityState==='visible')load();};
    document.addEventListener('visibilitychange',shown);
    return ()=>{clearInterval(poll);document.removeEventListener('visibilitychange',shown);};
  },[load]);
  const all=data?.subscriptions??[],summary=data?.summary;
  const needle=search.trim().toLowerCase();
  const shown=useMemo(()=>all.filter(item=>{
    if(needle&&![item.name,item.username].some(value=>String(value??'').toLowerCase().includes(needle)))return false;
    return !filter||(filter==='soon'?item.endingSoon:filter==='requests'?!!(item.usersRequest||item.renewalRequest):item.status===filter);
  }),[all,needle,filter]);
  const count=key=>!summary?0:key===''?summary.total:key==='soon'?summary.endingSoon:key==='requests'?all.filter(item=>item.usersRequest||item.renewalRequest).length:summary[key]??0;
  return <section id={id} role="tabpanel" aria-labelledby={labelledBy} className="admin-panel crm-panel sub-panel">
    <header className="admin-head">
      <div><h1>Subscriptions</h1><p>{!data?'Loading…':'Each Outsider starts on a '+data.demoDays+'-day demo, then runs month by month. When the period ends, their whole realm cannot sign in until you renew.'}</p></div>
      <div className="crm-filters">
        <label className="cp-search"><Icon name="search" size={16}/><span className="idle-sr">Search Outsiders</span>
          <input type="search" value={search} placeholder="Search Outsider" onChange={e=>setSearch(e.target.value)}/></label>
      </div>
    </header>
    {error&&<div className="admin-msg error" role="alert">{error}</div>}
    {!data?(!error&&<div className="admin-empty" aria-busy="true"><span className="admin-spin" aria-hidden="true"/>Loading…</div>)
    :!all.length?<div className="admin-empty"><Icon name="calendar" size={40}/><h2>No Outsiders yet</h2>
      <p>Register an Outsider on the Register user tab. Their {data.demoDays}-day demo starts at once and appears here.</p></div>
    :<>
      <div className="crm-tiles sub-tiles">
        <div className="crm-tile total"><span className="crm-tile-label"><Icon name="users" size={15}/>Outsiders</span><strong>{summary.total}</strong><small>{summary.total-summary.own} on a subscription</small></div>
        <div className="crm-tile"><span className="crm-tile-label"><i className="sub-dot demo"/>On demo</span><strong>{summary.demo}</strong><small>{data.demoDays} days from registration</small></div>
        <div className="crm-tile"><span className="crm-tile-label"><i className="sub-dot active"/>Paying</span><strong>{summary.active}</strong><small>monthly subscription running</small></div>
        <div className="crm-tile"><span className="crm-tile-label"><i className="sub-dot soon"/>Ending soon</span><strong>{summary.endingSoon}</strong><small>within {data.warnDays} days</small></div>
        <div className="crm-tile"><span className="crm-tile-label"><i className="sub-dot expired"/>Expired</span><strong>{summary.expired}</strong><small>sign-in blocked</small></div>
        <div className="crm-tile"><span className="crm-tile-label"><i className="sub-dot own"/>Our own</span><strong>{summary.own}</strong><small>outside the subscription</small></div>
      </div>
      <div className="sub-filters" role="group" aria-label="Show">
        {FILTERS.map(([key,label])=><button key={key} type="button" className={filter===key?'on':undefined} aria-pressed={filter===key} onClick={()=>setFilter(key)}>{label}<span>{count(key)}</span></button>)}
      </div>
      {!shown.length?<div className="admin-empty"><h2>Nothing matches</h2><p>Change the search or the filter above.</p></div>
      :<ul className="sub-list">
        {shown.map(item=><li key={item.id}>
          <button type="button" className={'sub-row '+tone(item)} onClick={()=>setOpened(item.id)} aria-label={'Subscription of '+(item.name||item.username)+': '+STATUS[item.status]+', '+remaining(item)}>
            <span className="sub-who"><strong>{item.name||item.username}{item.renewalRequest&&<em className="sub-asks renew">Requests renewal</em>}{item.usersRequest&&<em className="sub-asks">Asks for more users</em>}</strong>
              <small>@{item.username} · {item.own||item.userLimit==null?plural(item.usedUsers,'user'):item.usedUsers+' of '+item.userLimit+' users'}{item.banned&&' · banned'}</small></span>
            <Badge item={item}/>
            <span className="sub-left">{remaining(item)}</span>
            <span className="sub-go">{item.status==='expired'?'Renew':'Manage'}<Icon name="chevron" size={15}/></span>
          </button>
        </li>)}
      </ul>}
    </>}
    {opened&&<SubscriptionDialog key={opened} id={opened} demoDays={data?.demoDays??15} onClose={()=>setOpened(null)} onChanged={()=>{load();announceSubscriptions();}}/>}
  </section>;
}
