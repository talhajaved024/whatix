import {useEffect,useRef,useState} from 'react';
import Icon from './Icon.jsx';
import {endsInWords,requestRenewal} from '../subscription-alerts.js';

// The announcement an Outsider's realm sees when its demo or monthly subscription
// ends within 2 days (server: subscriptionNotice in server.js, NOTICE_DAYS in
// subscriptions.js). Everyone of the realm gets it: the Outsider, their Managers
// (Sub-Admins) and Agents (users). It opens at every sign-in until the end; once
// closed it stays closed for that sign-in, in every tab of this browser. A sign-in
// that starts inside the window, or a refresh that crosses into it, shows it.
// Never shown to the home realm, a realm of our own, or in an impersonation tab
// (the server sends no notice there).
const KEY='whatix-subscription-notice:';
const read=username=>{try{return localStorage.getItem(KEY+username)||'';}catch{return '';}};
const write=(username,value)=>{try{localStorage.setItem(KEY+username,value);}catch{ /* private mode: shown again next time */ }};
export default function SubscriptionNotice({user}){
  const dialog=useRef(null);
  const sub=user.subscription;
  const stamp=sub?String(user.signedInAt??'')+'|'+sub.endsAt:'';
  const [seen,setSeen]=useState(()=>read(user.username));
  // Closed in another tab of this browser: close here too.
  useEffect(()=>{
    const changed=event=>{if(event.key===KEY+user.username)setSeen(event.newValue||'');};
    window.addEventListener('storage',changed);
    return ()=>window.removeEventListener('storage',changed);
  },[user.username]);
  // The owner may ask the provider to renew from here: '', 'sending', 'sent' or {error}.
  const [ask,setAsk]=useState('');
  const ends=sub?Date.parse(sub.endsAt):0;
  const open=!!sub && seen!==stamp && ends>Date.now();
  useEffect(()=>{
    const d=dialog.current;if(!d)return;
    if(open && !d.open)d.showModal();else if(!open && d.open)d.close();
  },[open]);
  if(!open)return null;
  const close=()=>{write(user.username,stamp);setSeen(stamp);};
  const what=sub.plan==='monthly'?'subscription':'demo';
  const when=new Date(ends).toLocaleString([],{weekday:'long',day:'numeric',month:'long',hour:'numeric',minute:'2-digit'});
  const owner=user.realmOwner;
  return <dialog ref={dialog} className="idle-dialog sub-notice" aria-labelledby="sub-notice-title" aria-describedby="sub-notice-desc"
    onCancel={e=>{e.preventDefault();close();}}>
    <span className="sub-notice-icon" aria-hidden="true"><Icon name="calendar" size={30}/></span>
    <h2 id="sub-notice-title">{owner?'Your':'Your organisation’s'} Whatix {what} ends {endsInWords(ends)}</h2>
    <p id="sub-notice-desc">It ends on <strong>{when}</strong>. After that, {owner?'nobody in your organisation (you, your Managers and Agents) can':'you can’t'} sign in until it is renewed. Nothing is deleted.</p>
    <p className="sub-notice-ask" role={owner && ask?'status':undefined}>{!owner?'Please remind your administrator to renew it.'
      :ask==='sent'?'Your renewal request has been sent to your provider.'+(sub.plan==='monthly'?' You can attach your payment receipt on your Subscription page.':''):ask?.error?ask.error:'Contact your provider to renew it, or send them a renewal request now.'}</p>
    <div className="idle-actions sub-notice-actions">
      {owner&&ask!=='sent'&&<button type="button" className="idle-leave" disabled={ask==='sending'} onClick={async()=>{
        setAsk('sending');
        try{await requestRenewal('');setAsk('sent');}catch(err){setAsk({error:err.message});}
      }}>{ask==='sending'?'Sending…':'Request renewal'}</button>}
      <button type="button" className="idle-keep" autoFocus onClick={close}>OK, I understand</button></div>
  </dialog>;
}
