import {useCallback,useEffect,useRef,useState} from 'react';
import {authorizedFetch,checkSession} from './auth.js';
import UserProfile from './UserProfile.jsx';
import ContactAvatar from './components/ContactAvatar.jsx';
import Icon from './components/Icon.jsx';
import {endsInWords} from './subscription-alerts.js';
import Pagination,{pageQuery,useDebounced} from './components/Pagination.jsx';
// Super-user user directory: every account (online, offline, banned), ending sessions
// (optionally banning), and toggling a saved ban. Polling is a plain authorized GET, never counted as activity.
// Ids: the numeric account `id` addresses the account (ban); the opaque `sessionId` addresses one sign-in (end).
const POLL=10000,DASH='—';
const show=v=>v===null||v===undefined||v===''?DASH:String(v);
const date=v=>{if(v===null||v===undefined)return DASH;const d=new Date(v);return isNaN(d)?DASH:d.toLocaleString([],{year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});};
const json=body=>({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
const offline=err=>err instanceof TypeError?'Could not reach the server. Check your connection and try again.':err.message;
const failure=async(response,fallback)=>{const body=await response.json().catch(()=>null);return new Error(typeof body?.error==='string'?body.error:fallback+' (HTTP '+response.status+').');};
// Super Admin's Outsiders list: the realm's payment status (server: subscriptions.js state()).
// Due (2 days or less) and expired realms are also tinted (um-pay-due, um-pay-over).
function PayStatus({pay}){
 const until=pay.endsAt?new Date(pay.endsAt).toLocaleDateString([],{day:'numeric',month:'short',year:'numeric'}):'';
 const [tone,text]=pay.status==='own'?['own','Our own']
  :pay.status==='none'?['none','No subscription']
  :pay.status==='expired'?['over','Expired · sign-in blocked']
  :pay.due?['due','Payment due · ends '+endsInWords(pay.endsAt)]
  :pay.status==='demo'?['demo','Demo · '+pay.daysLeft+' day'+(pay.daysLeft===1?'':'s')+' left']
  :['paid','Paid · until '+until];
 return <span className={'um-pay '+tone} title={pay.endsAt?(pay.status==='expired'?'Ended ':'Ends ')+new Date(pay.endsAt).toLocaleString():undefined}>{text}</span>;
}
// The prime manager's mark (a crown): Icon.jsx has no such shape.
function Crown({size=13}){
 return <svg aria-hidden="true" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 10H5L3 8Z M5 21h14"/></svg>;
}
// A manager's name as the server sent it, checked before it is shown.
const primeName=p=>p&&typeof p==='object'?String((typeof p.name==='string'&&p.name)||(typeof p.username==='string'&&p.username)||'').slice(0,80):'';
const plural=(n,word)=>n+' '+word+(n===1?'':'s');
// A WhatsApp number as the owner knows it: its phone, else its session name.
const numberName=n=>n?.phone?'+'+n.phone:String(n?.session??'');
// What a change of prime manager did, in one sentence (PUT /api/admin/prime-managers/:session).
function primeResult(body,fallback,number){
 const name=primeName(body?.prime)||fallback,before=primeName(body?.previous),on=' of '+number;
 const moved=Number.isSafeInteger(body?.moved)&&body.moved>0?body.moved:0;
 const given=body?.allotted===true?' The number was allotted to them so they can open it.':'';
 if(!before)return name+' is now the prime manager'+on+'. New customer chats on it are assigned to them.'+given;
 return name+' is now the prime manager'+on+'. '+(moved?plural(moved,'customer')+' on it moved from '+before+'.':'Nothing needed to move from '+before+'.')+given;
}
export default function Users({id,labelledBy,onForbidden,superUser,realmOwner,signedInUsername}){
 // The owner of a realm (the Super Admin, an Outsider) manages its admins too; other admins only regular users.
 const owner=superUser||realmOwner;
 const [users,setUsers]=useState(null);const[error,setError]=useState('');const[note,setNote]=useState('');const[updated,setUpdated]=useState(0);
 const [saving,setSaving]=useState(()=>new Set());
 const [selected,setSelected]=useState(null);
 const [target,setTarget]=useState(null);const[ban,setBan]=useState(false);const[ending,setEnding]=useState(false);const[endError,setEndError]=useState('');
 const [removing,setRemoving]=useState(null);const[deleting,setDeleting]=useState(false);const[deleteError,setDeleteError]=useState('');
 const deleteDialog=useRef(null);
 // Prime managers (the owner of the realm only): each WhatsApp number has one, who is given
 // the new customer chats on it. primes: the realm's numbers with their prime manager
 // ([{session,phone,main,status,prime}], GET /api/admin/prime-managers), null until read.
 // crowning: the manager being made prime; primeFor: the number chosen in the dialog.
 const [primes,setPrimes]=useState(null);
 const [crowning,setCrowning]=useState(null);const[primeFor,setPrimeFor]=useState('');const[promoting,setPromoting]=useState(false);const[primeError,setPrimeError]=useState('');
 const primeDialog=useRef(null);
 const [page,setPage]=useState(1);const[search,setSearch]=useState('');const query=useDebounced(search.trim().toLowerCase());
 // Super Admin only: "outsiders" lists the Outsiders, one row each, with the people they created nested
 // beneath them (u.members). The server pages that list by Outsider, so a realm is never split.
 const [scope,setScope]=useState('users');const outsiders=superUser&&scope==='outsiders';const showingLog=superUser&&scope==='log';
 // The prime manager badge and action: the owner's own realm only, never the Outsiders view.
 const primeView=!!owner&&scope==='users';
 // Realms start collapsed: only the Outsiders' rows show until one is opened (a search still shows its matches).
 const [unfolded,setUnfolded]=useState(()=>new Set());
 const fold=realm=>setUnfolded(s=>{const n=new Set(s);if(!n.delete(realm))n.add(realm);return n;});
 // A click anywhere on an Outsider's row opens or closes it, except on its own controls.
 const foldRow=(e,u)=>{if(!u.members?.length||query||e.target.closest('button,a,input,label,select,textarea'))return;fold(u.id);};
 function showScope(next){if(next===scope)return;setScope(next);setPage(1);setSearch('');setUsers(null);setSummary(null);setNote('');setError('');}
 const [total,setTotal]=useState(0);const[summary,setSummary]=useState(null);const[fetching,setFetching]=useState(false);
 const seq=useRef(0),shownView=useRef(''),live=useRef(true),dialog=useRef(null);
 // 401: authorizedFetch already tried one refresh; checkSession settles it (back to login when the session is gone).
 const handled=useCallback(response=>{
  if(response.status===403){onForbidden();return true;}
  if(response.status===401){checkSession().catch(()=>{});return true;}
  return false;
 },[onForbidden]);
 // One server page at a time (sorted and searched there); the newest request wins.
 const load=useCallback(async()=>{
  // The impersonation log has its own panel and fetch; the user grid is idle then.
  if(scope==='log')return;
  const mine=++seq.current,view=scope+'|'+page+'|'+query;
  // Dim the grid only for a new page or search, not for background refreshes.
  if(view!==shownView.current)setFetching(true);
  try{
   const response=await authorizedFetch('/api/admin/users?'+pageQuery(page,query)+(outsiders?'&scope=outsiders':''),{cache:'no-store'});
   if(!live.current||mine!==seq.current||handled(response))return;
   if(!response.ok)throw await failure(response,'The user directory could not be loaded');
   const body=await response.json();if(!live.current||mine!==seq.current)return;
   // Accounts removed elsewhere can leave this page past the end.
   if(body.total>0&&body.page>body.pages){setPage(body.pages);return;}
   shownView.current=view;
   setUsers(Array.isArray(body?.users)?body.users:[]);setTotal(body.total??0);setSummary(body.summary??null);setError('');setUpdated(Date.now());
  }catch(err){if(live.current&&mine===seq.current)setError(offline(err));}
  finally{if(live.current&&mine===seq.current)setFetching(false);}
 },[handled,page,query,scope,outsiders]);
 const refreshAfterChange=useCallback(()=>live.current?load():undefined,[load]);
 const closeProfile=useCallback(message=>{
  setSelected(null);setNote(message);
  if(message)void refreshAfterChange();
 },[refreshAfterChange]);
 useEffect(()=>{live.current=true;return ()=>{live.current=false;};},[]);
 useEffect(()=>{
  load();
  const poll=setInterval(()=>{if(document.visibilityState==='visible')load();},POLL);
  const shown=()=>{if(document.visibilityState==='visible')load();};
  document.addEventListener('visibilitychange',shown);
  return ()=>{clearInterval(poll);document.removeEventListener('visibilitychange',shown);};
 },[load]);
 // Controlled by the saved value: on failure nothing changes, so the box keeps showing what the server holds.
 async function toggleBan(u,next){
  setSaving(s=>new Set(s).add(u.id));setNote('');setError('');
  try{
   const response=await authorizedFetch('/api/admin/users/'+encodeURIComponent(u.id)+'/ban',json({banLogin:next}));
   if(handled(response))return;
   if(response.status===204){
    // Banning an Outsider suspends everyone in their realm with them.
    const people=outsiders&&u.isOutsider?u.members?.length??0:0,them=people?` and their ${people} user${people===1?'':'s'}`:'';
    const apply=x=>x.id===u.id?{...x,banLogin:next,sessionId:next?null:x.sessionId,members:x.members?.map(m=>({...m,realmBanned:next,sessionId:next?null:m.sessionId}))}:x;
    setUsers(list=>list&&list.map(x=>({...apply(x),members:apply(x).members?.map(apply)})));
    setNote(next?`${u.username}${them} can no longer sign in.`:`${u.username}${them} can sign in again.`);load();return;
   }
   if(response.status===404){setNote(`${u.username}'s account no longer exists.`);load();return;}
   throw await failure(response,`Could not ${next?'ban':'unban'} ${u.username}`);
  }catch(err){setError(offline(err));}
  finally{if(live.current)setSaving(s=>{const n=new Set(s);n.delete(u.id);return n;});}
 }
 function openDelete(u){setRemoving(u);setDeleteError('');setDeleting(false);}
 useEffect(()=>{const d=deleteDialog.current;if(!d)return;if(removing&&!d.open)d.showModal();else if(!removing&&d.open)d.close();},[removing]);
 async function confirmDelete(){
  if(!removing||deleting)return;const u=removing;
  setDeleting(true);setDeleteError('');
  try{
   const response=await authorizedFetch('/api/admin/users/'+encodeURIComponent(u.id),{method:'DELETE'});
   if(handled(response)){setRemoving(null);return;}
   if(response.status===204||response.status===404){setRemoving(null);setNote(response.status===204?`Deleted ${u.username}.`:`${u.username}'s account no longer exists.`);await load();return;}
   throw await failure(response,'Could not delete the account');
  }catch(err){setDeleteError(offline(err));}
  finally{setDeleting(false);}
 }
 // Super Admin only: open this account as that user in a new tab. The server
 // returns a one-time code the new tab exchanges for its own bearer session, so
 // nothing touches this (the Super Admin's) cookie session. Every start is logged.
 async function impersonate(u){
  setNote('');setError('');
  try{
   const response=await authorizedFetch('/api/admin/users/'+encodeURIComponent(u.id)+'/impersonate',{method:'POST'});
   if(handled(response))return;
   if(!response.ok)throw await failure(response,`Could not open ${u.username}'s account`);
   const {code}=await response.json();
   // Not the 'noopener' feature: with it window.open always returns null, so a
   // tab that did open was reported as blocked. Cut the opener link by hand instead.
   const tab=window.open('','_blank');
   if(tab){tab.opener=null;tab.location.href='/?imp='+encodeURIComponent(code);}
   setNote(tab?`Opened ${u.username}'s account in a new tab.`:`Allow pop-ups to open ${u.username}'s account.`);
  }catch(err){setError(offline(err));}
 }
 // Who is prime on each number: read with the grid, and again when the dialog opens (the
 // grid may be on another page, or another owner's tab may have changed it).
 const primeSeq=useRef(0);
 async function loadPrimes(){
  const mine=++primeSeq.current;
  try{
   const response=await authorizedFetch('/api/admin/prime-managers',{cache:'no-store'});
   const body=response.ok?await response.json().catch(()=>null):null;
   if(live.current&&mine===primeSeq.current)setPrimes(Array.isArray(body?.numbers)?body.numbers.filter(n=>n&&typeof n.session==='string'):[]);
  }catch{ /* the strip keeps what it showed */ }
 }
 function openPrime(u){
  setCrowning(u);setPrimeError('');setPromoting(false);
  // Start on a number they are not prime of yet, one already allotted to them first.
  const theirs=new Set((u.numbers??[]).map(n=>n.session)),list=primes??[];
  const pick=list.find(n=>n.prime?.id!==u.id&&theirs.has(n.session))??list.find(n=>n.prime?.id!==u.id)??list[0];
  setPrimeFor(pick?.session??'');
  loadPrimes();
 }
 // Each time the grid is read (updated), the strip is read again with it.
 // eslint-disable-next-line react-hooks/exhaustive-deps -- loadPrimes only sets state, guarded by primeSeq
 useEffect(()=>{if(primeView&&updated)loadPrimes();},[primeView,updated]);
 useEffect(()=>{const d=primeDialog.current;if(!d)return;if(crowning&&!d.open)d.showModal();else if(!crowning&&d.open)d.close();},[crowning]);
 async function confirmPrime(){
  if(!crowning||promoting||!primeFor)return;const u=crowning,number=(primes??[]).find(n=>n.session===primeFor);
  setPromoting(true);setPrimeError('');
  try{
   const response=await authorizedFetch('/api/admin/prime-managers/'+encodeURIComponent(primeFor),{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({userId:u.id})});
   if(response.status===401){checkSession().catch(()=>{});setCrowning(null);return;}
   if(!response.ok)throw await failure(response,'Could not make '+u.username+' the prime manager');
   const body=await response.json().catch(()=>null);
   setCrowning(null);setError('');setNote(primeResult(body,u.name||u.username,numberName(number??{session:primeFor})));await load();
  }catch(err){setPrimeError(offline(err));}
  finally{setPromoting(false);}
 }
 function openEnd(u){setTarget(u);setBan(false);setEndError('');setEnding(false);}
 useEffect(()=>{const d=dialog.current;if(!d)return;if(target&&!d.open)d.showModal();else if(!target&&d.open)d.close();},[target]);
 async function confirmEnd(){
  if(!target||ending)return;const u=target,banLogin=ban;
  setEnding(true);setEndError('');
  try{
   const response=await authorizedFetch('/api/admin/sessions/'+encodeURIComponent(u.sessionId)+'/end',json({banLogin}));
   if(handled(response)){setTarget(null);return;}
   if(response.status===204){setTarget(null);setNote(banLogin?`Ended ${u.username}'s session and banned the account${outsiders&&u.isOutsider?', together with everyone in their realm':''}.`:`Ended ${u.username}'s session.`);await load();return;}
   if(response.status===404){setTarget(null);setNote(`${u.username}'s session had already ended.`);await load();return;}
   throw await failure(response,'Could not end the session');
  }catch(err){setEndError(offline(err));}
  finally{setEnding(false);}
 }
 const accounts=summary?.total??total,online=summary?.online??0,signedIn=summary?.signedIn??online;
 if(selected!==null)return <section id={id} role="tabpanel" aria-labelledby={labelledBy} className="admin-panel">
  <UserProfile key={selected} accountId={selected} superUser={superUser} owner={owner} signedInUsername={signedInUsername} handled={handled} onClose={closeProfile} onUpdated={refreshAfterChange}/>
 </section>;
 return <section id={id} role="tabpanel" aria-labelledby={labelledBy} className="admin-panel">
  <header className="admin-head">
   <div><h1>Users</h1><p>{users===null?'Loading accounts…':`${accounts} account${accounts===1?'':'s'}${outsiders?` · ${summary?.outsiders??0} outsider${summary?.outsiders===1?'':'s'}`:''} · ${online} online${signedIn>online?` · ${signedIn-online} signed in, away`:''}`}{updated>0&&<span> · Updated {new Date(updated).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'})}</span>}</p></div>
   <div className="um-head-actions">
    <button type="button" className="admin-refresh" onClick={load}>Refresh</button>
   </div>
  </header>
  <div className="cp-toolbar">
   {superUser&&<div className="um-scope" role="tablist" aria-label="Which accounts">
    {[['users','My users','users'],['outsiders','Outsiders','campaign'],['log','Impersonation log','eye']].map(([key,label,icon])=><button key={key} type="button" role="tab" aria-selected={scope===key} onClick={()=>showScope(key)}><Icon name={icon} size={15}/>{label}</button>)}
   </div>}
   {!showingLog&&<label className="cp-search"><Icon name="search" size={16}/><span className="idle-sr">Search users</span>
    <input type="search" value={search} placeholder={outsiders?'Search user, phone or outsider':'Search name, username or phone'} onChange={e=>{setSearch(e.target.value);setPage(1);}}/></label>}
  </div>
  {error&&<div className="admin-msg error" role="alert">{error}</div>}
  {note&&<div className="admin-msg" role="status">{note}</div>}
  {primeView&&!showingLog&&primes?.length>0&&<div className="um-primes" role="note" aria-label="Prime manager of each WhatsApp number">
   <span className="um-primes-title"><Crown size={13}/>Prime managers</span>
   {primes.map(n=><span key={n.session} className={'um-prime-chip'+(n.prime?'':' none')} title={(n.prime?'New customer chats on '+numberName(n)+' go to '+primeName(n.prime)+(n.prime.chosen?' (chosen by you)':' (the oldest manager allotted this number, until you choose)'):'No manager is allotted '+numberName(n)+', so new chats on it stay unassigned.')}>
    <strong>{numberName(n)}</strong>{n.main&&<small>main</small>}<span>{n.prime?primeName(n.prime):'No manager'}</span></span>)}
  </div>}
  {showingLog?<ImpersonationLog handled={handled}/>:
   users===null?<div className="admin-empty" aria-busy="true"><span className="admin-spin" aria-hidden="true"/>Loading…</div>
  :!users.length?<div className="admin-empty">{query?<><h2>No accounts match</h2><p>Try another name, username or phone.</p></>
    :outsiders?<><h2>No outsiders yet</h2><p>On the Register user tab, choose the account type Outsider and allot a WhatsApp number. The Outsider and the users they create are listed here.</p></>
    :<><h2>No accounts</h2><p>Register a user to get started.</p></>}</div>
  :<><div className={'admin-table-wrap'+(fetching?' grid-loading':'')} aria-busy={fetching}><table className="admin-table um-table">
   <caption className="idle-sr">{outsiders?'Outsiders and their users':'All accounts'}</caption>
   <thead><tr><th scope="col">User</th><th scope="col">Status</th><th scope="col">Phone</th><th scope="col">Created</th><th scope="col">Last IP</th><th scope="col">Ban login</th><th scope="col"><span className="idle-sr">Actions</span></th></tr></thead>
   <tbody>{users.flatMap(g=>[g,...(outsiders&&(unfolded.has(g.id)||query)?g.members??[]:[]).map(m=>({...m,parent:g}))]).map(u=>{
    const child=!!u.parent,group=outsiders&&u.isOutsider,open=group&&!!(unfolded.has(u.id)||query),people=u.members?.length??0;
    // The people an Outsider created are that Outsider's to manage: the Super Admin only views them.
    const on=u.sessionId!=null,live=on&&!!u.online,showControls=!u.isSuperUser&&u.username!==signedInUsername,theirs=superUser&&u.realm>0&&!u.isOutsider,managed=!theirs&&(owner||!u.isAdmin);
    // Inside an Outsider's realm the UI names an admin (their Sub-Admin) "Manager" and a regular user "Agent".
    // Names only: rights still follow isAdmin / isOutsider / realm as before.
    const subAdmin=u.isAdmin&&!u.isSuperUser&&!u.isOutsider&&u.realm>0,agent=!u.isAdmin&&!u.isSuperUser&&u.realm>0,chief=theirs?'their Outsider':u.realm>0?'their admin':'the Super Admin';
    const pay=group?u.subscription:null;
    // A manager: an admin under the owner (the Super Admin's admins at home, an Outsider's Sub-Admins).
    const manager=primeView&&u.isAdmin&&!u.isSuperUser&&!u.isOutsider,prime=manager&&u.prime===true;
    // The numbers this manager is prime of, by phone (they are among the numbers allotted to them).
    const primeNumbers=prime?(Array.isArray(u.primeOf)?u.primeOf:[]).map(session=>numberName((u.numbers??[]).find(n=>n.session===session)??primes?.find(n=>n.session===session)??{session})):[];
    return <tr key={u.id} className={[(u.banLogin||u.realmBanned)&&'um-banned',group&&'um-realm-head',group&&people&&!query&&'um-foldable',pay?.due&&'um-pay-due',pay?.status==='expired'&&'um-pay-over',child&&'um-child'].filter(Boolean).join(' ')||undefined}
     onClick={group?e=>foldRow(e,u):undefined}>
    <th scope="row"><div className="admin-user">
     {group&&<button type="button" className="um-fold" aria-expanded={open} disabled={!people||!!query} onClick={()=>fold(u.id)}
       title={!people?'No users yet':open?'Hide their users':'Show their users'} aria-label={`${open?'Hide':'Show'} the users of ${u.username}`}><Icon name="chevron" size={16}/></button>}
     <ContactAvatar className="admin-avatar" contactId={u.phoneNumber} fallback={String(u.name||u.username||'?').slice(0,1).toUpperCase()}/>
     <span className="um-who"><strong>{show(u.name)}</strong><small>@{show(u.username)}</small>
      {(u.isSuperUser||u.isAdmin||agent)&&<span className="um-badges">{u.isSuperUser&&<span className="um-badge super">Super Admin</span>}
       {u.isAdmin&&!u.isSuperUser&&(u.isOutsider&&superUser?<span className="um-badge outsider">Outsider</span>:<span className="um-badge">{u.isOutsider?'Main Admin':subAdmin?'Manager':'Admin'}</span>)}
       {prime&&<span className="um-badge prime" title={'New customer chats on '+(primeNumbers.join(', ')||'their numbers')+' are assigned to them'}><Crown size={11}/>Prime Manager{primeNumbers.length?' · '+primeNumbers.join(', '):''}</span>}
       {agent&&<span className="um-badge agent">Agent</span>}</span>}
      {/* The owner of the realm sees which numbers each admin was allotted. */}
      {owner&&u.isAdmin&&!u.isSuperUser&&!u.isOutsider&&Array.isArray(u.numbers)&&<small className="um-realm">{u.numbers.length?u.numbers.map(n=>n.phone?'+'+n.phone:n.session).join(', '):'No WhatsApp number allotted'}</small>}
      {/* Super Admin's Outsiders list: an Outsider's own numbers and users; for their users, whose they are. */}
      {pay&&<PayStatus pay={pay}/>}
      {group&&<small className="um-realm">{u.numbers?.length?u.numbers.map(n=>n.phone?'+'+n.phone:n.session).join(', '):'No WhatsApp number'} · {u.realmUsers??0} user{u.realmUsers===1?'':'s'}{query&&people<(u.realmUsers??0)?` (${people} match${people===1?'':'es'})`:''}</small>}</span></div></th>
    <td data-label="Status"><span className={'um-status'+(live?' on':on?' away':'')}
      title={live?'Has Whatix open now: shown online in the team chat too.':on?'Signed in, but Whatix is closed or asleep: offline in the team chat until they open it.':'Not signed in.'}>{live?'Online':on?'Signed in · away':'Offline'}</span>{u.banLogin&&<span className="um-badge banned">Banned</span>}{!u.banLogin&&u.realmBanned&&<span className="um-badge banned" title="Their Outsider is banned, so nobody in that realm can sign in. Lifting the Outsider’s ban restores this account.">Suspended</span>}{u.mustChangePassword&&<span className="um-badge pending" title="Has not chosen their own password yet. They will be asked at their next sign-in.">Password pending</span>}</td>
    <td data-label="Phone" className="um-mono">{show(u.phoneNumber)}</td>
    <td data-label="Created">{date(u.dateCreated)}</td>
    <td data-label="Last IP" className="um-mono">{show(u.userIp)}</td>
    <td data-label="Ban login">{showControls?<label className="um-switch" title={managed?undefined:'Only '+chief+' can change '+(theirs?'this user':'an admin')+'’s login access.'}><input type="checkbox" checked={!!u.banLogin} disabled={!managed||saving.has(u.id)} onChange={e=>toggleBan(u,e.target.checked)}
      aria-label={`Ban login for ${u.username}`}/><span aria-hidden="true"/>{saving.has(u.id)&&<small>Saving…</small>}</label>:u.banLogin?'Yes':'No'}</td>
    <td data-label="Actions"><span className="row-actions">
     {/* Update: the super user for anyone, an admin for regular users only. Otherwise the read-only view. */}
     {showControls&&managed
      ?<button type="button" className="row-icon" title="Edit user" aria-label={`Edit ${u.username}`} onClick={()=>setSelected(u.id)}><Icon name="edit" size={17}/></button>
      :<button type="button" className="row-icon" title="View profile" aria-label={`View profile for ${u.username}`} onClick={()=>setSelected(u.id)}><Icon name="eye" size={17}/></button>}
     {/* Super Admin only: open this account as that user in a new tab. Recorded in the Impersonation log. */}
     {superUser&&!u.isSuperUser&&<button type="button" className="row-icon" title={`Impersonate ${u.username}`} aria-label={`Impersonate ${u.username} — open their account in a new tab`} onClick={()=>impersonate(u)}><Icon name="person" size={17}/></button>}
     {manager&&!u.banLogin&&!u.realmBanned&&(primes?.length??1)>0&&<button type="button" className="row-icon um-crown" title="Make prime manager of a number" aria-label={`Make ${u.username} the prime manager of a WhatsApp number`} onClick={()=>openPrime(u)}><Crown size={17}/></button>}
     {showControls&&on&&<button type="button" className="row-icon danger" disabled={!managed} title={managed?'End session':'Only '+chief+' can end '+(theirs?'this user':'an admin')+'’s session.'} onClick={()=>openEnd(u)} aria-label={`End ${u.username}'s session`}><Icon name="logout" size={17}/></button>}
     {showControls&&managed&&<button type="button" className="row-icon danger" title="Delete user" aria-label={`Delete ${u.username}`} onClick={()=>openDelete(u)}><Icon name="trash" size={17}/></button>}
    </span></td>
   </tr>;})}</tbody>
  </table></div>
  <Pagination page={page} total={total} onPage={setPage} disabled={fetching} noun={outsiders?'outsiders':'accounts'}/></>}
  <dialog ref={deleteDialog} className="idle-dialog um-dialog" aria-labelledby="um-delete-title" aria-describedby="um-delete-desc" onCancel={e=>{if(deleting)e.preventDefault();else setRemoving(null);}} onClose={()=>setRemoving(null)}>
   {removing&&<>
    <h2 id="um-delete-title">Delete {removing.name||removing.username}?</h2>
    <p id="um-delete-desc">@{removing.username} will be signed out, and the account, its campaign numbers and assigned customers are removed permanently.
     {removing.isOutsider&&superUser&&<> <strong>This is an Outsider: their whole realm is erased for good.</strong> {removing.realmUsers?`The ${removing.realmUsers} agent${removing.realmUsers===1?'':'s'} and Managers they created, their`:'Their'} requirements, assignments and saved chat data are deleted, and their WhatsApp number returns to you. This cannot be undone; they would have to be registered again.</>}</p>
    {deleteError&&<p className="idle-error" role="alert">{deleteError}</p>}
    <div className="idle-actions">
     <button type="button" className="idle-leave" autoFocus disabled={deleting} onClick={()=>setRemoving(null)}>Cancel</button>
     <button type="button" className="um-danger" disabled={deleting} onClick={confirmDelete}>{deleting?'Deleting…':'Delete user'}</button>
    </div>
   </>}
  </dialog>
  <dialog ref={primeDialog} className="idle-dialog um-dialog um-prime-dialog" aria-labelledby="um-prime-title" aria-describedby="um-prime-desc" onCancel={e=>{if(promoting)e.preventDefault();else setCrowning(null);}} onClose={()=>setCrowning(null)}>
   {crowning&&(()=>{
    const name=crowning.name||crowning.username,number=(primes??[]).find(n=>n.session===primeFor);
    const before=number?.prime&&number.prime.id!==crowning.id?primeName(number.prime):'',already=number?.prime?.id===crowning.id;
    const allotted=(crowning.numbers??[]).some(n=>n.session===primeFor);
    return <>
     <span className="um-prime-mark" aria-hidden="true"><Crown size={22}/></span>
     <h2 id="um-prime-title">Make {name} a prime manager</h2>
     {primes===null?<p className="um-prime-wait">Loading your WhatsApp numbers…</p>
     :!primes.length?<p>There is no WhatsApp number to choose yet.</p>
     :<fieldset className="um-prime-numbers"><legend>Prime manager of which WhatsApp number?</legend>
      {primes.map(n=><label key={n.session} className={n.session===primeFor?'on':undefined}>
       <input type="radio" name="um-prime-number" value={n.session} checked={n.session===primeFor} disabled={promoting} onChange={()=>{setPrimeFor(n.session);setPrimeError('');}}/>
       <span><strong>{numberName(n)}{n.main&&<small> · main</small>}</strong>
        <small>{n.prime?(n.prime.id===crowning.id?'Already '+name:'Now: '+primeName(n.prime)):'No prime manager now'}</small></span>
      </label>)}
     </fieldset>}
     {number&&<ul id="um-prime-desc" className="um-prime-list">
      {already?<li>{name} is already the prime manager of {numberName(number)}.</li>:<>
       <li>New customer chats on {numberName(number)} are assigned to {name} automatically. Other numbers keep their own prime manager.</li>
       {!allotted&&<li>{numberName(number)} is allotted to {name}, so they can open it.</li>}
       {before?<li>The customers {before} holds on {numberName(number)} move to {name}, with their CRM progress. {before} keeps their customers on other numbers.</li>
        :<li>Nobody is prime manager of this number now, so no customer moves.</li>}</>}
     </ul>}
     {primeError&&<p className="idle-error" role="alert">{primeError}</p>}
     <div className="idle-actions">
      <button type="button" className="idle-leave" autoFocus disabled={promoting} onClick={()=>setCrowning(null)}>Cancel</button>
      <button type="button" className="idle-keep" disabled={promoting||!number||already} onClick={confirmPrime}>{promoting?'Moving…':'Make prime manager'}</button>
     </div>
    </>;})()}
  </dialog>
  <dialog ref={dialog} className="idle-dialog um-dialog" aria-labelledby="um-end-title" aria-describedby="um-end-desc" onCancel={e=>{if(ending)e.preventDefault();else setTarget(null);}} onClose={()=>setTarget(null)}>
   {target&&<>
    <h2 id="um-end-title">End {target.name||target.username}'s session?</h2>
    <p id="um-end-desc">{target.name&&target.name!==target.username?<>@{target.username} </>:null}will be signed out of every open tab right away.</p>
    <label className="um-ban-option"><input type="checkbox" checked={ban} disabled={ending} onChange={e=>setBan(e.target.checked)}/>
     <span><strong>Ban user</strong><small>Blocks future sign-ins until the ban is removed in the user directory.{outsiders&&target.isOutsider?' Everyone this Outsider created is signed out and blocked with them.':''}</small></span></label>
    {endError&&<p className="idle-error" role="alert">{endError}</p>}
    <div className="idle-actions">
     <button type="button" className="idle-leave" disabled={ending} onClick={()=>setTarget(null)}>Cancel</button>
     <button type="button" className="um-danger" disabled={ending} onClick={confirmEnd}>{ending?'Ending…':ban?'End and ban':'End session'}</button>
    </div>
   </>}
  </dialog>
 </section>;
}
// The impersonation audit log (Super Admin only). Read-only, newest first. The
// server records a row each time an account is opened as that user, and stamps
// the end time when that session closes; a session still open shows as Active.
const LOG_SIZE=50;
function ImpersonationLog({handled}){
 const [rows,setRows]=useState(null);const[err,setErr]=useState('');
 const [page,setPage]=useState(1);const[total,setTotal]=useState(0);
 const live=useRef(true);
 useEffect(()=>{live.current=true;return ()=>{live.current=false;};},[]);
 const load=useCallback(async()=>{
  try{
   const response=await authorizedFetch('/api/admin/impersonation-log?page='+page,{cache:'no-store'});
   if(handled(response))return;
   if(!response.ok)throw await failure(response,'The impersonation log could not be loaded');
   const body=await response.json();if(!live.current)return;
   setRows(Array.isArray(body.log)?body.log:[]);setTotal(body.total||0);setErr('');
  }catch(e){if(live.current)setErr(offline(e));}
 },[page,handled]);
 useEffect(()=>{load();},[load]);
 if(err)return <div className="admin-msg error" role="alert">{err}</div>;
 if(rows===null)return <div className="admin-empty" aria-busy="true"><span className="admin-spin" aria-hidden="true"/>Loading…</div>;
 if(!rows.length)return <div className="admin-empty"><h2>No impersonation yet</h2><p>When you open an account as that user from the list, each session is recorded here.</p></div>;
 return <><div className="admin-table-wrap"><table className="admin-table um-table">
  <caption className="idle-sr">Impersonation sessions, newest first</caption>
  <thead><tr><th scope="col">Impersonated user</th><th scope="col">By</th><th scope="col">Realm</th><th scope="col">From IP</th><th scope="col">Started</th><th scope="col">Ended</th></tr></thead>
  <tbody>{rows.map(r=><tr key={r.id}>
   <th scope="row"><div className="admin-user"><span className="um-who"><strong>{show(r.targetName)}</strong></span></div></th>
   <td data-label="By">{show(r.actorName)}</td>
   <td data-label="Realm">{r.targetRealm?'Outsider #'+r.targetRealm:'Home'}</td>
   <td data-label="From IP" className="um-mono">{show(r.ip)}</td>
   <td data-label="Started">{date(r.startedAt)}</td>
   <td data-label="Ended">{r.endedAt?date(r.endedAt):<span className="um-status on">Active</span>}</td>
  </tr>)}</tbody>
 </table></div>
 <Pagination page={page} pageSize={LOG_SIZE} total={total} onPage={setPage} noun="sessions"/></>;
}
