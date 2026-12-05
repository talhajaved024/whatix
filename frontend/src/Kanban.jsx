import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {authorizedFetch} from './auth.js';
import Dropdown from './components/Dropdown.jsx';
import MyTags from './components/MyTags.jsx';
import Icon from './components/Icon.jsx';
import ReminderDialog,{blankReminder} from './components/ReminderDialog.jsx';
import {LIST_KINDS,STAGES,announceReminders,crmApi,crmPath,filterLabel,filterOptions,fromDate,lastAnswer,localDate,percent,stageOf,useCrmLists,useCrmNumber,userOptions} from './crm.js';
import './crm.css';

// Board (CRM tab): every assigned client is a card in the column of its stage.
// Drag a card to another column, or press one of the four stage dots on the
// card (touch and keyboard). A move can be undone from the message that
// follows it. A regular user moves their own clients; an admin sees everyone's
// in their realm, can narrow the board to one user, and can move any card.
// Cards show the user's own name for a client when they have set one.
// Each card is filed under a project and a campaign: pickers for admins; for a
// regular user, pickers limited to the campaigns and projects assigned to them
// (fixed labels when the client is under something not theirs), and its
// bulb button opens the reminder window with that client already chosen.
// The board can be narrowed to one project, and to one WhatsApp number (the
// number lookup; it starts on the number open in the chat).
const POLL=30000,SHOWN=60;
const since=iso=>{
  if(!iso)return '';
  const days=Math.floor((Date.now()-Date.parse(iso))/86400000);
  return days<1?'today':days===1?'yesterday':days<30?days+' days ago':new Date(iso).toLocaleDateString([],{day:'numeric',month:'short',year:'numeric'});
};
export default function Kanban({id,labelledBy,admin,subtabs,onOpenChat}){
  const [user,setUser]=useState('');const[project,setProject]=useState('');const[campaign,setCampaign]=useState('');
  const number=useCrmNumber(),session=number.value;
  const path=crmPath('/clients',{session,user,project,campaign});
  // Opened again: what it showed last, at once (refreshed right after).
  const [data,setData]=useState(()=>lastAnswer(path));const[error,setError]=useState('');const[search,setSearch]=useState('');
  const [dragging,setDragging]=useState(null);const[over,setOver]=useState(null);
  const [more,setMore]=useState({});
  // The card that just changed column (it pops in), and the move that can be undone.
  const [landed,setLanded]=useState(null);const[undo,setUndo]=useState(null);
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
    return ()=>clearInterval(poll);
  },[load]);
  useEffect(()=>{if(!landed)return;const timer=setTimeout(()=>setLanded(null),700);return ()=>clearTimeout(timer);},[landed]);
  useEffect(()=>{if(!undo)return;const timer=setTimeout(()=>setUndo(null),7000);return ()=>clearTimeout(timer);},[undo]);
  async function move(client,stage,undoing=false){
    if(client.stage===stage)return;
    const before=client.stage;
    const put=(to,at)=>setData(d=>d&&{...d,clients:d.clients.map(c=>c.id===client.id?{...c,stage:to,stageAt:at??c.stageAt}:c)});
    put(stage,new Date().toISOString());setError('');setLanded(client.id);moving.current++;
    setUndo(undoing?null:{client:{...client,stage},from:before,to:stage});
    try{await crmApi('/clients/'+client.id,{method:'PATCH',body:{stage}});}
    catch(err){put(before,client.stageAt);setUndo(null);setError(err.message);if(err.status===404)load();}
    finally{moving.current--;}
  }
  // File a client under a campaign code or a project ('' for none).
  async function file(client,kind,value){
    const {field,clientKey,clientLabel}=LIST_KINDS[kind];
    const itemId=value===''?null:Number(value),chosen=lists[kind].find(item=>item.id===itemId);
    const put=(idValue,labelValue)=>setData(d=>d&&{...d,clients:d.clients.map(c=>c.id===client.id?{...c,[clientKey]:idValue,[clientLabel]:labelValue}:c)});
    put(itemId,chosen?.[field]??null);setError('');moving.current++;
    try{await crmApi('/clients/'+client.id,{method:'PATCH',body:{[clientKey]:itemId}});}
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
  const columns=useMemo(()=>{
    const map=Object.fromEntries(STAGES.map(stage=>[stage.key,[]]));
    for(const client of data?.clients??[]){
      if(needle&&!((digits&&String(client.phoneNumber).includes(digits))||[client.name,client.username,client.campaignCode,client.projectName,aliases[String(client.phoneNumber)]].some(v=>String(v??'').toLowerCase().includes(needle))))continue;
      map[client.stage]?.push(client);
    }
    return map;
  },[data,needle,digits,aliases]);
  const total=data?.clients.length??0;
  const counts=useMemo(()=>Object.fromEntries(STAGES.map(stage=>[stage.key,(data?.clients??[]).filter(c=>c.stage===stage.key).length])),[data]);
  return <section id={id} role="tabpanel" aria-labelledby={labelledBy} className="admin-panel crm-panel crm-board-panel">
    {/* One compact bar above the board, so the tickets get most of the screen:
        sub-tabs, title and count, the whole pipeline in one slim bar, then the filters.
        It wraps onto more lines only when the window is too narrow. */}
    <header className="crm-topbar">
      {subtabs}
      <div className="crm-topbar-title" title="Drag a card to another column, or press a stage dot on it">
        <h1>Board</h1><span>{!data?'Loading…':total+' client'+(total===1?'':'s')+(project?' in '+filterLabel('projects',lists.projects,project):'')}</span></div>
      {data&&total>0&&<div className="crm-mini-pipeline" role="img" aria-label={'Pipeline: '+STAGES.map(s=>counts[s.key]+' '+s.label).join(', ')}>
        <div className="crm-pipeline-bar">{STAGES.map(stage=>counts[stage.key]>0&&<span key={stage.key} style={{flexGrow:counts[stage.key],background:stage.color}} title={stage.label+': '+counts[stage.key]+' ('+percent(counts[stage.key],total)+'%)'}/>)}</div>
        <ul aria-hidden="true">{STAGES.map(stage=><li key={stage.key}><i className="crm-dot" style={{background:stage.color}}/>{stage.label}<strong>{counts[stage.key]}</strong></li>)}</ul>
      </div>}
      <div className="crm-filters">
        {number.shown&&<Dropdown variant="pill" icon="phone" label="WhatsApp number" value={session} options={number.options} onChange={number.choose}/>}
        {admin&&<Dropdown variant="pill" icon="users" label="Show clients of" value={user} options={userOptions(data?.users)} onChange={setUser}/>}
        {admin&&<Dropdown variant="pill" icon="folder" label="Project" value={project} options={filterOptions('projects',lists.projects)} onChange={setProject}/>}
        <label className="cp-search"><Icon name="search" size={16}/><span className="idle-sr">Search clients</span>
          <input type="search" value={search} placeholder={admin?'Search number, name, user, project or campaign':'Search number, name, project or campaign'} onChange={e=>setSearch(e.target.value)}/></label>
      </div>
    </header>
    {!admin&&<MyTags compact lists={lists} value={{projects:project,campaigns:campaign}} onChange={(kind,id)=>kind==='projects'?setProject(id):setCampaign(id)}/>}
    {error&&<div className="admin-msg error" role="alert">{error}</div>}
    {!data?<div className="admin-empty" aria-busy="true"><span className="admin-spin" aria-hidden="true"/>Loading…</div>
    :!total&&(project||campaign)?<div className="admin-empty"><h2>No clients here</h2><p>No client is filed under this {project&&campaign?'project and campaign':project?'project':'campaign'}. File clients under it with the pickers on their cards, or choose another.</p></div>
    :!total&&session?<div className="admin-empty"><h2>No clients on {number.label}</h2><p>No client is assigned on this WhatsApp number{user?' to this user':''}. Choose another number, or All numbers.</p></div>
    :!total?<div className="admin-empty"><h2>No clients yet</h2><p>{admin?'Assign customers to users on the Assign Contacts tab or from the chat list. Each one appears here as a card.':'Customers an admin assigns to you appear here as cards.'}</p></div>
    :<>
    <div className={'crm-board'+(dragging?' is-dragging':'')}>
      {STAGES.map(stage=>{
        const cards=columns[stage.key],limit=more[stage.key]??SHOWN;
        const target=dragging&&dragging.stage!==stage.key;
        return <section key={stage.key} className={'crm-column'+(target?' target':'')+(target&&over===stage.key?' over':'')} style={{'--stage':stage.color}} aria-label={stage.label+', '+cards.length+' clients'}
          onDragOver={e=>{if(dragging){e.preventDefault();e.dataTransfer.dropEffect='move';if(over!==stage.key)setOver(stage.key);}}}
          onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget))setOver(null);}}
          onDrop={e=>{e.preventDefault();const card=dragging;setDragging(null);setOver(null);if(card)move(card,stage.key);}}>
          <header className="crm-column-head">
            <span className="crm-column-mark" aria-hidden="true"/><h2 title={stage.hint}>{stage.label}<em>{percent(counts[stage.key],total)}%</em></h2><span className="crm-count">{cards.length}</span>
            <small>{stage.hint}</small>
            <span className="crm-column-share" aria-hidden="true"><i style={{width:percent(counts[stage.key],total)+'%'}}/></span>
          </header>
          <div className="crm-cards">
            {target&&<div className="crm-drop" aria-hidden="true"><Icon name="plus" size={15}/>Move to {stage.label}</div>}
            {cards.slice(0,limit).map(client=>{
              const name=nameOf(client);
              return <article key={client.id} className={'crm-client'+(dragging?.id===client.id?' dragging':'')+(landed===client.id?' landed':'')} draggable
              onDragStart={e=>{e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain','+'+client.phoneNumber);setDragging(client);}}
              onDragEnd={()=>{setDragging(null);setOver(null);}}>
              <div className="crm-client-top">
                <span className="crm-avatar" aria-hidden="true">{name?name.slice(0,1).toUpperCase():<Icon name="person" size={16}/>}</span>
                <div className="crm-client-id"><strong>{name||'+'+client.phoneNumber}</strong>{name&&<small>+{client.phoneNumber}</small>}</div>
                <div className="crm-client-tools">
                  {onOpenChat&&<button type="button" className="crm-chat" title="Open chat" aria-label={'Open chat with +'+client.phoneNumber} onClick={()=>onOpenChat(client)}><Icon name="chat" size={16}/></button>}
                  <button type="button" className="crm-chat crm-bulb" title="Reminders for this client" aria-label={'Reminder for +'+client.phoneNumber} onClick={()=>remind(client)}><Icon name="bulb" size={16}/></button>
                </div>
              </div>
              <p className="crm-client-meta">{admin&&<span title="Assigned to"><Icon name="person" size={13}/>{client.name||client.username}</span>}
                <span title="On WhatsApp number"><Icon name="phone" size={13}/>+{client.campaignPhone}</span>
                {client.followUps>0&&<span className="crm-fu-badge" title="Follow-ups with this client"><Icon name="check" size={12}/>{client.followUps} follow-up{client.followUps===1?'':'s'}</span>}</p>
              <div className="crm-tags">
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
              </div>
              <div className="crm-client-foot">
                <small>{client.stageAt?stage.label+' since '+since(client.stageAt):'Assigned '+since(client.assignedAt)}</small>
                <div className="crm-steps" role="group" aria-label={'Stage of +'+client.phoneNumber}>
                  {STAGES.map(s=><button key={s.key} type="button" aria-pressed={client.stage===s.key} title={client.stage===s.key?s.label:'Move to '+s.label}
                    aria-label={(client.stage===s.key?'Stage: ':'Move to ')+s.label} style={{'--step':s.color}} onClick={()=>move(client,s.key)}/>)}
                </div>
              </div>
            </article>;})}
            {!cards.length&&!target&&<p className="crm-column-empty"><Icon name="contacts" size={22}/>{needle?'No match here':'Nothing here yet. Drag a client in.'}</p>}
            {cards.length>limit&&<button type="button" className="crm-more" onClick={()=>setMore(m=>({...m,[stage.key]:limit+SHOWN}))}>Show {Math.min(SHOWN,cards.length-limit)} more of {cards.length}</button>}
          </div>
        </section>;
      })}
    </div></>}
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
