import {useCallback,useEffect,useRef,useState} from 'react';
import {authorizedFetch} from './auth.js';
import Dropdown from './components/Dropdown.jsx';
import MyTags from './components/MyTags.jsx';
import Icon from './components/Icon.jsx';
import ReminderDialog,{blankReminder} from './components/ReminderDialog.jsx';
import LabelBoard from './components/LabelBoard.jsx';
import DateRange from './components/DateRange.jsx';
import {useDateRange} from './date-range.js';
import {CLIENTS_CHANGED,LIST_KINDS,announceClients,announceReminders,crmApi,crmPath,filterLabel,filterOptions,fromDate,lastAnswer,localDate,stageOf,useCrmLists,useCrmNumber,userOptions} from './crm.js';
import './crm.css';

// Board (CRM tab): one column per WhatsApp Business label of the chosen WhatsApp
// number, with the customers carrying it as cards (components/LabelBoard.jsx).
// A card is dragged to another label to move it there, and its label list gives
// it several. The first column, "No label", holds the clients that carry none.
// This screen owns what the cards show about a CRM client (a customer assigned
// to someone): who handles them, the campaign and project they are filed under
// (pickers for admins; for a regular user, pickers limited to what is assigned to
// them), the stage dots, the reminder bulb, and the undo message after a stage
// change. A regular user sees their own clients; an admin everyone's in their
// realm and can narrow the board to one user (themselves included) or a project.
// The old stage columns (New, Interested, Closed, Waste) are gone: the stage is
// the row of dots on a client's card, and the Dashboard still counts by it.
const POLL=30000;
const since=iso=>{
  if(!iso)return '';
  const days=Math.floor((Date.now()-Date.parse(iso))/86400000);
  return days<1?'today':days===1?'yesterday':days<30?days+' days ago':new Date(iso).toLocaleDateString([],{day:'numeric',month:'short',year:'numeric'});
};
export default function Kanban({id,labelledBy,admin,subtabs,onOpenChat}){
  const [user,setUser]=useState('');const[project,setProject]=useState('');const[campaign,setCampaign]=useState('');
  // Only customers whose chat was last active in these dates (this month until changed).
  // The Board's own dates: today until the person picks another range (date-range.js).
  const range=useDateRange('board');
  const number=useCrmNumber(),session=number.value;
  const path=crmPath('/clients',{session,user,project,campaign});
  // Opened again: what it showed last, at once (refreshed right after).
  const [data,setData]=useState(()=>lastAnswer(path));const[error,setError]=useState('');const[search,setSearch]=useState('');
  // The stage change that can be undone.
  const [undo,setUndo]=useState(null);
  const [aliases,setAliases]=useState({});
  // The campaign codes and projects of this realm (the Add Campaign and Add Project tabs).
  const lists=useCrmLists();
  useEffect(()=>{
    authorizedFetch('/api/contact-aliases',{cache:'no-store'}).then(r=>r.ok?r.json():null).then(body=>{if(body?.aliases)setAliases(body.aliases);}).catch(()=>{});
  },[]);
  // The reminder window, opened from a card's bulb, and the note shown once one is saved.
  const [reminder,setReminder]=useState(null);const[saved,setSaved]=useState(null);
  useEffect(()=>{if(!saved)return;const timer=setTimeout(()=>setSaved(null),5000);return ()=>clearTimeout(timer);},[saved]);
  const seq=useRef(0),moving=useRef(0);
  const load=useCallback(async()=>{
    const mine=++seq.current;
    try{
      const body=await crmApi(path);
      // A move that is still saving would be undone on screen by an older answer.
      if(mine!==seq.current||moving.current)return;
      setData(body);setError('');
    }catch(err){
      if(mine!==seq.current)return;
      // The chosen user, project, campaign or number was removed: back to everything.
      if(err.status===400&&(user||project||campaign||session)){setUser('');setProject('');setCampaign('');number.choose('');return;}
      setError(err.message);
    }
  },[path,user,project,campaign,session,number.choose]);
  useEffect(()=>{
    load();
    const poll=setInterval(()=>{if(document.visibilityState==='visible')load();},POLL);
    window.addEventListener(CLIENTS_CHANGED,load);
    return ()=>{clearInterval(poll);window.removeEventListener(CLIENTS_CHANGED,load);};
  },[load]);
  useEffect(()=>{if(!undo)return;const timer=setTimeout(()=>setUndo(null),7000);return ()=>clearTimeout(timer);},[undo]);
  async function move(client,stage,undoing=false){
    if(client.stage===stage)return;
    const before=client.stage;
    const put=(to,at)=>setData(d=>d&&{...d,clients:d.clients.map(c=>c.id===client.id?{...c,stage:to,stageAt:at??c.stageAt}:c)});
    put(stage,new Date().toISOString());setError('');moving.current++;
    setUndo(undoing?null:{client:{...client,stage},from:before,to:stage});
    try{await crmApi('/clients/'+client.id,{method:'PATCH',body:{stage}});announceClients();}
    catch(err){put(before,client.stageAt);setUndo(null);setError(err.message);if(err.status===404)load();}
    finally{moving.current--;}
  }
  // File a client under a campaign code or a project ('' for none).
  async function file(client,kind,value){
    const {field,clientKey,clientLabel}=LIST_KINDS[kind];
    const itemId=value===''?null:Number(value),chosen=lists[kind].find(item=>item.id===itemId);
    const put=(idValue,labelValue)=>setData(d=>d&&{...d,clients:d.clients.map(c=>c.id===client.id?{...c,[clientKey]:idValue,[clientLabel]:labelValue}:c)});
    put(itemId,chosen?.[field]??null);setError('');moving.current++;
    try{await crmApi('/clients/'+client.id,{method:'PATCH',body:{[clientKey]:itemId}});announceClients();}
    catch(err){put(client[clientKey],client[clientLabel]);setError(err.message);if(err.status===404||err.status===422)load();}
    finally{moving.current--;}
    // Filed out of the project the board is narrowed to: it leaves the board.
    if(kind==='projects'&&project)load();
  }
  // The bulb on a card: a new reminder for this client, under its project and campaign.
  const remind=client=>setReminder(blankReminder(localDate(),{phoneNumber:String(client.phoneNumber),clientId:client.id,ownerId:client.userId,fromBoard:true,
    projectId:client.projectId?String(client.projectId):'',campaignId:client.campaignId?String(client.campaignId):''}));
  const nameOf=client=>aliases[String(client.phoneNumber)];
  const digits=search.replace(/\D/g,''),needle=search.trim().toLowerCase();
  // The campaign and project pickers of a client's card.
  const tags=client=><div className="crm-tags">
    {['campaigns','projects'].map(kind=>{const k=LIST_KINDS[kind],value=client[k.clientKey];
      // A regular user picks only among the items assigned to them. A client an admin
      // filed under something not theirs, or with nothing assigned to them, shows fixed.
      if(!admin && (!lists[kind].length || (value && !lists[kind].some(item=>item.id===value))))return <span key={kind} className={'crm-campaign fixed '+kind+(value?' set':'')} title={k.Noun+' (set by an admin)'}>
        <Icon name={k.icon} size={13}/><span className="idle-sr">{k.Noun}: </span><span className="crm-campaign-text">{value?client[k.clientLabel]:k.none}</span></span>;
      return <label key={kind} className={'crm-campaign '+kind+(value?' set':'')} title={k.Noun}>
      <Icon name={k.icon} size={13}/><span className="idle-sr">{k.Noun} for +{client.phoneNumber}</span>
      <select value={value??''} onChange={e=>file(client,kind,e.target.value)}>
        <option value="">{k.none}</option>
        {lists[kind].map(item=><option key={item.id} value={item.id}>{item[k.field]}</option>)}
        {value&&!lists[kind].some(item=>item.id===value)&&<option value={value}>{client[k.clientLabel]}</option>}
      </select></label>;})}
  </div>;
  return <section id={id} role="tabpanel" aria-labelledby={labelledBy} className="admin-panel crm-panel crm-board-panel">
    {/* One compact bar above the board, so the tickets get most of the screen:
        sub-tabs, title and count, the whole pipeline in one slim bar, then the filters.
        It wraps onto more lines only when the window is too narrow. */}
    <header className="crm-topbar">
      {subtabs}
      <div className="crm-topbar-title" title="Drag a card to another label, or use the label list on the card">
        <h1>Board</h1><span>{number.targetLabel?'Labels of '+number.targetLabel:'WhatsApp labels'}</span></div>
      <div className="crm-filters">
        {number.shown&&<Dropdown variant="pill" icon="phone" label="WhatsApp number" value={session} options={number.options} onChange={number.choose}/>}
        {admin&&<Dropdown variant="pill" icon="users" label="Show clients of" value={user} options={userOptions(data?.users)} onChange={setUser}/>}
        {admin&&<Dropdown variant="pill" icon="folder" label="Project" value={project} options={filterOptions('projects',lists.projects)} onChange={setProject}/>}
        <DateRange compact about="customers" scope="board"/>
        <label className="cp-search"><Icon name="search" size={16}/><span className="idle-sr">Search clients</span>
          <input type="search" value={search} placeholder={admin?'Search number, name, user, project or campaign':'Search number, name, project or campaign'} onChange={e=>setSearch(e.target.value)}/></label>
      </div>
    </header>
    {!admin&&<MyTags compact lists={lists} value={{projects:project,campaigns:campaign}} onChange={(kind,id)=>kind==='projects'?setProject(id):setCampaign(id)}/>}
    {error&&<div className="admin-msg error" role="alert">{error}</div>}
    <LabelBoard session={number.target} canChoose={number.shown} numberLabel={number.targetLabel} admin={admin} clients={data?.clients} narrowed={!!(user||project||campaign)}
      needle={needle} digits={digits} aliases={aliases} range={range} onOpenChat={onOpenChat} onRemind={remind} onMove={move} renderTags={tags} onAssigned={load}/>
    {reminder&&<ReminderDialog key={reminder.clientId} draft={reminder} aliases={aliases} admin={admin} lists={lists}
      onClose={()=>setReminder(null)} onClientChanged={load}
      onSaved={r=>{setReminder(null);setSaved(r);announceReminders();}}/>}
    {saved&&!undo&&<div className="crm-toast" role="status">
      <Icon name="bulb" size={16}/>
      <span>Reminder set for <strong>{fromDate(saved.dueDate).toLocaleDateString([],{weekday:'short',day:'numeric',month:'short'})}{saved.dueTime?' '+saved.dueTime:''}</strong></span>
      <button type="button" className="crm-toast-close" aria-label="Dismiss" onClick={()=>setSaved(null)}><Icon name="close" size={14}/></button>
    </div>}
    {undo&&<div className="crm-toast" role="status">
      <i className="crm-dot" style={{background:stageOf(undo.to).color}}/>
      <span><strong>{nameOf(undo.client)||'+'+undo.client.phoneNumber}</strong> moved to {stageOf(undo.to).label}</span>
      <button type="button" onClick={()=>move(undo.client,undo.from,true)}>Undo</button>
      <button type="button" className="crm-toast-close" aria-label="Dismiss" onClick={()=>setUndo(null)}><Icon name="close" size={14}/></button>
    </div>}
  </section>;
}
