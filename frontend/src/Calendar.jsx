import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import Dropdown from './components/Dropdown.jsx';
import MyTags from './components/MyTags.jsx';
import Icon from './components/Icon.jsx';
import ReminderDialog,{blankReminder,reminderDraft} from './components/ReminderDialog.jsx';
import StageSwitch from './components/StageSwitch.jsx';
import {authorizedFetch} from './auth.js';
import {ACTIONS,REMINDERS_CHANGED,actionLabel,announceReminders,clientFor,crmApi,crmPath,filterLabel,filterOptions,fromDate,lastAnswer,localDate,useCrmLists,useCrmNumber,userOptions} from './crm.js';
import DateRange from './components/DateRange.jsx';
import {useDateRange} from './date-range.js';
import './crm.css';

// Calendar: one month at a time, with each user's reminders as sticky notes on
// their dates. A reminder holds a client number, the client's details, what to
// do (call, message) and a note; when its date comes it appears in the user's
// notification bell, which opens this tab on that note (`focus`).
// A regular user sees their own notes. An admin sees everyone's in their realm
// (read-only for other people's) and can narrow the month to one user. The head
// of the realm (Super Admin at home, an Outsider in theirs) can change anyone's
// there (`editable`). A reminder stays changeable at any time, done or past:
// edit, delete, tick or untick Done, and drag to another day (server: crm.js own).
// Everyone can narrow it to one project or campaign (the reminder's own tags).
// A note about a client also shows that client's board stage, which can be
// switched right there, and how many follow-ups were made with it.
// The month can be narrowed to one WhatsApp number (the number lookup; it starts
// on the number open in the chat): reminders about clients on it, and notes about
// no client, which belong to every number (server: crm.js onNumber).
const WEEKDAYS=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
const monthStart=d=>new Date(d.getFullYear(),d.getMonth(),1);
const addDays=(d,n)=>new Date(d.getFullYear(),d.getMonth(),d.getDate()+n);
// The six weeks shown for a month, starting on a Monday.
function gridDays(month){
  const first=monthStart(month),lead=(first.getDay()+6)%7;
  return Array.from({length:42},(_,i)=>addDays(first,i-lead));
}
const longDate=text=>fromDate(text).toLocaleDateString([],{weekday:'long',day:'numeric',month:'long',year:'numeric'});

export default function Calendar({id,labelledBy,admin,subtabs,focus,onOpenChat}){
  const today=localDate();
  const [month,setMonth]=useState(()=>monthStart(new Date()));
  const [selected,setSelected]=useState(today);
  const [user,setUser]=useState('');
  // Narrow the month to the reminders filed under one project or campaign ('none': under none).
  const [project,setProject]=useState('');const[campaign,setCampaign]=useState('');
  const lists=useCrmLists();
  const number=useCrmNumber(),session=number.value;
  // Opened again: this month as it showed last, at once (refreshed right after).
  const [data,setData]=useState(()=>{const grid=gridDays(monthStart(new Date()));return lastAnswer(crmPath('/reminders',{from:localDate(grid[0]),to:localDate(grid[41]),session}));});const[error,setError]=useState('');
  const [draft,setDraft]=useState(null);
  const [clients,setClients]=useState([]);const[aliases,setAliases]=useState({});
  // The people of /clients: tells whether another person's reminder is an admin's.
  const [people,setPeople]=useState([]);
  const [flash,setFlash]=useState(null);
  const [dragging,setDragging]=useState(null);const[over,setOver]=useState(null);
  // Reminder types switched off in the legend (call, message, other).
  const [hidden,setHidden]=useState(()=>new Set());
  const toggleType=key=>setHidden(set=>{const next=new Set(set);if(!next.delete(key))next.add(key);return next;});
  const seq=useRef(0);
  const days=useMemo(()=>gridDays(month),[month]);
  const load=useCallback(async()=>{
    const mine=++seq.current;
    try{
      const body=await crmApi(crmPath('/reminders',{from:localDate(days[0]),to:localDate(days[41]),session,user,project,campaign}));
      if(mine!==seq.current)return;
      setData(body);setError('');
    }catch(err){
      if(mine!==seq.current)return;
      // The chosen user, project, campaign or number was removed: back to everything.
      if(err.status===400&&(user||project||campaign||session)){setUser('');setProject('');setCampaign('');number.choose('');return;}
      setError(err.message);
    }
  },[days,session,user,project,campaign,number.choose]);
  useEffect(()=>{
    load();
    const poll=setInterval(()=>{if(document.visibilityState==='visible')load();},60000);
    // A reminder was added or changed (here, on the Board, or by an admin about this user's client).
    window.addEventListener(REMINDERS_CHANGED,load);
    return ()=>{clearInterval(poll);window.removeEventListener(REMINDERS_CHANGED,load);};
  },[load]);
  // The clients this person may see: offered in the reminder form, and matched to
  // notes for their board stage and follow-ups. Reread every minute, whenever the
  // form opens, and after a stage changes; the user's own names come with them.
  const formOpen=!!draft;
  const loadClients=useCallback(()=>crmApi('/clients').then(body=>{setClients(body.clients);if(Array.isArray(body.users))setPeople(body.users);}).catch(()=>{}),[]);
  useEffect(()=>{
    loadClients();
    authorizedFetch('/api/contact-aliases',{cache:'no-store'}).then(r=>r.ok?r.json():null).then(body=>{if(body?.aliases)setAliases(body.aliases);}).catch(()=>{});
  },[formOpen,loadClients]);
  useEffect(()=>{
    const poll=setInterval(()=>{if(document.visibilityState==='visible')loadClients();},60000);
    return ()=>clearInterval(poll);
  },[loadClients]);
  // A note's board stage, switched from the note itself.
  const [staging,setStaging]=useState(null);
  async function moveStage(client,stage){
    setStaging(client.id);setError('');
    setClients(list=>list.map(c=>c.id===client.id?{...c,stage}:c));
    try{await crmApi('/clients/'+client.id,{method:'PATCH',body:{stage}});}
    catch(err){setError(err.message);}
    finally{setStaging(null);loadClients();}
  }
  // A new reminder starts under the project and campaign the month is narrowed to.
  const blank=date=>blankReminder(date,{projectId:/^\d+$/.test(project)?project:'',campaignId:/^\d+$/.test(campaign)?campaign:''});
  const nameOf=phone=>aliases[String(phone)];
  // Opened from the bell: show that reminder's month and day, and point at the note.
  useEffect(()=>{
    if(!focus)return;
    setUser('');setProject('');setCampaign('');setMonth(monthStart(fromDate(focus.dueDate)));setSelected(focus.dueDate);setFlash(focus.id);
    const timer=setTimeout(()=>setFlash(null),4000);
    return ()=>clearTimeout(timer);
  },[focus]);
  useEffect(()=>{if(flash&&data)document.getElementById('crm-note-'+flash)?.scrollIntoView({block:'nearest'});},[flash,data]);
  // A highlight set by a move or a click fades by itself.
  useEffect(()=>{if(!flash||focus?.id===flash)return;const timer=setTimeout(()=>setFlash(null),2500);return ()=>clearTimeout(timer);},[flash,focus]);
  // The shared dates (date-range.js). While they are the default (this month) the
  // calendar is not limited, so moving to another month still shows that month.
  // Once dates are chosen, only reminders due inside them are shown and counted,
  // and the month they start in is opened.
  const range=useDateRange();
  const reminders=useMemo(()=>(data?.reminders??[]).filter(r=>!range.custom || ((!range.from || r.dueDate>=range.from) && (!range.to || r.dueDate<=range.to))),[data,range]);
  const rangeFrom=range.custom?range.from:'';
  useEffect(()=>{if(rangeFrom){setMonth(monthStart(fromDate(rangeFrom)));setSelected(rangeFrom);}},[rangeFrom]);
  const byDay=useMemo(()=>{
    const map=new Map();
    for(const r of reminders)if(!hidden.has(r.action))map.set(r.dueDate,[...(map.get(r.dueDate)??[]),r]);
    return map;
  },[reminders,hidden]);
  const changed=()=>{load();announceReminders();};
  async function patch(reminder,body){
    setError('');
    try{await crmApi('/reminders/'+reminder.id,{method:'PATCH',body});changed();}
    catch(err){setError(err.message);load();}
  }
  async function remove(reminder){
    setError('');
    try{await crmApi('/reminders/'+reminder.id,{method:'DELETE'});changed();}
    catch(err){setError(err.message);load();}
  }
  function step(delta){
    const next=new Date(month.getFullYear(),month.getMonth()+delta,1);
    setMonth(next);
    // Keep a day of the shown month selected.
    const now=new Date();
    setSelected(next.getFullYear()===now.getFullYear()&&next.getMonth()===now.getMonth()?today:localDate(next));
  }
  const notes=byDay.get(selected)??[];
  // The reminder form offers the clients on the chosen number (and keeps the one a saved reminder is about).
  const pickable=useMemo(()=>!session?clients:clients.filter(c=>c.session===session||(draft?.phoneNumber&&String(c.phoneNumber)===String(draft.phoneNumber))),[clients,session,draft]);
  // Reminders the signed-in user can change: their own, and for the head of the
  // realm anyone's in it. Done or past makes no difference.
  const canEdit=r=>!!(r.mine||r.editable);
  // The project and campaign of a regular user's reminder come from its client:
  // the head of the realm edits such a reminder without choosing them.
  const writerAdmin=d=>!d?.byOwner||!!people.find(p=>p.id===d.ownerId)?.isAdmin;
  // Reminders the signed-in user can pick up and drop on another day.
  function dropOn(key){
    const moved=dragging;
    setDragging(null);setOver(null);
    if(!moved||moved.dueDate===key)return;
    // Shown on its new day at once; the server's answer follows.
    setData(d=>d&&{...d,reminders:d.reminders.map(r=>r.id===moved.id?{...r,dueDate:key}:r)});
    setSelected(key);setFlash(moved.id);
    patch(moved,{dueDate:key});
  }
  const dragProps=r=>canEdit(r)?{draggable:true,
    onDragStart:e=>{e.stopPropagation();e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',actionLabel(r.action));setDragging(r);},
    onDragEnd:()=>{setDragging(null);setOver(null);}}:{};
  const open=reminders.filter(r=>!r.done);
  const stats={today:open.filter(r=>r.dueDate===today).length,overdue:open.filter(r=>r.dueDate<today).length,
    done:reminders.filter(r=>r.done).length};
  // What comes next after today, for the side panel.
  const upcoming=open.filter(r=>r.dueDate>today&&r.dueDate!==selected&&!hidden.has(r.action)).slice(0,4);
  const shortDate=text=>fromDate(text).toLocaleDateString([],{weekday:'short',day:'numeric',month:'short'});
  const thisMonth=month.getFullYear()===new Date().getFullYear()&&month.getMonth()===new Date().getMonth();
  const shownCount=reminders.filter(r=>!hidden.has(r.action)).length;
  return <section id={id} role="tabpanel" aria-labelledby={labelledBy} className="admin-panel crm-panel crm-calendar-panel">
    {/* One compact bar on top, like the Board, so the month and the notes get the screen. */}
    <header className="crm-topbar">
      {subtabs}
      <div className="crm-topbar-title" title={admin?'Reminders of everyone you manage. Yours can be edited here, done or past.':'Your reminders. On its date, a reminder shows in the notification bell.'}>
        <h1>Calendar</h1><span>{!data?'Loading…':shownCount+' reminder'+(shownCount===1?'':'s')+' in view'}
          {(project||campaign)&&<span className="crm-narrowed"> · {[project&&filterLabel('projects',lists.projects,project),campaign&&filterLabel('campaigns',lists.campaigns,campaign)].filter(Boolean).join(' · ')}</span>}</span></div>
      <div className="crm-filters">
        {number.shown&&<Dropdown variant="pill" icon="phone" label="WhatsApp number" value={session} options={number.options} onChange={number.choose}/>}
        {admin&&<Dropdown variant="pill" icon="users" label="Show reminders of" value={user} options={userOptions(data?.users)} onChange={setUser}/>}
        {admin&&<Dropdown variant="pill" icon="folder" label="Project" value={project} options={filterOptions('projects',lists.projects)} onChange={setProject}/>}
        {admin&&<Dropdown variant="pill" icon="tag" label="Campaign" value={campaign} options={filterOptions('campaigns',lists.campaigns)} onChange={setCampaign}/>}
        <DateRange compact about="reminders"/>
        <button type="button" className="crm-add" onClick={()=>setDraft(blank(selected<today?today:selected))}><Icon name="plus" size={16}/>Add reminder</button>
      </div>
    </header>
    {!admin&&<MyTags compact lists={lists} value={{projects:project,campaigns:campaign}} onChange={(kind,id)=>kind==='projects'?setProject(id):setCampaign(id)}/>}
    {error&&<div className="admin-msg error" role="alert">{error}</div>}
    <div className="crm-calendar">
      <div className="crm-month">
        <div className="crm-month-head">
          <div className="crm-month-nav">
            <button type="button" className="row-icon" aria-label="Previous month" onClick={()=>step(-1)}><span className="crm-prev"><Icon name="chevron" size={17}/></span></button>
            <h2 aria-live="polite">{month.toLocaleDateString([],{month:'long'})} <span>{month.getFullYear()}</span></h2>
            <button type="button" className="row-icon" aria-label="Next month" onClick={()=>step(1)}><span className="crm-next"><Icon name="chevron" size={17}/></span></button>
            <button type="button" className="crm-today" disabled={thisMonth&&selected===today} onClick={()=>{setMonth(monthStart(new Date()));setSelected(today);}}>Today</button>
          </div>
          {/* The legend doubles as a filter: press a type to hide or show it. */}
          <div className="crm-legend-row" role="group" aria-label="Show reminder types" title="Press a type to hide or show it. Drag a reminder to another day to move it.">
            {ACTIONS.map(action=><button key={action.key} type="button" className={'crm-type '+action.key} aria-pressed={!hidden.has(action.key)} onClick={()=>toggleType(action.key)}><i aria-hidden="true"/>{action.label}</button>)}
            {dragging&&<small role="status">Drop it on a day to move it</small>}
          </div>
          <div className="crm-month-stats">
            <span className={stats.today?'due':undefined}><strong>{stats.today}</strong> due today</span>
            <span className={stats.overdue?'late':undefined}><strong>{stats.overdue}</strong> overdue</span>
            <span><strong>{stats.done}</strong> done</span>
          </div>
        </div>
        <div key={month.getTime()} className={'crm-grid'+(dragging?' is-dragging':'')} role="grid" aria-label={month.toLocaleDateString([],{month:'long',year:'numeric'})} aria-busy={!data}>
          {WEEKDAYS.map((day,i)=><span key={day} className={'crm-weekday'+(i>4?' weekend':'')} role="columnheader">{day}</span>)}
          {(days[35].getMonth()===month.getMonth()?days:days.slice(0,35)).map((day,i)=>{
            const key=localDate(day),list=byDay.get(key)??[],left=list.filter(r=>!r.done).length;
            const late=left>0&&key<today;
            return <div key={key} role="gridcell" tabIndex={0} aria-selected={selected===key}
              className={'crm-day'+(day.getMonth()!==month.getMonth()?' other':'')+(i%7>4?' weekend':'')+(key===today?' today':'')+(selected===key?' on':'')+(over===key&&dragging&&dragging.dueDate!==key?' over':'')+(late?' late':'')}
              aria-label={longDate(key)+(list.length?', '+list.length+' reminder'+(list.length===1?'':'s'):'')}
              onClick={()=>setSelected(key)} onDoubleClick={()=>setDraft(blank(key))}
              onKeyDown={e=>{if(e.target!==e.currentTarget)return;if(e.key==='Enter'||e.key===' '){e.preventDefault();setSelected(key);}}}
              onDragOver={e=>{if(dragging){e.preventDefault();e.dataTransfer.dropEffect='move';if(over!==key)setOver(key);}}}
              onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget))setOver(null);}}
              onDrop={e=>{e.preventDefault();dropOn(key);}}>
              <span className="crm-day-top"><span className="crm-day-number">{day.getDate()}</span>
                {left>0&&<span className="crm-day-count" aria-hidden="true">{left}</span>}
                <button type="button" className="crm-day-add" title="Add a reminder on this day" aria-label={'Add a reminder on '+longDate(key)} onClick={e=>{e.stopPropagation();setSelected(key);setDraft(blank(key));}}><Icon name="plus" size={13}/></button></span>
              {list.slice(0,2).map(r=><span key={r.id} className={'crm-chip '+r.action+(r.done?' done':'')+(dragging?.id===r.id?' dragging':'')} {...dragProps(r)}
                title={actionLabel(r.action)+(r.phoneNumber?' '+(nameOf(r.phoneNumber)||'+'+r.phoneNumber):'')+(r.note?' · '+r.note:'')}>
                <i aria-hidden="true"/>{r.dueTime&&<b>{r.dueTime}</b>}{r.phoneNumber?nameOf(r.phoneNumber)||'+'+String(r.phoneNumber).slice(-4):actionLabel(r.action)}</span>)}
              {list.length>2&&<span className="crm-chip more">+{list.length-2} more</span>}
            </div>;
          })}
        </div>
      </div>
      <aside className="crm-day-panel" aria-label={'Reminders on '+longDate(selected)}>
        <div className="crm-day-head">
          <span className="crm-date-badge" aria-hidden="true"><small>{fromDate(selected).toLocaleDateString([],{month:'short'})}</small><strong>{fromDate(selected).getDate()}</strong></span>
          <div><h2>{selected===today?'Today':fromDate(selected).toLocaleDateString([],{weekday:'long'})}</h2><p>{notes.length?notes.length+' reminder'+(notes.length===1?'':'s'):'No reminders'}</p></div>
          <button type="button" className="row-icon" title="Add a reminder on this day" aria-label={'Add a reminder on '+longDate(selected)} onClick={()=>setDraft(blank(selected))}><Icon name="plus" size={17}/></button></div>
        <div className="crm-notes">
          {notes.map((r,i)=>{const client=clientFor(clients,r.phoneNumber,{userId:r.userId});return <article key={r.id} id={'crm-note-'+r.id} className={'crm-note '+r.action+(r.done?' done':'')+(flash===r.id?' flash':'')+(dragging?.id===r.id?' dragging':'')} style={{'--tilt':(i%2?.8:-.8)+'deg','--i':i}} {...dragProps(r)}>
            <header><strong>{actionLabel(r.action)}{r.phoneNumber?' '+(nameOf(r.phoneNumber)||'+'+r.phoneNumber):''}</strong>
              {!r.done&&r.dueDate<today?<em className="crm-late">Overdue</em>:r.dueTime&&<time>{r.dueTime}</time>}</header>
            {r.phoneNumber&&nameOf(r.phoneNumber)&&<p className="crm-note-number">+{r.phoneNumber}</p>}
            {(r.projectName||r.campaignCode||client?.followUps>0)&&<p className="crm-note-tags">
              {r.projectName&&<span className="crm-tag project" title="Project"><Icon name="folder" size={11}/>{r.projectName}</span>}
              {r.campaignCode&&<span className="crm-tag campaign" title="Campaign"><Icon name="tag" size={11}/>{r.campaignCode}</span>}
              {client?.followUps>0&&<span className="crm-tag follow" title="Follow-ups with this client">{client.followUps} follow-up{client.followUps===1?'':'s'}</span>}</p>}
            {r.clientDetails&&<p className="crm-note-client">{r.clientDetails}</p>}
            {r.note&&<p>{r.note}</p>}
            {client&&<div className="crm-note-stage"><small>Board{client.stage==='new'?' · New':''}</small>
              <StageSwitch compact stage={client.stage} busy={staging===client.id} onChange={next=>moveStage(client,next)} label={'Board stage of +'+r.phoneNumber}/></div>}
            {!r.mine&&<small className={'crm-note-owner'+(r.editable?' editable':'')} title={r.editable?'You can change this reminder as the head of the account':undefined}><Icon name="person" size={12}/>{r.shared?'From ':''}{r.name||r.username}{r.shared?' · shared with you':''}</small>}
            <footer>
              {canEdit(r)?<label className="crm-done"><input type="checkbox" checked={r.done} onChange={e=>patch(r,{done:e.target.checked})}/><span className="crm-check" aria-hidden="true"><Icon name="check" size={13}/></span>Done</label>:<span className="crm-done">{r.done?'Done':'Open'}</span>}
              <span className="row-actions">
                {r.phoneNumber&&r.session&&onOpenChat&&<button type="button" className="row-icon" title="Open chat" aria-label={'Open chat with +'+r.phoneNumber} onClick={()=>onOpenChat(r)}><Icon name="chat" size={15}/></button>}
                {canEdit(r)&&<button type="button" className="row-icon" title="Edit" aria-label="Edit reminder" onClick={()=>setDraft(reminderDraft(r))}><Icon name="edit" size={15}/></button>}
                {canEdit(r)&&<button type="button" className="row-icon danger" title="Delete" aria-label="Delete reminder" onClick={()=>remove(r)}><Icon name="trash" size={15}/></button>}
              </span>
            </footer>
          </article>;})}
          {!notes.length&&<button type="button" className="crm-note empty" onClick={()=>setDraft(blank(selected))}><Icon name="plus" size={18}/>Stick a reminder on this day</button>}
          {upcoming.length>0&&<div className="crm-upcoming"><h3>Coming up</h3>
            {upcoming.map(r=><button key={r.id} type="button" className={'crm-upcoming-item '+r.action} onClick={()=>{setMonth(monthStart(fromDate(r.dueDate)));setSelected(r.dueDate);setFlash(r.id);}}>
              <i aria-hidden="true"/><span><strong>{actionLabel(r.action)}{r.phoneNumber?' '+(nameOf(r.phoneNumber)||'+'+r.phoneNumber):''}</strong><small>{shortDate(r.dueDate)}{r.dueTime?' · '+r.dueTime:''}</small></span>
            </button>)}</div>}
        </div>
      </aside>
    </div>
    {draft&&<ReminderDialog key={draft.id??'new'} draft={draft} clients={pickable} aliases={aliases} admin={admin&&writerAdmin(draft)} lists={lists} onClose={()=>setDraft(null)} onClientChanged={loadClients}
      onSaved={saved=>{setDraft(null);setSelected(saved.dueDate);setMonth(monthStart(fromDate(saved.dueDate)));changed();}}/>}
  </section>;
}
