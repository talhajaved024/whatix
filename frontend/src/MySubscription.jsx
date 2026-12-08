import {useCallback,useEffect,useState} from 'react';
import Icon from './components/Icon.jsx';
import {authorizedFetch} from './auth.js';
import {MY_RECEIPT,endsInWords,myReceiptPath,requestRenewal} from './subscription-alerts.js';
import ReceiptPicker from './receipts/ReceiptPicker.jsx';
import ReceiptViewer from './receipts/ReceiptViewer.jsx';
import {putReceipt} from './receipts/receipt-image.js';
import './campaigns.css';
import './crm.css';
import './subscriptions.css';

// Subscription (the owner of an Outsider's realm only; server: GET /api/my-subscription).
// Read-only: the realm's plan (demo or monthly), when it started and ends, the days
// left, and the history of renewals and extensions with what was paid. Renewing is
// done by the provider (the Super Admin), so the page says whom to contact.
// Not shown to the realm's Sub-Admins or users, nor for a realm marked as the
// provider's own (it has no subscription): the server sends subscriptionTab for that.
// While the subscription is ending (`renewable`, 5 days) the owner can send the provider
// a renewal request with a short message; it shows here until the provider answers.
// On a demo they choose between a paid subscription and more demo days. A paid renewal
// may carry a picture of the payment receipt (shrunk in the browser first, sent after
// the request). The history is also their payment history: each renewal or user-limit
// payment with its amount and, when there is one, its receipt (opened on request only).
const POLL=5*60000;
const STATUS={demo:'Demo',active:'Active',expired:'Expired'};
const day=iso=>iso?new Date(iso).toLocaleDateString([],{day:'numeric',month:'short',year:'numeric'}):'';
const stamp=iso=>new Date(iso).toLocaleString([],{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'});
const plural=(count,word)=>count+' '+word+(count===1?'':'s');
// Whole calendar days from today to the end day, as the "ends tomorrow" wording counts them.
const calendarDays=iso=>{const end=new Date(iso),now=new Date();
  return Math.max(0,Math.round((new Date(end.getFullYear(),end.getMonth(),end.getDate())-new Date(now.getFullYear(),now.getMonth(),now.getDate()))/86400000));};
function eventText(event){
  if(event.kind==='renewed')return 'Renewed for '+plural(event.months,'month');
  if(event.kind==='demo_started')return 'Demo started ('+plural(event.days,'day')+')';
  if(event.kind==='demo_extended')return 'Demo extended by '+plural(event.days,'day');
  if(event.kind==='users_limit')return 'User limit set to '+event.users;
  return 'Subscription ended';
}
export default function MySubscription({id,labelledBy}){
  const [data,setData]=useState(null);const[error,setError]=useState('');
  const [note,setNote]=useState('');const[asking,setAsking]=useState(false);const[askError,setAskError]=useState('');
  // What is asked ('' = the open request's, or what the plan suggests) and the receipt to send with it.
  const [kind,setKind]=useState('');const[receipt,setReceipt]=useState(null);
  // The receipt being looked at: {path, subtitle}.
  const [viewing,setViewing]=useState(null);
  const sub=data?.subscription;
  const askKind=sub?.plan==='monthly'?'renewal':kind||sub?.renewalRequest?.kind||'demo';
  async function ask(event){
    event.preventDefault();
    if(asking)return;
    setAsking(true);setAskError('');
    try{
      setData(await requestRenewal(note.trim(),askKind));setNote('');
      if(receipt && askKind==='renewal'){
        try{setData(await putReceipt(MY_RECEIPT,receipt));setReceipt(null);}
        catch(err){setAskError('Your request was sent, but not the receipt: '+err.message+' Press “Send again” to retry.');}
      }
    }catch(err){setAskError(err.message);}
    finally{setAsking(false);}
  }
  const load=useCallback(async()=>{
    try{
      const response=await authorizedFetch('/api/my-subscription',{cache:'no-store'});
      const body=await response.json().catch(()=>null);
      if(!response.ok)throw new Error(typeof body?.error==='string'?body.error:'Your subscription could not be loaded (HTTP '+response.status+').');
      setData(body);setError('');
    }catch(err){setError(err.message==='Failed to fetch'?'Could not reach the server. Check your connection and try again.':err.message);}
  },[]);
  useEffect(()=>{
    load();
    const again=()=>{if(document.visibilityState==='visible')load();};
    const poll=setInterval(again,POLL);
    document.addEventListener('visibilitychange',again);
    return ()=>{clearInterval(poll);document.removeEventListener('visibilitychange',again);};
  },[load]);
  const item=data?.subscription;
  const tone=!item?'':item.status+(item.due?' due':item.endingSoon?' soon':'');
  const left=!item?'':item.status==='expired'?'Ended '+day(item.endsAt)
    :item.due?'Ends '+endsInWords(item.endsAt)+' · '+stamp(item.endsAt)
    :plural(calendarDays(item.endsAt),'day')+' left · until '+day(item.endsAt);
  return <section id={id} role="tabpanel" aria-labelledby={labelledBy} className="admin-panel crm-panel sub-panel my-sub">
    <header className="admin-head">
      <div><h1>Subscription</h1><p>Your Whatix account’s plan and payments. Only you, as the account owner, see this page.</p></div>
    </header>
    {error&&<div className="admin-msg error" role="alert">{error}</div>}
    {!data?(!error&&<div className="admin-empty" aria-busy="true"><span className="admin-spin" aria-hidden="true"/>Loading…</div>)
    :!item?<div className="admin-empty"><Icon name="calendar" size={40}/><h2>No subscription</h2><p>Your account is not on a subscription.</p></div>
    :<>
      <div className={'sub-now my-sub-now '+tone}>
        <span className={'sub-badge '+tone}>{STATUS[item.status]??item.status}{item.due?' · payment due':item.endingSoon&&item.status!=='expired'?' · ending soon':''}</span>
        <strong>{item.plan==='monthly'?'Monthly subscription':'Demo'}</strong>
        <small className="my-sub-left">{left}</small>
      </div>
      <div className="crm-tiles my-sub-tiles four">
        <div className="crm-tile"><span className="crm-tile-label"><Icon name="calendar" size={15}/>{item.plan==='monthly'?'Current period since':'Demo started'}</span><strong className="my-sub-date">{day(item.startedAt)}</strong></div>
        <div className="crm-tile"><span className="crm-tile-label"><Icon name="flag" size={15}/>{item.status==='expired'?'Ended':'Ends'}</span><strong className="my-sub-date">{day(item.endsAt)}</strong></div>
        <div className="crm-tile"><span className="crm-tile-label"><i className={'sub-dot '+(item.due||item.endingSoon?'soon':item.status)}/>Days left</span><strong>{item.status==='expired'?0:calendarDays(item.endsAt)}</strong>
          <small>{item.status==='expired'?'renew to continue':calendarDays(item.endsAt)===0?'ends today':calendarDays(item.endsAt)===1?'ends tomorrow':'until the end day'}</small></div>
        {item.users&&<div className={'crm-tile'+(item.users.used>=item.users.limit?' my-sub-full':'')}><span className="crm-tile-label"><Icon name="users" size={15}/>Users</span>
          <strong>{item.users.used} <small className="my-sub-of">of {item.users.limit}</small></strong>
          <small>{item.users.used>=item.users.limit?'limit reached':(item.users.limit-item.users.used)+' more can be added'}</small></div>}
      </div>
      {item.renewable&&<form className="my-sub-renew" onSubmit={ask}>
        <div><strong>{item.renewalRequest?(item.renewalRequest.kind==='demo'?'Demo extension requested':'Renewal requested'):item.status==='expired'?'Ask for a renewal':'Ending soon: ask for a renewal'}</strong>
          <small>{item.renewalRequest?'You asked on '+stamp(item.renewalRequest.at)+'. Your provider has your request'+(item.renewalRequest.note?': “'+item.renewalRequest.note+'”':'')+'.'
            :'Your provider is told at once. They renew or extend it once it is agreed.'}</small>
          {item.renewalRequest?.kind==='renewal'&&<small className="my-sub-receipt">{item.renewalRequest.receipt
            ?<>Payment receipt sent. <button type="button" className="receipt-chip" onClick={()=>setViewing({path:myReceiptPath(item.renewalRequest.receipt.id),subtitle:'Sent with your renewal request'})}><Icon name="clip" size={12}/>View</button></>
            :'No payment receipt attached yet.'}</small>}</div>
        {item.plan!=='monthly'&&<fieldset className="crm-actions my-sub-kind"><legend>You are asking for</legend>
          {[['renewal','A paid subscription'],['demo','More demo days']].map(([key,label])=><label key={key} className={askKind===key?'on':undefined}>
            <input type="radio" name="my-sub-kind" value={key} checked={askKind===key} onChange={()=>setKind(key)}/>{label}</label>)}
        </fieldset>}
        {askKind==='renewal'&&<ReceiptPicker value={receipt} onChange={setReceipt} disabled={asking}
          label={item.renewalRequest?.receipt?'Replace the payment receipt':'Attach payment receipt'}/>}
        <input type="text" maxLength={300} value={note} onChange={e=>setNote(e.target.value)} aria-label="Message for your provider"
          placeholder={item.renewalRequest?'Add a message (optional)':'e.g. please renew for 3 months (optional)'}/>
        <button type="submit" className="sub-act primary" disabled={asking}>{asking?'Sending…':item.renewalRequest?'Send again':'Request renewal'}</button>
        {askError&&<small className="my-sub-renew-error" role="alert">{askError}</small>}
      </form>}
      {item.usersRequest&&<p className="sub-hint my-sub-hint my-sub-asked" role="status">You asked for more users on {stamp(item.usersRequest.at)}. Your provider has your request; they will set your new limit once it is agreed.</p>}
      <p className="sub-hint my-sub-hint">{item.status==='expired'
        ?'Your account’s period is over, so its users cannot sign in. Nothing has been deleted: contact your Whatix provider to renew, and everyone can sign in again with what they had.'
        :'To renew or change your plan, contact your Whatix provider. A renewal is added after the current end date, so no day is lost. '+
          'From '+plural(data.noticeDays??2,'day')+' before the end, everyone in your account is reminded when they sign in.'+
          (item.users?' Your account can have '+item.users.limit+' users, you included; for more, contact your provider.':'')}</p>
      <h3 className="sub-history-title">History and payments</h3>
      <ol className="sub-history">
        {item.history.map(event=><li key={event.id} className={event.kind}>
          <div><strong>{eventText(event)}</strong>{event.amount&&<span className="sub-amount">{event.amount}</span>}
            {event.receiptId&&<button type="button" className="receipt-chip" onClick={()=>setViewing({path:myReceiptPath(event.receiptId),subtitle:eventText(event)+' · '+stamp(event.createdAt)})}>
              <Icon name="clip" size={12}/>Receipt</button>}</div>
          <small>{stamp(event.createdAt)}{!['ended','users_limit'].includes(event.kind)&&' · runs until '+day(event.endsAt)}</small>
        </li>)}
        {!item.history.length&&<li className="sub-none">Nothing recorded yet.</li>}
      </ol>
    </>}
    {viewing&&<ReceiptViewer path={viewing.path} subtitle={viewing.subtitle} onClose={()=>setViewing(null)}/>}
  </section>;
}
