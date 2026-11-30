import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import Dropdown from './components/Dropdown.jsx';
import Icon from './components/Icon.jsx';
import {authorizedFetch} from './auth.js';
import {ACTIONS,actionLabel,announceReminders,crmApi,fromDate,localDate,userOptions} from './crm.js';
import './crm.css';

// Calendar: one month at a time, with each user's reminders as sticky notes on
// their dates. A reminder holds a client number, the client's details, what to
// do (call, message) and a note; when its date comes it appears in the user's
// notification bell, which opens this tab on that note (`focus`).
// A regular user sees their own notes. An admin sees everyone's in their realm
// (read-only for other people's) and can narrow the month to one user.
const WEEKDAYS=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
const monthStart=d=>new Date(d.getFullYear(),d.getMonth(),1);
const addDays=(d,n)=>new Date(d.getFullYear(),d.getMonth(),d.getDate()+n);
// The six weeks shown for a month, starting on a Monday.
function gridDays(month){
  const first=monthStart(month),lead=(first.getDay()+6)%7;
  return Array.from({length:42},(_,i)=>addDays(first,i-lead));
}
const blank=date=>({phoneNumber:'',clientDetails:'',action:'call',note:'',dueDate:date,dueTime:''});
const longDate=text=>fromDate(text).toLocaleDateString([],{weekday:'long',day:'numeric',month:'long',year:'numeric'});

// The client choices for a reminder: the numbers assigned to this user (for an
// admin, the clients they can see), each under the user's own name for it when
// they have set one. A number saved earlier that is no longer assigned stays listed.
function clientOptions(clients,aliases,admin,current){
  const seen=new Set(),options=[{value:'',label:'No client',description:'A reminder without a client number'}];
  for(const c of clients){
    const phone=String(c.phoneNumber);
    if(seen.has(phone))continue;
    seen.add(phone);
    const name=aliases[phone];
    options.push({value:phone,label:name||'+'+phone,description:[name?'+'+phone:null,admin?'assigned to '+(c.name||c.username):null].filter(Boolean).join(' · ')||undefined});
  }
  if(current && !seen.has(current))options.push({value:current,label:aliases[current]||'+'+current,description:(aliases[current]?'+'+current+' · ':'')+'not assigned now'});
  return options;
}
function ReminderDialog({draft,clients,aliases,admin,onClose,onSaved}){
  const dialog=useRef(null);
  const [form,setForm]=useState(draft);const[saving,setSaving]=useState(false);const[error,setError]=useState('');
  useEffect(()=>{const d=dialog.current;if(d&&!d.open)d.showModal();},[]);
  const edit=(key,value)=>setForm(f=>({...f,[key]:value}));
  const options=useMemo(()=>clientOptions(clients,aliases,admin,draft.phoneNumber),[clients,aliases,admin,draft.phoneNumber]);
  async function save(event){
    event.preventDefault();
    if(saving)return;
    const digits=form.phoneNumber;
    setSaving(true);setError('');
    const body={phoneNumber:digits?Number(digits):null,clientDetails:form.clientDetails,action:form.action,note:form.note,dueDate:form.dueDate,dueTime:form.dueTime||null};
    try{onSaved(await crmApi(draft.id?'/reminders/'+draft.id:'/reminders',{method:draft.id?'PATCH':'POST',body}));}
    catch(err){setError(err.message);setSaving(false);}
  }
  return <dialog ref={dialog} className="idle-dialog crm-dialog" aria-labelledby="crm-reminder-title" onCancel={e=>{if(saving)e.preventDefault();}} onClose={onClose}>
    <form onSubmit={save}>
      <h2 id="crm-reminder-title">{draft.id?'Edit reminder':'New reminder'}</h2>
      <div className="crm-form">
        <fieldset className="crm-actions"><legend>Remind me to</legend>
          {ACTIONS.map(action=><label key={action.key} className={form.action===action.key?'on':undefined}>
            <input type="radio" name="crm-action" value={action.key} checked={form.action===action.key} onChange={()=>edit('action',action.key)}/>{action.label}</label>)}
        </fieldset>
        <div className="crm-field"><span id="crm-client-label">Client number</span>
          <Dropdown label="Client number" value={form.phoneNumber} options={options} onChange={value=>edit('phoneNumber',value)} searchable={options.length>6}
            searchPlaceholder="Search number or name" emptyText="No client matches" placeholder="Choose a client"/>
          {options.length<2&&<small>{admin?'No clients are assigned yet.':'No clients are assigned to you yet. You can still write a reminder without a number.'}</small>}</div>
        <label>Client details<textarea rows={2} maxLength={500} value={form.clientDetails} placeholder="Name, what they want, where things stand" onChange={e=>edit('clientDetails',e.target.value)}/></label>
        <label>Note<textarea rows={3} maxLength={1000} value={form.note} placeholder="What to say or check" onChange={e=>edit('note',e.target.value)}/></label>
        <div className="crm-when">
          <label>Date<input type="date" required value={form.dueDate} onChange={e=>edit('dueDate',e.target.value)}/></label>
          <label><span>Time <small>(optional)</small></span><input type="time" value={form.dueTime} onChange={e=>edit('dueTime',e.target.value)}/></label>
        </div>
      </div>
      {error&&<p className="idle-error" role="alert">{error}</p>}
      <div className="idle-actions">
        <button type="button" className="idle-leave" disabled={saving} onClick={()=>dialog.current?.close()}>Cancel</button>
        <button type="submit" className="idle-keep" disabled={saving}>{saving?'Saving…':draft.id?'Save changes':'Add reminder'}</button>
      </div>
    </form>
  </dialog>;
}
export default function Calendar({id,labelledBy,admin,subtabs,focus,onOpenChat}){
  const today=localDate();
  const [month,setMonth]=useState(()=>monthStart(new Date()));
  const [selected,setSelected]=useState(today);
  const [user,setUser]=useState('');
  const [data,setData]=useState(null);const[error,setError]=useState('');
  const [draft,setDraft]=useState(null);
  const [clients,setClients]=useState([]);const[aliases,setAliases]=useState({});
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
      const body=await crmApi('/reminders?from='+localDate(days[0])+'&to='+localDate(days[41])+(user?'&user='+user:''));
      if(mine!==seq.current)return;
      setData(body);setError('');
    }catch(err){
      if(mine!==seq.current)return;
      if(err.status===400&&user){setUser('');return;}
      setError(err.message);
    }
  },[days,user]);
  useEffect(()=>{
    load();
    const poll=setInterval(()=>{if(document.visibilityState==='visible')load();},60000);
    return ()=>clearInterval(poll);
  },[load]);
  // The user's clients, offered while typing a client number.
  // Reloaded whenever the form opens, with the user's own names for customers.
  const formOpen=!!draft;
  useEffect(()=>{
    crmApi('/clients').then(body=>setClients(body.clients)).catch(()=>{});
    authorizedFetch('/api/contact-aliases',{cache:'no-store'}).then(r=>r.ok?r.json():null).then(body=>{if(body?.aliases)setAliases(body.aliases);}).catch(()=>{});
  },[formOpen]);
  const nameOf=phone=>aliases[String(phone)];
  // Opened from the bell: show that reminder's month and day, and point at the note.
  useEffect(()=>{
    if(!focus)return;
    setUser('');setMonth(monthStart(fromDate(focus.dueDate)));setSelected(focus.dueDate);setFlash(focus.id);
    const timer=setTimeout(()=>setFlash(null),4000);
    return ()=>clearTimeout(timer);
  },[focus]);
  useEffect(()=>{if(flash&&data)document.getElementById('crm-note-'+flash)?.scrollIntoView({block:'nearest'});},[flash,data]);
  // A highlight set by a move or a click fades by itself.
  useEffect(()=>{if(!flash||focus?.id===flash)return;const timer=setTimeout(()=>setFlash(null),2500);return ()=>clearTimeout(timer);},[flash,focus]);
  const byDay=useMemo(()=>{
    const map=new Map();
    for(const r of data?.reminders??[])if(!hidden.has(r.action))map.set(r.dueDate,[...(map.get(r.dueDate)??[]),r]);
    return map;
  },[data,hidden]);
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
  const dragProps=r=>r.mine?{draggable:true,
    onDragStart:e=>{e.stopPropagation();e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',actionLabel(r.action));setDragging(r);},
    onDragEnd:()=>{setDragging(null);setOver(null);}}:{};
  const open=(data?.reminders??[]).filter(r=>!r.done);
  const stats={today:open.filter(r=>r.dueDate===today).length,overdue:open.filter(r=>r.dueDate<today).length,
    done:(data?.reminders??[]).filter(r=>r.done).length};
  // What comes next after today, for the side panel.
  const upcoming=open.filter(r=>r.dueDate>today&&r.dueDate!==selected&&!hidden.has(r.action)).slice(0,4);
  const shortDate=text=>fromDate(text).toLocaleDateString([],{weekday:'short',day:'numeric',month:'short'});
  const thisMonth=month.getFullYear()===new Date().getFullYear()&&month.getMonth()===new Date().getMonth();
  return <section id={id} role="tabpanel" aria-labelledby={labelledBy} className="admin-panel crm-panel">
    {subtabs}
    <header className="admin-head">
      <div><h1>Calendar</h1><p>{admin?'Reminders of everyone you manage. Yours can be edited here.':'Your reminders. On its date, a reminder shows in the notification bell.'}</p></div>
      <div className="crm-filters">
        {admin&&<Dropdown variant="pill" icon="users" label="Show reminders of" value={user} options={userOptions(data?.users)} onChange={setUser}/>}
        <button type="button" className="crm-add" onClick={()=>setDraft(blank(selected<today?today:selected))}><Icon name="plus" size={16}/>Add reminder</button>
      </div>
    </header>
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
          <div className="crm-month-stats">
            <span className={stats.today?'due':undefined}><strong>{stats.today}</strong> due today</span>
            <span className={stats.overdue?'late':undefined}><strong>{stats.overdue}</strong> overdue</span>
            <span><strong>{stats.done}</strong> done</span>
          </div>
        </div>
        {/* The legend doubles as a filter: press a type to hide or show it. */}
        <div className="crm-legend-row" role="group" aria-label="Show reminder types">
          {ACTIONS.map(action=><button key={action.key} type="button" className={'crm-type '+action.key} aria-pressed={!hidden.has(action.key)} onClick={()=>toggleType(action.key)}><i aria-hidden="true"/>{action.label}</button>)}
          <small>{dragging?'Drop it on a day to move it':'Drag a reminder to another day to move it'}</small>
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
          {notes.map((r,i)=><article key={r.id} id={'crm-note-'+r.id} className={'crm-note '+r.action+(r.done?' done':'')+(flash===r.id?' flash':'')+(dragging?.id===r.id?' dragging':'')} style={{'--tilt':(i%2?.8:-.8)+'deg','--i':i}} {...dragProps(r)}>
            <header><strong>{actionLabel(r.action)}{r.phoneNumber?' '+(nameOf(r.phoneNumber)||'+'+r.phoneNumber):''}</strong>
              {!r.done&&r.dueDate<today?<em className="crm-late">Overdue</em>:r.dueTime&&<time>{r.dueTime}</time>}</header>
            {r.phoneNumber&&nameOf(r.phoneNumber)&&<p className="crm-note-number">+{r.phoneNumber}</p>}
            {r.clientDetails&&<p className="crm-note-client">{r.clientDetails}</p>}
            {r.note&&<p>{r.note}</p>}
            {!r.mine&&<small className="crm-note-owner"><Icon name="person" size={12}/>{r.name||r.username}</small>}
            <footer>
              {r.mine?<label className="crm-done"><input type="checkbox" checked={r.done} onChange={e=>patch(r,{done:e.target.checked})}/><span className="crm-check" aria-hidden="true"><Icon name="check" size={13}/></span>Done</label>:<span className="crm-done">{r.done?'Done':'Open'}</span>}
              <span className="row-actions">
                {r.phoneNumber&&r.session&&onOpenChat&&<button type="button" className="row-icon" title="Open chat" aria-label={'Open chat with +'+r.phoneNumber} onClick={()=>onOpenChat(r)}><Icon name="chat" size={15}/></button>}
                {r.mine&&<button type="button" className="row-icon" title="Edit" aria-label="Edit reminder" onClick={()=>setDraft({id:r.id,phoneNumber:r.phoneNumber?String(r.phoneNumber):'',clientDetails:r.clientDetails,action:r.action,note:r.note,dueDate:r.dueDate,dueTime:r.dueTime??''})}><Icon name="edit" size={15}/></button>}
                {r.mine&&<button type="button" className="row-icon danger" title="Delete" aria-label="Delete reminder" onClick={()=>remove(r)}><Icon name="trash" size={15}/></button>}
              </span>
            </footer>
          </article>)}
          {!notes.length&&<button type="button" className="crm-note empty" onClick={()=>setDraft(blank(selected))}><Icon name="plus" size={18}/>Stick a reminder on this day</button>}
          {upcoming.length>0&&<div className="crm-upcoming"><h3>Coming up</h3>
            {upcoming.map(r=><button key={r.id} type="button" className={'crm-upcoming-item '+r.action} onClick={()=>{setMonth(monthStart(fromDate(r.dueDate)));setSelected(r.dueDate);setFlash(r.id);}}>
              <i aria-hidden="true"/><span><strong>{actionLabel(r.action)}{r.phoneNumber?' '+(nameOf(r.phoneNumber)||'+'+r.phoneNumber):''}</strong><small>{shortDate(r.dueDate)}{r.dueTime?' · '+r.dueTime:''}</small></span>
            </button>)}</div>}
        </div>
      </aside>
    </div>
    {draft&&<ReminderDialog key={draft.id??'new'} draft={draft} clients={clients} aliases={aliases} admin={admin} onClose={()=>setDraft(null)}
      onSaved={saved=>{setDraft(null);setSelected(saved.dueDate);setMonth(monthStart(fromDate(saved.dueDate)));changed();}}/>}
  </section>;
}
