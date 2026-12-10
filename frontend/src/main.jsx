import './perf.js';
import React, {Component,Suspense,useCallback,useEffect,useMemo,useState} from 'react';
import {createRoot} from 'react-dom/client';
import NewerBuild from './NewerBuild.jsx';
import {useInboxAvailability} from './inbox-availability.js';
import {useTeamChat} from './team-chat.js';
import AccountBell from './components/AccountBell.jsx';
import TeamChatDock from './components/TeamChat.jsx';
import CustomerChats from './components/CustomerChats.jsx';
import {openCustomerChat} from './customer-chats.js';
import MobileTabs from './MobileTabs.jsx';
import Icon from './components/Icon.jsx';
import AccountMenu from './components/AccountMenu.jsx';
import NumberHealthBanner from './components/NumberHealthBanner.jsx';
import SubscriptionNotice from './components/SubscriptionNotice.jsx';
import {AddNumber,InboxSwitcher} from './AddNumber.jsx';
import {PRIMARY,SESSION,campaignToResume,forgetResume,openChatIn,openInbox,secondary,useInboxSession} from './inbox.js';
import {OPEN_REMINDER} from './crm.js';
import {OPEN_TASK} from './tasks.js';
import {OPEN_SUBSCRIPTION} from './subscription-alerts.js';
import App from './App.jsx';
import Login from './Login.jsx';
import IdleGuard from './IdleGuard.jsx';
import PasswordSetup from './PasswordSetup.jsx';
import {useMyCampaigns} from './campaign-directory.js';
import {lazyComponent,whenIdle} from './lazy.js';
import {smoothly} from './transitions.js';
// Admin screens download on demand, so regular users (and slow laptops) load
// only the chat. Admins fetch them in the background right after signing in.
const Users=lazyComponent(()=>import('./Users.jsx'));
const Register=lazyComponent(()=>import('./Register.jsx'));
const AssignedNumbers=lazyComponent(()=>import('./AssignedNumbers.jsx'));
const AssignCampaigns=lazyComponent(()=>import('./AssignCampaigns.jsx'));
const OfflineRequirements=lazyComponent(()=>import('./OfflineRequirements.jsx'));
// Client progress and reminders, for everyone (crm.js).
const Dashboard=lazyComponent(()=>import('./Dashboard.jsx'));
const Kanban=lazyComponent(()=>import('./Kanban.jsx'));
const Calendar=lazyComponent(()=>import('./Calendar.jsx'));
const Campaigns=lazyComponent(()=>import('./Campaigns.jsx'));
// Tasks an admin gives to regular users (tasks.js).
const Tasks=lazyComponent(()=>import('./Tasks.jsx'));
// Subscriptions of the Outsiders (Super Admin only; subscriptions.js). Fetched when opened.
const Subscriptions=lazyComponent(()=>import('./Subscriptions.jsx'));
// The realm owner's own subscription (an Outsider's main account, not a realm of our own).
const MySubscription=lazyComponent(()=>import('./MySubscription.jsx'));
const MY_SUBSCRIPTION=['my-subscription','Subscription','calendar'];
const adminScreens=[Users,Register,AssignedNumbers,AssignCampaigns,OfflineRequirements];
// Everyone's screens besides Chat: fetched in the background too, so switching to one never shows "Loading…" for its code.
const sharedScreens=[Dashboard,Kanban,Calendar,Tasks];
function PanelLoading(){
 return <section className="admin-panel"><div className="admin-empty" role="status"><span className="admin-spin" aria-hidden="true"/>Loading…</div></section>;
}
import {currentUser,initializeSession,onAuthChange,logout,takeAccountSwitch,isImpersonating,impersonationActor,impersonationEnded,stopImpersonation} from './auth.js';
import './styles.css';
// A render error would otherwise unmount everything and leave only the page background.
class Boundary extends Component{
 state={error:null};
 static getDerivedStateFromError(error){return {error};}
 componentDidCatch(error,info){console.error('[Whatix!] render failed in',this.props.name,error,info?.componentStack);}
 render(){const {error}=this.state;if(!error)return this.props.children;if(this.props.quiet)return null;
  return <div className="app-crash" role="alert"><h1>Something went wrong</h1><p>The {this.props.name} could not be displayed.</p>
   <pre>{String(error?.stack||error).split('\n').slice(0,6).join('\n')}</pre><button type="button" onClick={()=>location.reload()}>Reload</button></div>;}
}
const OFFLINE='offline-requirements';
// [id, label, icon]
const TABS=[['chat','Chat','chat'],['dashboard','Dashboard','chart'],['crm','CRM','board'],['tasks','Tasks','tasks'],['users','Users','users'],['register','Register user','userPlus'],['campaigns','Assign WA Num','campaign'],
 ['assigned','Assign Contacts','contacts'],[OFFLINE,'Whatix AI','clipboard'],['numbers','Add Number','phone'],['subscriptions','Subscriptions','calendar']];
// On a phone these get their own bottom-bar button; the rest open from "More".
const PHONE_TABS=['chat','users','campaigns','assigned'];
// Regular users: the chat, their own clients and reminders, and their tasks.
const USER_TAB_IDS=['chat','dashboard','crm','tasks'];
// The CRM tab holds the board and the calendar as sub-tabs, and for admins and
// the Super Admin two more, Add Campaign and Add Project, where they enter the
// campaign codes and projects of their realm (one screen, Campaigns.jsx, `kind`).
const CRM_VIEWS=[['board','Board','board'],['calendar','Calendar','calendar'],['campaigns','Add Campaign','tag'],['projects','Add Project','folder']];
const ADMIN_CRM_VIEWS=['campaigns','projects'];
const USER_TABS=TABS.filter(([id])=>USER_TAB_IDS.includes(id));
// Add Number (pairing, logging out and deleting WhatsApp numbers) is the Super
// Admin's alone; the server refuses it to everyone else.
const SUPER_TABS=['numbers','subscriptions'];
const ADMIN_TABS=TABS.filter(([id])=>!SUPER_TABS.includes(id));
function Tabs({tabs:TABS,tab,onChange}){
 // Roving tabindex + arrow keys, per the ARIA tabs pattern.
 const keys=e=>{const i=TABS.findIndex(([id])=>id===tab),d=e.key==='ArrowRight'?1:e.key==='ArrowLeft'?-1:0;if(!d)return;
  e.preventDefault();const next=TABS[(i+d+TABS.length)%TABS.length][0];onChange(next);document.getElementById('tab-'+next)?.focus();};
 // On a phone the tab row scrolls sideways; keep the selected tab in view.
 useEffect(()=>{document.getElementById('tab-'+tab)?.scrollIntoView({block:'nearest',inline:'nearest'});},[tab]);
 return <nav className="mast-tabs" role="tablist" aria-label="Workspace" onKeyDown={keys}>
  {TABS.map(([id,label,icon])=><button key={id} id={'tab-'+id} type="button" role="tab" title={label} aria-selected={tab===id} aria-controls={'panel-'+id} tabIndex={tab===id?0:-1} onClick={()=>onChange(id)}><Icon name={icon} size={15}/><span>{label}</span></button>)}
 </nav>;
}
function Workspace({user,admin,superUser,impersonating,nav,tab,panel,onLogout,onShowChat,onOpenFullChat}){
 // The open inbox; switching changes it in place (no page reload).
 const session=useInboxSession();
 const availability=useInboxAvailability(user.username,session);
 // Team chat runs over a cookie-authenticated WebSocket, so it cannot act as the
 // impersonated user: it stays off in an impersonation tab.
 const teamChat=useTeamChat(!impersonating);
 const dashboard=superUser && tab==='numbers';
 const [sending,setSending]=useState(false);
 // Only the Super Admin holds every number of his own. Everyone else works in the
 // numbers given to them: a regular user in those assigned, an admin or Outsider in
 // those the Super Admin allotted, a Sub-Admin in those their Outsider allotted.
 // Open the first one when this inbox is not theirs.
 const limited=!superUser;
 const mine=useMyCampaigns(limited);
 const assigned=mine?.sessions;
 const elsewhere=limited && assigned && !assigned.some(row=>row.name===session);
 // Opening the app returns to the campaign this user last chose: once per tab,
 // and only when the app opens. Later switches never move this tab again.
 const [last,setLast]=useState(()=>admin?null:campaignToResume(user.username));
 const resume=!admin && assigned && !secondary && last && last!==session && assigned.some(row=>row.name===last);
 useEffect(()=>{
  if(!assigned)return;
  if(last)setLast(null);
  if(resume)openInbox(last,mine.defaultSession);
  else if(elsewhere && assigned.length)openInbox(assigned[0].name,mine.defaultSession);
 },[resume,elsewhere,assigned,last,mine?.defaultSession]);
 // Once an inbox has opened, switching keeps the chat view on screen: the next
 // inbox's view (a fresh one, keyed by inbox) appears at once and opens its
 // saved history as soon as the server confirms which account it is.
 const ready=!!availability?.account;
 const [opened,setOpened]=useState(false);
 useEffect(()=>{
  if(!ready || opened)return;
  setOpened(true);
  // The panel's entrance animation plays on the first open only, not on every switch.
  const timer=setTimeout(()=>{document.documentElement.dataset.inboxOpened='';},700);
  return ()=>clearTimeout(timer);
 },[ready,opened]);
 const showApp=!elsewhere && !resume && (ready || (opened && availability===undefined));
 const switching=resume || (elsewhere && assigned.length>0);
 const waiting=switching ? {icon:'campaign',title:'Opening your WhatsApp number…',busy:true}
  : elsewhere ? {icon:'campaign',title:'No WhatsApp number yet',text:admin
     ?(user.realm>0 && !user.realmOwner?'Your admin':'The Super Admin')+' hasn’t allotted you a WhatsApp number. Your chats will appear here as soon as one is allotted. This page updates on its own.'
     :'An admin hasn’t assigned you a WhatsApp number. Your customers’ chats will appear here as soon as one is assigned. This page updates on its own.'}
  : availability ? {icon:'phone',title:'WhatsApp number unavailable',text:'Checking for reconnection…'+(admin?' ('+session+')':''),busy:true}
  : {icon:'phone',title:'Checking WhatsApp inbox…',busy:true};
 return <>
   {showApp
    ? <App key={session} account={availability?.account} username={user.username} fullName={user.name} role={user.role} onLogout={onLogout}
        nav={nav} teamChat={teamChat} onShowChat={onShowChat} onSendingChange={setSending} panel={dashboard || panel}/>
    : <><header className="mast"><div className="brand"><img className="logo" src="/whatix.svg" alt=""/>Whatix!</div>
        {nav}<div className="mast-end"><AccountBell teamChat={impersonating?null:teamChat} superUser={superUser && !impersonating}/><button type="button" className="auth-logout" onClick={onLogout}>Log out</button><AccountMenu name={user.name||user.username}/></div></header>
        {!(dashboard || panel) && <section id="panel-chat" className="inbox-empty">
          {!elsewhere && !resume && <InboxSwitcher admin={admin} username={user.username}/>}
          <div className="inbox-status" role="status">
            <span className={'inbox-status-icon'+(waiting.busy?' busy':'')} aria-hidden="true"><Icon name={waiting.icon} size={30}/></span>
            <h2>{waiting.title}</h2>{waiting.text && <p>{waiting.text}</p>}
          </div>
        </section>}
        {typeof panel==='function'?panel(undefined,true):panel}</>}
   {dashboard && <AddNumber sending={Boolean(availability?.account && sending)}/>}
   {/* Customer chat pop-ups dock beside team chat; in an impersonation tab (no team chat) they dock alone. */}
   {impersonating ? <div className="tc-dock tc-dock-solo"><Boundary name="customer chat windows" quiet><CustomerChats admin={admin} onOpenFull={onOpenFullChat}/></Boundary></div>
    : <TeamChatDock chat={teamChat}><Boundary name="customer chat windows" quiet><CustomerChats admin={admin} onOpenFull={onOpenFullChat}/></Boundary></TeamChatDock>}
 </>;
}
// The bar shown only in an impersonation tab, to the Super Admin who opened it.
// The impersonated user never sees it; it is not sent to their session.
function ImpersonationBar({user,actor}){
 const [leaving,setLeaving]=useState(false);
 return <div className="impersonation-bar" role="alert">
  <Icon name="eye" size={16}/>
  <span>Viewing as <strong>{user.name||user.username}</strong> <small>@{user.username}</small> — an impersonation session{actor?<> opened by <strong>{actor}</strong></>:null}. Actions you take here are recorded as this user.</span>
  <button type="button" disabled={leaving} onClick={()=>{setLeaving(true);stopImpersonation();}}>{leaving?'Stopping…':'Stop'}</button>
 </div>;
}
function AuthGate(){
 const [state,setState]=useState('loading');
 const [user,setUser]=useState(currentUser);
 const [tab,setTab]=useState('chat');
 const [logoutError,setLogoutError]=useState('');
 const [switchedTo,setSwitchedTo]=useState(takeAccountSwitch);
 // The note sits over the top of the screen (filters, toolbars), so it also goes by itself once read.
 useEffect(()=>{if(!switchedTo)return;const timer=setTimeout(()=>setSwitchedTo(null),15000);return ()=>clearTimeout(timer);},[switchedTo]);
 useEffect(()=>{
  const apply=ok=>{setUser(currentUser());setState(ok?'authenticated':'guest');};
  const unsubscribe=onAuthChange(apply);initializeSession().then(apply);return unsubscribe;
 },[]);
 const superUser=user?.role==='super_user';
 const admin=superUser||user?.role==='admin';
 // An Outsider owns a realm: their own users, Sub-Admins and WhatsApp numbers, apart from
 // everyone else's. The owner of a realm (the Super Admin for his own) registers its admins.
 const realmOwner=!!user?.realmOwner;
 const roleTabs=superUser?TABS:admin?ADMIN_TABS:USER_TABS;
 const subscriptionTab=!!user?.subscriptionTab;
 const tabs=useMemo(()=>subscriptionTab?[...roleTabs,MY_SUBSCRIPTION]:roleTabs,[roleTabs,subscriptionTab]);
 // Warm the other screens while the browser is idle, one at a time: everyone's
 // first, then (for admins) the admin screens.
 useEffect(()=>{
  // Not on a data-saving connection or a very small device: each screen then loads when first opened.
  if(navigator.connection?.saveData || (navigator.deviceMemory||8)<=2)return;
  let cancel=()=>{};const queue=admin?[...sharedScreens,Campaigns,...adminScreens]:[...sharedScreens];
  const next=()=>{const screen=queue.shift();if(!screen)return;screen.preload();cancel=whenIdle(next);};
  cancel=whenIdle(next,8000);
  return ()=>cancel();
 },[admin]);
 // A reminder opened from the notification bell: the Calendar tab opens on it.
 const [reminderFocus,setReminderFocus]=useState(null);
 const [crmView,setCrmView]=useState('board');
 // A task opened from the notification bell: the Tasks tab opens on it.
 const [taskFocus,setTaskFocus]=useState(null);
 // An Outsider opened from the Super Admin's bell: the Subscriptions tab opens on them.
 const [subscriptionFocus,setSubscriptionFocus]=useState(null);
 const selectTab=useCallback(next=>{
  if(!admin && !USER_TAB_IDS.includes(next))next='chat';
  if(SUPER_TABS.includes(next) && !superUser)next='chat';
  // Whatix AI requirements start from the main inbox for the Super Admin, who always
  // holds it. Everyone else stays in a number of their own (opening a customer below
  // switches to the number that received the requirement).
  if(next===OFFLINE && secondary && superUser)openInbox(null);
  const url=new URL(window.location.href);
  if(next===OFFLINE || url.hash==='#'+OFFLINE){
   url.hash=next===OFFLINE?OFFLINE:'';
   window.history.replaceState(window.history.state,'',url);
  }
  setTab(next);
 },[admin,superUser]);
 useEffect(()=>{
  if(state!=='authenticated')return;
  const readLocation=()=>selectTab(location.hash==='#'+OFFLINE?OFFLINE:'chat');
  readLocation();
  window.addEventListener('hashchange',readLocation);
  return ()=>window.removeEventListener('hashchange',readLocation);
 },[user?.username,state,selectTab]);
 const toChat=useCallback(()=>selectTab('chat'),[selectTab]);
 // A tab chosen by the user: switched as one fluid motion (transitions.js).
 const changeTab=useCallback(next=>{if(next!==tab)smoothly(()=>selectTab(next));},[selectTab,tab]);
 useEffect(()=>{
  const show=event=>{setReminderFocus({...event.detail});setCrmView('calendar');selectTab('crm');};
  const showTask=event=>{setTaskFocus({...event.detail});selectTab('tasks');};
  const showSubscription=event=>{setSubscriptionFocus({...event.detail});selectTab('subscriptions');};
  window.addEventListener(OPEN_REMINDER,show);window.addEventListener(OPEN_TASK,showTask);window.addEventListener(OPEN_SUBSCRIPTION,showSubscription);
  return ()=>{window.removeEventListener(OPEN_REMINDER,show);window.removeEventListener(OPEN_TASK,showTask);window.removeEventListener(OPEN_SUBSCRIPTION,showSubscription);};
 },[selectTab]);
 // A chat button outside the Chat tab (CRM board, Calendar, Whatix AI) opens the
 // customer in a pop-up chat window on the WhatsApp number the customer belongs to,
 // so the screen it was pressed on stays (customer-chats.js).
 const clientChat=client=>openCustomerChat(client.session||SESSION,client.phoneNumber);
 // The pop-up's "Open in the Chat tab": the full chat, in that number's inbox.
 const openFullChat=useCallback((session,number)=>{openChatIn(session===PRIMARY?null:session,number);toChat();},[toChat]);
 const impersonating=isImpersonating();
 if(state==='loading')return <div className="auth-loading" role="status">Checking session…</div>;
 // An impersonation tab never falls back to the sign-in page: it would try to
 // sign in as the Super Admin via their cookies. It shows an ended notice instead.
 if(state==='guest'){
  if(impersonating||impersonationEnded())return <div className="impersonation-ended" role="status">
   <span className="inbox-status-icon" aria-hidden="true"><Icon name="eye" size={30}/></span>
   <h1>Impersonation session ended</h1>
   <p>This view has closed. You can close this tab and return to your own session.</p>
   <button type="button" onClick={()=>window.close()}>Close tab</button></div>;
  return <Boundary name="sign-in page"><Login/></Boundary>;
 }
 async function signOut(){
   setLogoutError('');
   forgetResume(user?.username);
   try{await logout();}catch{setLogoutError('Could not log out. Check your connection and try again.');}
 }
 // An admin set this password (new account or reset): nothing else opens until the
 // user chooses their own. The server enforces the same rule on every request.
 if(user?.mustChangePassword)return <><Boundary name="idle warning" quiet><IdleGuard/></Boundary>
  {logoutError && <div className="app-alert" role="alert">{logoutError}</div>}
  <Boundary name="password setup"><PasswordSetup name={user.name||user.username} onSignOut={signOut}/></Boundary></>;
 let panel=null;
 if(tab==='dashboard')panel=<Boundary key="dashboard" name="dashboard"><Suspense fallback={<PanelLoading/>}><Dashboard id="panel-dashboard" labelledBy="tab-dashboard" admin={admin} superUser={superUser}/></Suspense></Boundary>;
 const crmTabs=<div className="um-scope crm-subtabs" role="tablist" aria-label="CRM views">
  {CRM_VIEWS.filter(([key])=>admin||!ADMIN_CRM_VIEWS.includes(key)).map(([key,label,icon])=><button key={key} type="button" role="tab" title={label} aria-selected={crmView===key} onClick={()=>{if(key!==crmView)smoothly(()=>{setReminderFocus(null);setCrmView(key);});}}><Icon name={icon} size={15}/><span>{label}</span></button>)}
 </div>;
 if(tab==='crm')panel=<Boundary key={'crm-'+crmView} name={crmView==='board'?'CRM board':crmView==='calendar'?'calendar':crmView}><Suspense fallback={<PanelLoading/>}>
  {admin&&ADMIN_CRM_VIEWS.includes(crmView)?<Campaigns key={crmView} kind={crmView} id="panel-crm" labelledBy="tab-crm" subtabs={crmTabs} onForbidden={()=>setCrmView('board')}/>
   :crmView!=='calendar'
   ?<Kanban id="panel-crm" labelledBy="tab-crm" admin={admin} subtabs={crmTabs} onOpenChat={clientChat}/>
   :<Calendar id="panel-crm" labelledBy="tab-crm" admin={admin} subtabs={crmTabs} focus={reminderFocus} onOpenChat={clientChat}/>}
 </Suspense></Boundary>;
 if(tab==='tasks')panel=<Boundary key="tasks" name="tasks"><Suspense fallback={<PanelLoading/>}><Tasks id="panel-tasks" labelledBy="tab-tasks" admin={admin} focus={taskFocus}/></Suspense></Boundary>;
 if(subscriptionTab&&tab==='my-subscription')panel=<Boundary key="my-subscription" name="subscription"><Suspense fallback={<PanelLoading/>}><MySubscription id="panel-my-subscription" labelledBy="tab-my-subscription"/></Suspense></Boundary>;
 if(superUser&&tab==='subscriptions')panel=<Boundary key="subscriptions" name="subscriptions"><Suspense fallback={<PanelLoading/>}><Subscriptions id="panel-subscriptions" labelledBy="tab-subscriptions" focus={subscriptionFocus}/></Suspense></Boundary>;
 if(admin&&tab==='users')panel=<Boundary key="users" name="user management"><Suspense fallback={<PanelLoading/>}><Users id="panel-users" labelledBy="tab-users" superUser={superUser} realmOwner={realmOwner} signedInUsername={user.username} onForbidden={toChat}/></Suspense></Boundary>;
 if(admin&&tab==='register')panel=<Boundary key="register" name="registration"><Suspense fallback={<PanelLoading/>}><Register id="panel-register" labelledBy="tab-register" superUser={superUser} realmOwner={realmOwner} outsiderRealm={user.realm>0} onForbidden={toChat}/></Suspense></Boundary>;
 if(admin&&tab==='campaigns')panel=<Boundary key="campaigns" name="campaign assignment"><Suspense fallback={<PanelLoading/>}><AssignCampaigns id="panel-campaigns" labelledBy="tab-campaigns" onForbidden={toChat}/></Suspense></Boundary>;
 if(admin&&tab==='assigned')panel=<Boundary key="assigned" name="assigned numbers"><Suspense fallback={<PanelLoading/>}><AssignedNumbers id="panel-assigned" labelledBy="tab-assigned" onForbidden={toChat}/></Suspense></Boundary>;
 if(admin&&tab===OFFLINE)panel=(openChat,sending)=><Boundary key={OFFLINE} name="offline requirements">
  <Suspense fallback={<PanelLoading/>}><OfflineRequirements onForbidden={toChat} sending={sending} onOpenChat={(number,receivedBy)=>{
   // The customer's chat lives in the number that received the requirement (the open one when not recorded).
   openCustomerChat(receivedBy?(receivedBy.main?PRIMARY:receivedBy.session):SESSION,number);
  }}/></Suspense>
 </Boundary>;
 return <><Boundary name="idle warning" quiet><IdleGuard/></Boundary>
  {impersonating && <ImpersonationBar user={user} actor={impersonationActor()}/>}
  {superUser && !impersonating && <Boundary name="number health" quiet><NumberHealthBanner onOpenNumbers={()=>changeTab('numbers')}/></Boundary>}
  {/* An Outsider's realm whose demo or subscription ends within 2 days: told at every sign-in. */}
  {user.subscription && !impersonating && <Boundary name="subscription notice" quiet><SubscriptionNotice user={user}/></Boundary>}
  {logoutError && <div className="app-alert" role="alert">{logoutError}</div>}
  {switchedTo && <div className="app-alert app-notice" role="status"><span>This browser is now signed in as <strong>{switchedTo}</strong>, because that account signed in in another tab. One browser holds one Whatix account at a time. Use a separate browser profile or a private window for a second account.</span>
   <button type="button" aria-label="Dismiss" onClick={()=>setSwitchedTo('')}><Icon name="close" size={16}/></button></div>}
  <Boundary name="chat workspace"><Workspace key={user.username} user={user} admin={admin} superUser={superUser} impersonating={impersonating} tab={tab}
    onLogout={signOut} onShowChat={toChat} onOpenFullChat={openFullChat} nav={<Tabs tabs={tabs} tab={tab} onChange={changeTab}/>} panel={panel}/></Boundary>
  <Boundary name="phone navigation" quiet><MobileTabs tabs={tabs} primary={admin?PHONE_TABS:USER_TAB_IDS} tab={tab} onChange={changeTab}/></Boundary></>;
}
// The newer-version notice sits outside the sign-in gate: it applies to the sign-in page too.
createRoot(document.getElementById('root')).render(<><AuthGate/><Boundary name="newer version" quiet><NewerBuild/></Boundary></>);
