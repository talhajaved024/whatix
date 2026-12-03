import {useCallback,useEffect,useRef,useState} from 'react';
import {authorizedFetch,currentUser} from './auth.js';
import NumberChecks,{loadOwnNumbers,outsiderChoices} from './components/NumberChecks.jsx';
import ContactAvatar from './components/ContactAvatar.jsx';
import {usernameProblem} from './usernames.js';

// Super Admin only: the WhatsApp numbers allotted to an Outsider (one or several). A number
// unticked here goes back to the Super Admin's own organisation, and the Outsider's people lose it.
function OutsiderNumber({profile,url,handled,onSaved}){
 const heldList=(profile.numbers??[]).map(n=>n.session);
 const held=heldList.slice().sort().join('|');
 const [numbers,setNumbers]=useState(null),[choice,setChoice]=useState(heldList);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[note,setNote]=useState('');
 useEffect(()=>{setChoice(held?held.split('|'):[]);},[held]);
 useEffect(()=>{
  const controller=new AbortController();
  (async()=>{
   try{
    const response=await authorizedFetch('/api/admin/outsider-numbers',{signal:controller.signal,cache:'no-store'});
    if(controller.signal.aborted||handled(response))return;
    if(!response.ok)throw new Error('failed');
    const body=await response.json();
    if(!controller.signal.aborted)setNumbers(Array.isArray(body?.numbers)?body.numbers:[]);
   }catch{if(!controller.signal.aborted){setNumbers([]);setError('The WhatsApp numbers could not be loaded.');}}
  })();
  return ()=>controller.abort();
 },[handled,held]);
 // A number that has since left Whatix still shows as theirs until it is unticked.
 const options=numbers&&[...heldList.filter(name=>!numbers.some(n=>n.name===name)).map(name=>({name,phone:null,status:'MISSING',note:'no longer on Whatix'})),
  ...outsiderChoices(numbers,profile.id)];
 const changed=choice.slice().sort().join('|')!==held;
 const removed=heldList.filter(name=>!choice.includes(name)).length;
 async function save(sessions){
  setBusy(true);setError('');setNote('');
  try{
   const response=await authorizedFetch(url+'/numbers',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({sessions})});
   if(handled(response))return;
   const body=await response.json().catch(()=>null);
   if(!response.ok)throw new Error(typeof body?.error==='string'?body.error:'The number could not be saved (HTTP '+response.status+').');
   onSaved(body);setNote(sessions.length?'WhatsApp numbers saved.':'This Outsider now has no WhatsApp number.');
  }catch(err){setError(err instanceof TypeError?'Could not reach the server. Check your connection and try again.':err.message);}
  finally{setBusy(false);}
 }
 return <section className="um-numbers" aria-labelledby="outsider-number-title">
  <h2 id="outsider-number-title">WhatsApp numbers</h2>
  <p>Only this Outsider and the people they create see the chats of the numbers ticked here; the Outsider shares them among their own Managers and agents. {profile.realmUsers?`They have ${profile.realmUsers} user${profile.realmUsers===1?'':'s'}. `:''}A number belongs to one Outsider only. Unticking one returns it to you and erases what their realm kept on it: who held it, the customers assigned on it and its saved chat data.</p>
  <NumberChecks numbers={options} value={choice} disabled={busy} onChange={setChoice} label="WhatsApp numbers for this Outsider"/>
  <div className="um-numbers-row">
   <button type="button" className="um-primary" disabled={busy||!changed||!numbers} onClick={()=>save(choice)}>{busy?'Saving…':'Save numbers'}</button>
   {changed&&removed>0&&<small className="um-error">{removed===1?'1 number':removed+' numbers'} will be taken away and its realm data erased.</small>}
  </div>
  {error&&<div role="alert" className="admin-msg error">{error}</div>}
  {note&&<div role="status" className="admin-msg">{note}</div>}
 </section>;
}

function fields(profile){
 return {name:profile.name??'',username:profile.username,phoneNumber:String(profile.phoneNumber??''),
  password:'',banLogin:!!profile.banLogin,isAdmin:!!profile.isAdmin};
}

async function profileError(response){
 if(response.status===409)return 'That username is already taken. Choose another.';
 if(response.status===503)return 'The user workbook is unavailable. Please try again.';
 if(response.status===400){const body=await response.json().catch(()=>null);return body?.error||'Check the name, username, phone number and new password, then try again.';}
 const body=await response.json().catch(()=>null);
 return body?.error||'The request failed (HTTP '+response.status+'). Please try again.';
}
const networkError='Could not reach the server. Check your connection and try again.';

// The owner of a realm allots numbers to one of their admins (the Super Admin to his
// admins, an Outsider to their Sub-Admins). The admin opens these numbers and no others.
function AdminNumbers({profile,url,handled,onSaved,word}){
 const held=(profile.numbers??[]).map(n=>n.session);
 const key=held.slice().sort().join('|');
 const [numbers,setNumbers]=useState(null),[choice,setChoice]=useState(held);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[note,setNote]=useState('');
 useEffect(()=>{setChoice(key?key.split('|'):[]);},[key]);
 useEffect(()=>{
  const controller=new AbortController();
  loadOwnNumbers(authorizedFetch,controller.signal).then(list=>{if(!controller.signal.aborted)setNumbers(list);},
   ()=>{if(!controller.signal.aborted){setNumbers([]);setError('The WhatsApp numbers could not be loaded.');}});
  return ()=>controller.abort();
 },[]);
 // A number they hold that is not on Whatix just now still shows, so it is not dropped by a save.
 const listed=numbers&&[...numbers,...(profile.numbers??[]).filter(n=>!numbers.some(o=>o.name===n.session)).map(n=>({name:n.session,phone:n.phone,status:n.status}))];
 const changed=choice.slice().sort().join('|')!==key;
 async function save(){
  setBusy(true);setError('');setNote('');
  try{
   const response=await authorizedFetch(url+'/numbers',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({sessions:choice})});
   if(handled(response))return;
   const body=await response.json().catch(()=>null);
   if(!response.ok)throw new Error(typeof body?.error==='string'?body.error:'The numbers could not be saved (HTTP '+response.status+').');
   onSaved(body);setNote(choice.length?'WhatsApp numbers saved.':'This '+word+' now has no WhatsApp number.');
  }catch(err){setError(err instanceof TypeError?'Could not reach the server. Check your connection and try again.':err.message);}
  finally{setBusy(false);}
 }
 return <section className="um-numbers" aria-labelledby="admin-numbers-title">
  <h2 id="admin-numbers-title">WhatsApp numbers</h2>
  <p>This {word} sees only the numbers ticked here: their chats, and the users and customers on them. A new number never reaches them until you tick it.</p>
  <NumberChecks numbers={listed} value={choice} disabled={busy} onChange={setChoice} label={'WhatsApp numbers for this '+word}/>
  <div className="um-numbers-row"><button type="button" className="um-primary" disabled={busy||!changed||!numbers} onClick={save}>{busy?'Saving…':'Save numbers'}</button></div>
  {error&&<div role="alert" className="admin-msg error">{error}</div>}
  {note&&<div role="status" className="admin-msg">{note}</div>}
 </section>;
}

export default function UserProfile({accountId,handled,onClose,onUpdated,superUser,owner=superUser,signedInUsername}){
 const url='/api/admin/users/'+encodeURIComponent(accountId);
 const [profile,setProfile]=useState(null),[form,setForm]=useState(null);
 const [error,setError]=useState(''),[note,setNote]=useState(''),[pending,setPending]=useState('');
 const [attempt,setAttempt]=useState(0);
 const dialog=useRef(null);
 const populate=useCallback(data=>{setProfile(data);setForm(fields(data));},[]);
 const checkResponse=useCallback(response=>{
  if(handled(response))return true;
  if(response.status===404){onClose('This account no longer exists.');return true;}
  return false;
 },[handled,onClose]);

 useEffect(()=>{
  const controller=new AbortController();
  async function load(){
   setError('');
   try{
    const response=await authorizedFetch(url,{cache:'no-store',signal:controller.signal});
    if(controller.signal.aborted||checkResponse(response))return;
    if(!response.ok){const message=await profileError(response);if(!controller.signal.aborted)setError(message);return;}
    const data=await response.json();
    if(!controller.signal.aborted)populate(data);
   }catch{if(!controller.signal.aborted)setError(networkError);}
  }
  load();return ()=>controller.abort();
 },[url,attempt,checkResponse,populate]);

 const changes={};
 if(form){
  const original=fields(profile);
  for(const key of Object.keys(original)){
   const value=key==='name'?form.name.trim():form[key];
   if(value!==original[key])changes[key]=key==='phoneNumber'?(value===''?null:Number(value)):value;
  }
 }
 // The owner of a realm (the Super Admin, an Outsider) edits its admins too; other admins only regular users.
 // The people an Outsider created are managed by that Outsider only; the Super Admin views them.
 const editable=profile&&profile.username!==signedInUsername&&!profile.isSuperUser&&(owner||!profile.isAdmin)&&!(superUser&&profile.realm>0&&!profile.isOutsider);
 // Inside an Outsider's realm the UI names an admin (their Sub-Admin) "Manager" and a regular user "Agent".
 // Names only: rights still follow isAdmin / isOutsider / realm as before.
 const subAdmin=!!profile&&profile.isAdmin&&!profile.isSuperUser&&!profile.isOutsider&&profile.realm>0;
 const agent=!!profile&&!profile.isAdmin&&!profile.isSuperUser&&profile.realm>0;
 const adminWord=profile?.realm>0?'Manager':'admin';
 // Numbers are allotted by the owner of the account's own realm.
 const allots=owner&&!!profile&&profile.isAdmin&&!profile.isSuperUser&&!profile.isOutsider&&profile.username!==signedInUsername&&profile.realm===(currentUser()?.realm??0);
 // Checked only when the username is changed, so older accounts stay editable.
 const usernameIssue=changes.username!==undefined?usernameProblem(changes.username):'';
 // Name, username and phone are required on every save; the password only when changing it.
 const phoneIssue=!form?'':!form.phoneNumber?'Required. Enter the number with country code.':
  !/^[1-9][0-9]{6,14}$/.test(form.phoneNumber)?'Use 7 to 15 digits with country code, no leading 0.':'';
 const nameIssue=form && !form.name.trim()?'Enter a name.':'';
 const blocked=!!(usernameIssue||phoneIssue||nameIssue);
 const dirty=Object.keys(changes).length>0,locked=!editable||!!pending;
 function edit(key,value){setForm(previous=>({...previous,[key]:value}));setError('');setNote('');}
 async function mutate(method){
  if(locked||(method==='PATCH'&&(!dirty||blocked)))return;
  setPending(method);setError('');setNote('');
  try{
   const options=method==='PATCH'?{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(changes)}:{method};
   const response=await authorizedFetch(url,options);
   if(checkResponse(response))return;
   if(method==='DELETE'&&response.status===204){onClose('Deleted '+profile.username+'.');return;}
   if(method==='PATCH'&&response.status===200){
    // The saved profile, keeping what only the first load carries (an Outsider's numbers and users).
    populate({...profile,...await response.json()});setNote('Profile updated.');await onUpdated();return;
   }
   setError(await profileError(response));
  }catch{setError(networkError);}
  finally{dialog.current?.close();setPending('');}
 }
 return <>
  <header className="admin-head"><div><h1 className="profile-title">{profile&&<ContactAvatar contactId={profile.phoneNumber} className="admin-avatar"/>}{profile?'Profile for '+profile.username:'User profile'}</h1>
   {profile?.isSuperUser&&<p>The Super Admin profile is read-only.</p>}</div>
   <button type="button" className="admin-refresh" onClick={()=>onClose('')} disabled={!!pending}>Back to users</button></header>
  {error&&<div role="alert" className="admin-msg error">{error} {!profile&&<button type="button" className="admin-refresh" onClick={()=>setAttempt(n=>n+1)}>Retry</button>}</div>}
  {note&&<div role="status" className="admin-msg">{note}</div>}
  {!profile&&!error&&<p role="status">Loading profile…</p>}
  {profile&&<>
   <dl className="um-profile-details">
    <div><dt>ID</dt><dd>{profile.id}</dd></div>
    <div><dt>Role</dt><dd>{profile.isSuperUser?'Super Admin':profile.isOutsider&&superUser?'Outsider':subAdmin?'Manager':profile.isAdmin?'Admin':agent?'Agent':'User'}</dd></div>
    {owner&&!allots&&subAdmin&&Array.isArray(profile.numbers)&&<div><dt>WhatsApp numbers</dt><dd>{profile.numbers.length?profile.numbers.map(n=>n.phone?'+'+n.phone:n.session).join(', '):'None allotted'}</dd></div>}
    {superUser&&!profile.isOutsider&&profile.outsider&&<div><dt>Outsider</dt><dd>{profile.outsider.name||profile.outsider.username}</dd></div>}
    <div><dt>Date created</dt><dd>{profile.dateCreated?new Date(profile.dateCreated).toLocaleString():'—'}</dd></div>
    <div><dt>Last login IP</dt><dd>{profile.userIp??'—'}</dd></div>
    <div><dt>Session status</dt><dd>{profile.sessionId!=null?'Signed in':'Offline'}</dd></div>
   </dl>
   <form className="um-form" aria-label="User profile" onSubmit={event=>{event.preventDefault();void mutate('PATCH');}}>
    <label className="um-field"><span className="um-label">Name</span><input required maxLength={128} pattern={'.*\\S.*'} aria-invalid={!!nameIssue||undefined} value={form.name} disabled={locked} onChange={e=>edit('name',e.target.value)}/>
     {editable&&nameIssue&&<small className="um-error">{nameIssue}</small>}</label>
    <label className="um-field"><span className="um-label">Username</span><input required maxLength={64} spellCheck={false} autoCapitalize="none" aria-invalid={!!usernameIssue||undefined} aria-describedby={owner?'profile-username-hint':undefined} title={owner?'Lowercase letters, no spaces.':'Only '+(profile.realm>0?'your admin':'the Super Admin')+' can change usernames.'} value={form.username} disabled={locked||!owner} onChange={e=>edit('username',e.target.value)}/>
     {owner&&editable&&<small id="profile-username-hint" className={usernameIssue?'um-error':undefined}>{usernameIssue||'Lowercase letters, no spaces.'}</small>}</label>
    <label className="um-field"><span className="um-label">Phone number</span><input type="tel" inputMode="numeric" required maxLength={15} pattern="[1-9][0-9]{6,14}" title="7 to 15 digits with country code, no leading 0." aria-invalid={!!phoneIssue||undefined} aria-describedby="profile-phone-hint" value={form.phoneNumber} disabled={locked} onChange={e=>edit('phoneNumber',e.target.value)}/>
     {editable&&<small id="profile-phone-hint" className={phoneIssue?'um-error':undefined}>{phoneIssue||'Required · with country code.'}</small>}</label>
    <label className="um-field"><span className="um-label">New password</span><input type="password" autoComplete="new-password" minLength={8} maxLength={256} aria-describedby="profile-password-hint" value={form.password} disabled={locked} onChange={e=>edit('password',e.target.value)}/>
     <small id="profile-password-hint">Leave blank to keep the current password. A new one here must be replaced by the user at their next sign-in.</small></label>
    <div className="um-checks">
     <label><input type="checkbox" checked={form.banLogin} disabled={locked} onChange={e=>edit('banLogin',e.target.checked)}/>Ban login</label>
     {profile.isSuperUser?<label><input type="checkbox" checked disabled readOnly/>Is Super Admin</label>
      :profile.isOutsider&&superUser?<label title="An Outsider is always the admin of their own users."><input type="checkbox" checked disabled readOnly/>Is Outsider</label>
      :<label><input type="checkbox" checked={form.isAdmin} disabled={locked||!owner} onChange={e=>edit('isAdmin',e.target.checked)}/>{profile.realm>0?'Is Manager':'Is admin'}</label>}
    </div>
    {editable&&<div className="um-form-actions um-profile-actions">
     <button type="submit" className="um-primary" disabled={!dirty||locked||blocked}>{pending==='PATCH'?'Updating…':'Update'}</button>
     <button type="button" className="admin-end" disabled={locked} onClick={()=>dialog.current.showModal()}>Delete</button>
    </div>}
   </form>
   {allots&&<AdminNumbers profile={profile} url={url} handled={handled} word={adminWord} onSaved={data=>{setProfile(previous=>({...previous,...data}));void onUpdated();}}/>}
   {superUser&&profile.isOutsider&&<OutsiderNumber profile={profile} url={url} handled={handled} onSaved={data=>{setProfile(previous=>({...previous,...data}));void onUpdated();}}/>}
   {editable&&<dialog ref={dialog} className="idle-dialog um-dialog" aria-labelledby="delete-title" aria-describedby="delete-description" onCancel={e=>{if(pending)e.preventDefault();}}>
    <h2 id="delete-title">Delete {profile.username}?</h2>
    <p id="delete-description">This permanently removes the account and signs them out.
     {profile.isOutsider&&superUser&&<> <strong>This is an Outsider: their whole realm is erased for good.</strong> {profile.realmUsers?`The ${profile.realmUsers} agent${profile.realmUsers===1?'':'s'} and Managers they created, their`:'Their'} requirements, assignments and saved chat data are deleted, and their WhatsApp number returns to you. This cannot be undone; they would have to be registered again.</>}</p>
    <div className="idle-actions"><button type="button" className="idle-leave" autoFocus disabled={locked} onClick={()=>dialog.current.close()}>Cancel</button>
     <button type="button" className="um-danger" disabled={locked} onClick={()=>mutate('DELETE')}>{pending==='DELETE'?'Deleting…':'Delete user'}</button></div>
   </dialog>}
  </>}
 </>;
}
