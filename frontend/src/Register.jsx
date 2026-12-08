import {useCallback,useEffect,useRef,useState} from 'react';
import Icon from './components/Icon.jsx';
import {authorizedFetch,checkSession} from './auth.js';
import {usernameProblem} from './usernames.js';
import Dropdown from './components/Dropdown.jsx';
import NumberChecks,{loadOwnNumbers,outsiderChoices} from './components/NumberChecks.jsx';
// sessions: the numbers ticked for an admin; realmSessions: those ticked for an Outsider.
const EMPTY={name:'',username:'',password:'',phone:'',category:'user',sessions:[],realmSessions:[],banLogin:false};
// The account types the Super Admin chooses from, and those an Outsider chooses from.
// Inside an Outsider's realm the UI names its admins "Manager" and its regular users "Agent";
// the values sent to the server stay `admin` and `user`. Other admins register regular users only.
const USER_TYPE={value:'user',label:'Regular user',icon:'chat',description:'Chats with the customers assigned to them'};
const AGENT_TYPE={value:'user',label:'Agent',icon:'chat',description:'Chats with the customers assigned to them'};
const CATEGORIES=[
 {value:'outsider',label:'Outsider',icon:'campaign',description:'Own WhatsApp number and own users, separate from yours'},
 {value:'admin',label:'Admin',icon:'users',description:'Manages your users and contacts in the numbers you allot'},
 USER_TYPE];
const REALM_CATEGORIES=[
 {value:'admin',label:'Manager',icon:'users',description:'Works under you: manages your agents in the numbers you allot'},
 AGENT_TYPE];
// An Outsider's realm is full (server: subscriptions.js usersCheckIn). The owner is told
// to contact the provider (their request has reached the Super Admin); a Manager to
// contact their admin.
function UserLimitDialog({limit,onClose}){
 const dialog=useRef(null);
 useEffect(()=>{const d=dialog.current;if(d && !d.open)d.showModal();},[]);
 return <dialog ref={dialog} className="idle-dialog sub-notice user-limit" aria-labelledby="user-limit-title" aria-describedby="user-limit-desc" onClose={onClose}>
  <span className="sub-notice-icon" aria-hidden="true"><Icon name="users" size={30}/></span>
  <h2 id="user-limit-title">User limit reached</h2>
  {limit.impersonating
   ?<><p id="user-limit-desc">This realm can have <strong>{limit.limit} users</strong>, and all of them are in use.</p>
    <p className="sub-notice-ask">Raise its limit on your Subscriptions tab.</p></>
   :<><p id="user-limit-desc">Your account can have <strong>{limit.limit} users</strong>{limit.owner?', you included':''}, and all of them are in use. {limit.owner
    ?'To add more users, contact your Whatix provider.':'To add more users, contact your admin.'}</p>
    <p className="sub-notice-ask">{limit.owner?(limit.requested?'Your request for more users has been sent to your provider.':'Contact your provider to add more users.')
     :'Ask your admin to get more users added to your account.'}</p></>}
  <div className="idle-actions sub-notice-actions"><button type="button" className="idle-keep" autoFocus onClick={()=>dialog.current?.close()}>OK</button></div>
 </dialog>;
}
const offline=err=>err instanceof TypeError?'Could not reach the server. Check your connection and try again.':err.message;
function validate(f){
 const e={},digits=f.phone.replace(/[\s()-]/g,'').replace(/^\+/,'');
 if(!f.name.trim())e.name='Enter a name.';else if(f.name.length>128)e.name='Use 128 characters or fewer.';
 const username=usernameProblem(f.username);if(username)e.username=username;
 if(!f.password)e.password='Enter a password.';else if(f.password.length<8)e.password='Use at least 8 characters.';else if(f.password.length>256)e.password='Use 256 characters or fewer.';
 // Required. Stored as a number, so a leading 0 would be silently dropped: require the country code.
 if(!digits)e.phone='Enter the phone number with country code.';
 else if(!/^\d+$/.test(digits))e.phone='Use digits only.';else if(digits.length>15)e.phone='Use at most 15 digits.';
 else if(/^0/.test(digits))e.phone='Include the country code, without a leading 0.';
 else if(digits.length<7)e.phone='Enter the full number with country code (at least 7 digits).';
 return {errors:e,phoneNumber:digits?Number(digits):null};
}
export default function Register({id,labelledBy,onForbidden,onRegistered,superUser,realmOwner,outsiderRealm}){
 // The owner of a realm (the Super Admin, an Outsider) chooses the account type.
 // A Manager (an Outsider's Sub-Admin) registers Agents only and sees that as a fixed type.
 const owner=superUser||realmOwner,categories=superUser?CATEGORIES:REALM_CATEGORIES;
 const manager=outsiderRealm&&!owner;
 const adminWord=superUser?'admin':'Manager';
 const [form,setForm]=useState(EMPTY);const[errors,setErrors]=useState({});const[busy,setBusy]=useState(false);const[peek,setPeek]=useState(false);
 const [note,setNote]=useState('');const[error,setError]=useState('');
 // An Outsider's realm: how many people it has and may have ({limit:null}: no limit). Read again after each registration.
 const [usage,setUsage]=useState(null);const[limitHit,setLimitHit]=useState(null);
 const readUsage=useCallback(async()=>{
  if(!outsiderRealm)return;
  try{const r=await authorizedFetch('/api/admin/user-limit',{cache:'no-store'});if(r.ok)setUsage(await r.json());}catch{ /* the server still checks */ }
 },[outsiderRealm]);
 useEffect(()=>{readUsage();},[readUsage]);
 const username=form.username;
 const [lookup,setLookup]=useState(null);
 const problem=username?usernameProblem(username):'';
 const validUsername=!!username && !problem;
 const availability=!validUsername?'':lookup?.username===username?lookup.status:'checking';
 const hints={checking:'Checking username...',available:'Username is available.',taken:'That username is already taken. Choose another.',unknown:'Availability check unavailable. Registering will check again.'};
 useEffect(()=>{
  if(!validUsername)return;
  const controller=new AbortController();
  const timer=setTimeout(async()=>{
   try{
    const response=await authorizedFetch('/api/admin/username-availability?'+new URLSearchParams({username}),{signal:controller.signal,cache:'no-store'});
    if(!response.ok)throw new Error('Lookup failed');
    const {available}=await response.json();
    if(!controller.signal.aborted)setLookup({username,status:available?'available':'taken'});
   }catch{if(!controller.signal.aborted)setLookup({username,status:'unknown'});}
  },300);
  return ()=>{clearTimeout(timer);controller.abort();};
 },[username,validUsername]);
 const setField=(k,v)=>{if(k==='username')setLookup(null);setForm(f=>({...f,[k]:v}));setErrors(e=>e[k]?{...e,[k]:''}:e);setNote('');};
 // An Outsider is registered together with the WhatsApp number allotted to them.
 const outsider=superUser&&form.category==='outsider';
 const [numbers,setNumbers]=useState(null);const[numbersError,setNumbersError]=useState('');const[numbersAttempt,setNumbersAttempt]=useState(0);
 useEffect(()=>{
  if(!outsider)return;
  const controller=new AbortController();
  setNumbersError('');
  (async()=>{
   try{
    const response=await authorizedFetch('/api/admin/outsider-numbers',{signal:controller.signal,cache:'no-store'});
    if(!response.ok)throw new Error('failed');
    const body=await response.json();
    if(controller.signal.aborted)return;
    const list=Array.isArray(body?.numbers)?body.numbers:[];
    setNumbers(list);
    // A number allotted meanwhile is no longer a choice.
    setForm(f=>({...f,realmSessions:f.realmSessions.filter(name=>list.some(n=>n.name===name&&!n.outsider&&!n.main))}));
   }catch{if(!controller.signal.aborted){setNumbers([]);setNumbersError('The WhatsApp numbers could not be loaded.');}}
  })();
  return ()=>controller.abort();
 },[outsider,numbersAttempt]);
 // Numbers that cannot be chosen stay in the list, each with the reason.
 const numberOptions=outsiderChoices(numbers);
 const freeNumbers=numberOptions.filter(o=>!o.disabled).length;
 const otherNumbers=(numbers??[]).filter(n=>!n.main).length,mainNumber=(numbers??[]).find(n=>n.main);
 const mainLabel=mainNumber?(mainNumber.phone?'+'+mainNumber.phone:mainNumber.name):'the main number';
 // An admin (or Sub-Admin) opens only the numbers allotted to them, here or later in their profile.
 const adminType=owner&&form.category==='admin';
 const [ownNumbers,setOwnNumbers]=useState(null);const[ownError,setOwnError]=useState('');
 useEffect(()=>{
  if(!adminType)return;
  const controller=new AbortController();
  setOwnError('');
  loadOwnNumbers(authorizedFetch,controller.signal).then(list=>{
   if(controller.signal.aborted)return;
   setOwnNumbers(list);setForm(f=>({...f,sessions:f.sessions.filter(name=>list.some(n=>n.name===name))}));
  },()=>{if(!controller.signal.aborted){setOwnNumbers([]);setOwnError('The WhatsApp numbers could not be loaded.');}});
  return ()=>controller.abort();
 },[adminType]);
 async function submit(e){
  e.preventDefault();if(busy||availability==='taken'||availability==='checking')return;
  const {errors:found,phoneNumber}=validate(form);
  if(outsider&&!form.realmSessions.length)found.session='Tick at least one WhatsApp number for this Outsider.';
  setErrors(found);
  const first=Object.keys(found).find(k=>found[k]);if(first){document.getElementById('reg-'+first)?.focus();return;}
  setBusy(true);setNote('');setError('');
  try{
   const response=await authorizedFetch('/api/admin/users',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({name:form.name.trim(),username:form.username,password:form.password,phoneNumber,banLogin:form.banLogin,
     category:owner?form.category:'user',...(outsider?{sessions:form.realmSessions}:{}),...(adminType?{sessions:form.sessions}:{})})});
   if(response.status===403)return onForbidden();
   if(response.status===401)return void checkSession().catch(()=>{});
   if(response.status===201){
    setLookup({username,status:'taken'});setForm(f=>({...f,password:'',sessions:[],realmSessions:[]}));setPeek(false);
    setNote(outsider?`Registered ${form.username} as an Outsider with ${form.realmSessions.length===1?'their own WhatsApp number':form.realmSessions.length+' WhatsApp numbers of their own'}. They appear in the Users tab under Outsiders.`
     :adminType?`Registered ${form.username} as ${superUser?'an admin':'a Manager'} with ${form.sessions.length?form.sessions.length+' WhatsApp number'+(form.sessions.length===1?'':'s'):'no WhatsApp number yet (allot one in their profile)'}. They appear in the Users tab.`
     :`Registered ${form.username}${outsiderRealm?' as an Agent':''}. They appear in the Users tab.`);
    if(outsider)setNumbersAttempt(n=>n+1);
    readUsage();onRegistered?.();return;
   }
   if(response.status===409){
    const body=await response.clone().json().catch(()=>null);
    if(body?.code==='user_limit'){setLimitHit({...body,impersonating:body.owner===undefined});readUsage();return;}
   }
   if(response.status===409){setLookup({username,status:'taken'});setErrors({username:'That username is already taken. Choose another.'});document.getElementById('reg-username')?.focus();return;}
   const body=await response.json().catch(()=>null);
   throw new Error(typeof body?.error==='string'?body.error:'The account could not be registered (HTTP '+response.status+').');
  }catch(err){setError(offline(err));}
  finally{setBusy(false);}
 }
 const describe=k=>errors[k]?'reg-'+k+'-error':k==='username'?'reg-availability':undefined;
 const field=(k,label,hint,input)=><label className="um-field" htmlFor={'reg-'+k}><span className="um-label">{label}</span>
  <input id={'reg-'+k} value={form[k]} onChange={e=>setField(k,e.target.value)} aria-invalid={!!errors[k]||(k==='username'&&(!!problem||availability==='taken')&&!note)||undefined} aria-describedby={describe(k)} {...input}/>
  {hint&&<small className="um-hint">{hint}</small>}
  {k==='username'&&<small id="reg-availability" role="status" className={availability==='taken'||problem?'um-error':undefined}>{!errors[k]&&!note&&(problem||hints[availability])}</small>}
  {errors[k]&&<small id={'reg-'+k+'-error'} className="um-error">{errors[k]}</small>}</label>;
 return <section id={id} role="tabpanel" aria-labelledby={labelledBy} className="admin-panel">
  <header className="admin-head"><div><h1>Register user</h1><p>Create a sign-in for a team member. All fields are required. They choose their own password the first time they sign in. You can manage their account in the Users tab.{superUser&&' An Outsider gets a WhatsApp number and users of their own, which nobody else sees.'}{realmOwner&&' A Manager helps you manage your agents in the numbers you allot to them.'}</p></div></header>
  {error&&<div className="admin-msg error" role="alert">{error}</div>}
  {note&&<div className="admin-msg" role="status">{note}</div>}
  {usage?.limit!=null&&<p className={'um-usage'+(usage.used>=usage.limit?' full':'')} role="status">
   <Icon name="users" size={15}/><span><strong>{usage.used} of {usage.limit}</strong> users in your account{realmOwner?', you included':''}.
    {usage.used>=usage.limit?(realmOwner?' The limit is reached: contact your Whatix provider to add more.':' The limit is reached: contact your admin to add more.')
     :' '+(usage.limit-usage.used)+' more can be added.'}</span></p>}
  {limitHit&&<UserLimitDialog limit={limitHit} onClose={()=>setLimitHit(null)}/>}
  <form className="um-form" onSubmit={submit} noValidate aria-label="Register user">
   {field('name','Name','required',{autoComplete:'off',maxLength:128,'aria-required':true})}
   {field('username','Username','required · lowercase, no spaces · 1–64 characters',{autoComplete:'off',spellCheck:false,autoCapitalize:'none',maxLength:64,'aria-required':true})}
   <label className="um-field" htmlFor="reg-password"><span className="um-label">Password</span>
    <span className="um-password"><input id="reg-password" type={peek?'text':'password'} autoComplete="new-password" value={form.password} onChange={e=>setField('password',e.target.value)} maxLength={256} aria-required="true"
     aria-invalid={!!errors.password||undefined} aria-describedby={describe('password')}/>
     <button type="button" aria-label={peek?'Hide password':'Show password'} aria-pressed={peek} onClick={()=>setPeek(p=>!p)}>{peek?'Hide':'Show'}</button></span>
    <small className="um-hint">required · 8–256 characters</small>
    {errors.password&&<small id="reg-password-error" className="um-error">{errors.password}</small>}</label>
   {field('phone','Phone number','required · with country code',{inputMode:'tel',autoComplete:'off',placeholder:'923001234567','aria-required':true})}
   {owner&&<div className="um-field"><span className="um-label" id="reg-category-label">Account type</span>
    <Dropdown id="reg-category" variant="field" label="Account type" searchable={false} value={form.category} options={categories} onChange={v=>setField('category',v)}/>
    <small className="um-hint">{categories.find(c=>c.value===form.category)?.description}</small></div>}
   {manager&&<label className="um-field" htmlFor="reg-category"><span className="um-label">Account type</span>
    <input id="reg-category" className="um-fixed" value={AGENT_TYPE.label} readOnly aria-describedby="reg-category-hint"/>
    <small id="reg-category-hint" className="um-hint">{AGENT_TYPE.description}. Managers register agents only.</small></label>}
   {adminType&&<div className="um-field"><span className="um-label">WhatsApp numbers</span>
    <NumberChecks numbers={ownNumbers} value={form.sessions} disabled={busy} onChange={v=>setField('sessions',v)} label={'WhatsApp numbers for this '+adminWord}/>
    <small className="um-hint">optional · this {adminWord} sees only the numbers ticked here. You can change them later in their profile.</small>
    {ownError&&<small className="um-error">{ownError}</small>}</div>}
   {outsider&&<div className="um-field"><span className="um-label">WhatsApp numbers</span>
    <NumberChecks numbers={numbers&&numberOptions} value={form.realmSessions} disabled={busy} onChange={v=>{setField('realmSessions',v);setErrors(e=>e.session?{...e,session:''}:e);}} label="WhatsApp numbers for this Outsider"/>
    <small className="um-hint">required · tick one or more. Only this Outsider and their people will see these numbers’ chats; a number belongs to one Outsider only.</small>
    {numbers&&!freeNumbers&&!numbersError&&<small className="um-error">{otherNumbers
      ?'Every number except the main one is already allotted to another Outsider. Connect another number on the Add Number tab, or take one back in that Outsider’s profile.'
      :'The only number on Whatix is '+mainLabel+', your main number. It always stays with you and cannot be given to an Outsider (removing it from your admins does not change that). Connect a second number on the Add Number tab, then choose it here.'}</small>}
    {numbersError&&<small className="um-error">{numbersError} <button type="button" className="um-link" onClick={()=>setNumbersAttempt(n=>n+1)}>Retry</button></small>}
    {errors.session&&<small id="reg-session-error" className="um-error">{errors.session}</small>}</div>}
   <div className="um-checks">
    <label><input type="checkbox" checked={form.banLogin} onChange={e=>setField('banLogin',e.target.checked)}/> Ban login</label>
   </div>
   <div className="um-form-actions"><button type="submit" className="um-primary" disabled={busy||!!problem||availability==='taken'||availability==='checking'}>{busy?'Registering…':'Register user'}</button></div>
  </form>
 </section>;
}
