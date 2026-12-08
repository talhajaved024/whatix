import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import Dropdown from './components/Dropdown.jsx';
import Icon from './components/Icon.jsx';
import {localDate,percent,userOptions} from './crm.js';
import {PRIORITIES,STATUSES,announceTasks,checklistProgress,dueInfo,lastTasks,priorityOf,statusOf,tasksApi} from './tasks.js';
import './crm.css';
import './tasks.css';

// Tasks: work given down the hierarchy. The head of a realm (the Super Admin, an
// Outsider) gives tasks to the admins under them and to the regular users; any other
// admin to the regular users. An admin given a task works on it like a user does
// (task.mine): status, checklist and comments, but no editing or deleting.
// - Two views of the same tasks: a list grouped by status, and a board whose
//   cards are dragged between To do, In progress and Done.
// - Pressing a task opens it at the side: its details, checklist and comments.
// - Admins create, edit and delete tasks and can narrow the page to one user.
//   A regular user sees their own, moves them along, ticks the checklist and
//   comments; the server refuses anything else.
const POLL=30000,VIEW_KEY='whatix.tasks.view';
const savedView=()=>{try{return localStorage.getItem(VIEW_KEY)==='board'?'board':'list';}catch{return 'list';}};
const QUICK=[{key:'',label:'All'},{key:'late',label:'Overdue'},{key:'week',label:'Due in 7 days'},{key:'hot',label:'Urgent & high'}];
const initial=name=>String(name||'?').trim().slice(0,1).toUpperCase();
const stamp=iso=>new Date(iso).toLocaleString([],{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
const nextStatus=key=>STATUSES[(STATUSES.findIndex(status=>status.key===key)+1)%STATUSES.length];

function Priority({value}){
  const priority=priorityOf(value);
  return <span className={'tk-priority '+priority.key} style={{'--tone':priority.color}}><Icon name="flag" size={13}/>{priority.label}</span>;
}
function Due({task}){
  const due=dueInfo(task);
  if(!due)return <span className="tk-due none">No due date</span>;
  return <span className={'tk-due '+due.tone} title={due.tone==='late'?'Overdue':'Due '+task.dueDate}><Icon name="calendar" size={13}/>{due.tone==='late'&&due.days<-1?due.label+' · overdue':due.label}</span>;
}
function Person({person,small}){
  return <span className={'tk-person'+(small?' small':'')} title={'Assigned to '+person.name}><i aria-hidden="true">{initial(person.name)}</i>{!small&&<span>{person.name}</span>}</span>;
}
function Extras({task}){
  const list=checklistProgress(task);
  return <>{list.total>0&&<span className={'tk-extra'+(list.done===list.total?' full':'')} title="Checklist"><Icon name="check" size={13}/>{list.done}/{list.total}</span>}
    {task.comments>0&&<span className="tk-extra" title="Comments"><Icon name="chat" size={13}/>{task.comments}</span>}
    {task.description&&<span className="tk-extra" title="Has a description"><Icon name="document" size={13}/></span>}</>;
}

// New task, or the details of one being edited (admins).
function TaskDialog({draft,users,onClose,onSaved}){
  const dialog=useRef(null);
  const [form,setForm]=useState(draft);const[saving,setSaving]=useState(false);const[error,setError]=useState('');
  useEffect(()=>{const d=dialog.current;if(d&&!d.open)d.showModal();},[]);
  const edit=(key,value)=>setForm(f=>({...f,[key]:value}));
  // Everyone this person may give a task to (never themselves).
  const options=useMemo(()=>(users??[]).filter(user=>!user.self).map(user=>({value:String(user.id),label:user.name,description:'@'+user.username+(user.isAdmin?' · Admin':'')})),[users]);
  async function save(event){
    event.preventDefault();
    if(saving)return;
    if(!form.assigneeId){setError('Choose who the task is for.');return;}
    // One checklist item per line; an item kept from before keeps its tick.
    const lines=[...new Set(form.checklistText.split('\n').map(line=>line.trim()).filter(Boolean))];
    const checklist=lines.map(text=>{const old=(draft.checklist??[]).find(item=>item.text===text);return old?{id:old.id,text,done:old.done}:{text};});
    const body={title:form.title,description:form.description,assigneeId:Number(form.assigneeId),priority:form.priority,dueDate:form.dueDate||null,checklist,
      ...(draft.id?{}:{status:form.status})};
    setSaving(true);setError('');
    try{onSaved(await tasksApi(draft.id?'/'+draft.id:'',{method:draft.id?'PATCH':'POST',body}));}
    catch(err){setError(err.message);setSaving(false);}
  }
  return <dialog ref={dialog} className="idle-dialog crm-dialog tk-dialog" aria-labelledby="tk-dialog-title" onCancel={e=>{if(saving)e.preventDefault();}} onClose={onClose}>
    <form onSubmit={save}>
      <h2 id="tk-dialog-title">{draft.id?'Edit task':'New task'}</h2>
      <div className="crm-form">
        <label>Task<input type="text" required maxLength={200} autoFocus value={form.title} placeholder="What needs to be done?" onChange={e=>edit('title',e.target.value)}/></label>
        <label><span>Description <small>(optional)</small></span><textarea rows={3} maxLength={4000} value={form.description} placeholder="Details, links, what a good result looks like" onChange={e=>edit('description',e.target.value)}/></label>
        <div className="crm-field"><span>Assign to</span>
          <Dropdown label="Assign to" value={form.assigneeId} options={options} onChange={value=>edit('assigneeId',value)} searchable={options.length>6}
            searchPlaceholder="Search users" emptyText="No user matches" placeholder="Choose a user"/>
          {!options.length&&<small>There are no regular users yet. Register one first.</small>}</div>
        <fieldset className="crm-actions tk-pick"><legend>Priority</legend>
          {PRIORITIES.map(priority=><label key={priority.key} className={form.priority===priority.key?'on':undefined} style={{'--tone':priority.color}}>
            <input type="radio" name="tk-priority" value={priority.key} checked={form.priority===priority.key} onChange={()=>edit('priority',priority.key)}/><Icon name="flag" size={13}/>{priority.label}</label>)}
        </fieldset>
        <div className="crm-when">
          <label><span>Due date <small>(optional)</small></span><input type="date" value={form.dueDate} onChange={e=>edit('dueDate',e.target.value)}/></label>
          {!draft.id&&<div className="crm-field"><span>Starts in</span>
            <Dropdown label="Starts in" value={form.status} options={STATUSES.map(status=>({value:status.key,label:status.label,swatch:status.color}))} onChange={value=>edit('status',value)}/></div>}
        </div>
        <label><span>Checklist <small>(optional, one step per line)</small></span><textarea rows={3} value={form.checklistText} placeholder={'Open the list\nCall each client\nReport back'} onChange={e=>edit('checklistText',e.target.value)}/></label>
      </div>
      {error&&<p className="idle-error" role="alert">{error}</p>}
      <div className="idle-actions">
        <button type="button" className="idle-leave" disabled={saving} onClick={()=>dialog.current?.close()}>Cancel</button>
        <button type="submit" className="idle-keep" disabled={saving}>{saving?'Saving…':draft.id?'Save changes':'Create task'}</button>
      </div>
    </form>
  </dialog>;
}

// One task, opened at the side: details, checklist and comments.
function TaskDrawer({taskId,admin,onClose,onChanged,onEdit,onRemoved,version}){
  const dialog=useRef(null),thread=useRef(null);
  const [task,setTask]=useState(null);const[error,setError]=useState('');
  const [comment,setComment]=useState('');const[sending,setSending]=useState(false);
  const [confirming,setConfirming]=useState(false);
  useEffect(()=>{const d=dialog.current;if(d&&!d.open)d.showModal();},[]);
  const load=useCallback(async()=>{
    try{setTask(await tasksApi('/'+taskId));setError('');}
    catch(err){setError(err.message);if(err.status===404)setTask(null);}
  },[taskId]);
  useEffect(()=>{load();},[load,version]);
  // Given to this person and looked at: it stops showing in the bell.
  const own=!!task?.mine,manage=admin&&!!task&&!task.mine;
  useEffect(()=>{if(own)tasksApi('/seen',{method:'POST',body:{id:taskId}}).then(announceTasks).catch(()=>{});},[own,taskId]);
  const count=task?.thread.length??0;
  useEffect(()=>{const box=thread.current;if(box)box.scrollTop=box.scrollHeight;},[count]);
  async function change(body,optimistic){
    const before=task;
    if(optimistic)setTask(t=>t&&optimistic(t));
    setError('');
    try{const saved=await tasksApi('/'+taskId,{method:'PATCH',body});setTask(t=>t&&{...t,...saved});onChanged(saved);}
    catch(err){setTask(before);setError(err.message);}
  }
  async function send(event){
    event.preventDefault();
    const body=comment.trim();
    if(!body||sending)return;
    setSending(true);setError('');
    try{
      const made=await tasksApi('/'+taskId+'/comments',{method:'POST',body:{body}});
      setTask(t=>t&&{...t,comments:t.comments+1,thread:[...t.thread,made]});setComment('');
      onChanged({...task,comments:task.comments+1});
    }catch(err){setError(err.message);}
    finally{setSending(false);}
  }
  async function remove(){
    try{await tasksApi('/'+taskId,{method:'DELETE'});onRemoved(taskId);dialog.current?.close();}
    catch(err){setError(err.message);setConfirming(false);}
  }
  const list=task?checklistProgress(task):null;
  return <dialog ref={dialog} className="tk-drawer" aria-labelledby="tk-drawer-title" onClose={onClose} onClick={e=>{if(e.target===dialog.current)dialog.current.close();}}>
    <div className="tk-drawer-body">
      <header className="tk-drawer-head">
        <span className="tk-drawer-kicker">Task{task?' #'+task.id:''}</span>
        <span className="row-actions">
          {manage&&<button type="button" className="row-icon" title="Edit task" aria-label="Edit task" onClick={()=>onEdit(task)}><Icon name="edit" size={16}/></button>}
          {manage&&<button type="button" className="row-icon danger" title="Delete task" aria-label="Delete task" onClick={()=>setConfirming(true)}><Icon name="trash" size={16}/></button>}
          <button type="button" className="row-icon" title="Close" aria-label="Close task" onClick={()=>dialog.current?.close()}><Icon name="close" size={16}/></button>
        </span>
      </header>
      {confirming&&<div className="tk-confirm" role="alertdialog" aria-label="Delete this task?"><span>Delete this task with its checklist and comments? This cannot be undone.</span>
        <button type="button" onClick={()=>setConfirming(false)}>Keep</button><button type="button" className="danger" onClick={remove}>Delete</button></div>}
      {error&&<div className="admin-msg error" role="alert">{error}</div>}
      {!task?(!error&&<div className="admin-empty" aria-busy="true"><span className="admin-spin" aria-hidden="true"/>Loading…</div>):<>
        <h2 id="tk-drawer-title" className={task.status==='done'?'done':undefined}>{task.title}</h2>
        <div className="tk-status-pick" role="group" aria-label="Status">
          {STATUSES.map(status=><button key={status.key} type="button" aria-pressed={task.status===status.key} style={{'--tone':status.color}}
            onClick={()=>task.status!==status.key&&change({status:status.key},t=>({...t,status:status.key}))}><i aria-hidden="true"/>{status.label}</button>)}
        </div>
        <dl className="tk-facts">
          <div><dt>Assigned to</dt><dd><Person person={task.assignee}/></dd></div>
          <div><dt>Priority</dt><dd><Priority value={task.priority}/></dd></div>
          <div><dt>Due</dt><dd><Due task={task}/></dd></div>
          <div><dt>Given by</dt><dd>{task.createdBy||'—'} · {stamp(task.createdAt)}</dd></div>
        </dl>
        {task.description&&<section className="tk-section"><h3>Description</h3><p className="tk-description">{task.description}</p></section>}
        {list.total>0&&<section className="tk-section"><h3>Checklist <small>{list.done} of {list.total}</small></h3>
          <div className="tk-meter" aria-hidden="true"><i style={{width:percent(list.done,list.total)+'%'}}/></div>
          <ul className="tk-checklist">{task.checklist.map(item=><li key={item.id}><label className={item.done?'done':undefined}>
            <input type="checkbox" checked={item.done} onChange={e=>{const done=e.target.checked;change({check:{id:item.id,done}},t=>({...t,checklist:t.checklist.map(i=>i.id===item.id?{...i,done}:i)}));}}/>
            <span className="crm-check" aria-hidden="true"><Icon name="check" size={13}/></span><span>{item.text}</span></label></li>)}</ul></section>}
        <section className="tk-section tk-talk"><h3>Comments <small>{task.thread.length}</small></h3>
          <div className="tk-thread" ref={thread}>
            {!task.thread.length&&<p className="tk-quiet">{manage?'No comments yet. Add a note for the assignee.':'No comments yet. Tell whoever gave you this task how it is going.'}</p>}
            {task.thread.map(entry=><div key={entry.id} className={'tk-comment'+(entry.mine?' mine':'')}>
              <i aria-hidden="true">{initial(entry.author)}</i>
              <div><p><strong>{entry.mine?'You':entry.author}</strong><time dateTime={entry.createdAt}>{stamp(entry.createdAt)}</time></p><p>{entry.body}</p></div></div>)}
          </div>
          <form className="tk-reply" onSubmit={send}>
            <textarea rows={2} maxLength={2000} value={comment} placeholder="Write a comment" aria-label="Write a comment" onChange={e=>setComment(e.target.value)}
              onKeyDown={e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey))send(e);}}/>
            <button type="submit" className="tk-send" disabled={!comment.trim()||sending} aria-label="Send comment" title="Send (Ctrl+Enter)"><Icon name="send" size={17}/></button>
          </form>
        </section>
      </>}
    </div>
  </dialog>;
}

export default function Tasks({id,labelledBy,admin,focus}){
  const today=localDate();
  const [user,setUser]=useState('');
  // Opened again: the list as it showed last, at once (refreshed right after).
  const [data,setData]=useState(()=>lastTasks(''));const[error,setError]=useState('');
  const [search,setSearch]=useState('');const[quick,setQuick]=useState('');
  const [view,setView]=useState(savedView);
  const [folded,setFolded]=useState(()=>new Set());
  const [draft,setDraft]=useState(null);const[opened,setOpened]=useState(null);
  const [dragging,setDragging]=useState(null);const[over,setOver]=useState(null);const[landed,setLanded]=useState(null);
  // Bumped when the open task was edited elsewhere on the page, so the side panel reloads.
  const [version,setVersion]=useState(0);
  const seq=useRef(0),moving=useRef(0);
  const load=useCallback(async()=>{
    const mine=++seq.current;
    try{
      const body=await tasksApi(user?'?user='+user:'');
      if(mine!==seq.current||moving.current)return;
      setData(body);setError('');
    }catch(err){
      if(mine!==seq.current)return;
      if(err.status===400&&user){setUser('');return;}
      setError(err.message);
    }
  },[user]);
  useEffect(()=>{
    load();
    const poll=setInterval(()=>{if(document.visibilityState==='visible')load();},POLL);
    return ()=>clearInterval(poll);
  },[load]);
  // Opened from the notification bell.
  useEffect(()=>{if(focus?.id)setOpened(focus.id);},[focus]);
  // Opening a task is looking at it: it is no longer marked New.
  useEffect(()=>{if(opened)setData(d=>d&&d.tasks.some(t=>t.id===opened&&t.mine&&!t.seen)?{...d,tasks:d.tasks.map(t=>t.id===opened?{...t,seen:true}:t)}:d);},[opened]);
  useEffect(()=>{if(!landed)return;const timer=setTimeout(()=>setLanded(null),700);return ()=>clearTimeout(timer);},[landed]);
  const choose=next=>{setView(next);try{localStorage.setItem(VIEW_KEY,next);}catch{ /* not remembered */ }};
  const put=task=>setData(d=>d&&{...d,tasks:d.tasks.some(t=>t.id===task.id)?d.tasks.map(t=>t.id===task.id?{...t,...task}:t):[task,...d.tasks]});
  async function move(task,status){
    if(task.status===status)return;
    put({...task,status});setError('');setLanded(task.id);moving.current++;
    try{put(await tasksApi('/'+task.id,{method:'PATCH',body:{status}}));if(opened===task.id)setVersion(v=>v+1);}
    catch(err){put(task);setError(err.message);if(err.status===404)load();}
    finally{moving.current--;}
  }
  const all=data?.tasks??[];
  const needle=search.trim().toLowerCase();
  const shown=useMemo(()=>all.filter(task=>{
    if(needle&&![task.title,task.description,task.assignee.name,task.assignee.username].some(v=>String(v??'').toLowerCase().includes(needle)))return false;
    const due=dueInfo(task,today);
    if(quick==='late')return due?.tone==='late';
    if(quick==='week')return task.status!=='done'&&due&&due.days>=0&&due.days<=7;
    if(quick==='hot')return task.status!=='done'&&(task.priority==='urgent'||task.priority==='high');
    return true;
  }),[all,needle,quick,today]);
  // Most pressing first: urgent before low, then the nearest due date.
  const ordered=useMemo(()=>{
    const rank=key=>PRIORITIES.findIndex(priority=>priority.key===key);
    return [...shown].sort((a,b)=>rank(a.priority)-rank(b.priority)||String(a.dueDate??'9999').localeCompare(String(b.dueDate??'9999'))||b.id-a.id);
  },[shown]);
  const groups=useMemo(()=>Object.fromEntries(STATUSES.map(status=>[status.key,ordered.filter(task=>task.status===status.key)])),[ordered]);
  const counts=useMemo(()=>Object.fromEntries(STATUSES.map(status=>[status.key,all.filter(task=>task.status===status.key).length])),[all]);
  const quickCount=key=>all.filter(task=>{const due=dueInfo(task,today);
    return key==='late'?due?.tone==='late':key==='week'?task.status!=='done'&&due&&due.days>=0&&due.days<=7:task.status!=='done'&&(task.priority==='urgent'||task.priority==='high');}).length;
  const blank=status=>({title:'',description:'',assigneeId:user&&!data?.users?.some(person=>person.self&&String(person.id)===user)?user:'',priority:'normal',dueDate:'',status:status??'todo',checklistText:'',checklist:[]});
  const editing=task=>({id:task.id,title:task.title,description:task.description,assigneeId:String(task.assignee.id),priority:task.priority,dueDate:task.dueDate??'',
    status:task.status,checklistText:task.checklist.map(item=>item.text).join('\n'),checklist:task.checklist});
  const fold=key=>setFolded(set=>{const next=new Set(set);if(!next.delete(key))next.add(key);return next;});
  const dragProps=task=>({draggable:true,
    onDragStart:e=>{e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',task.title);setDragging(task);},
    onDragEnd:()=>{setDragging(null);setOver(null);}});
  const dropProps=status=>({
    onDragOver:e=>{if(dragging){e.preventDefault();e.dataTransfer.dropEffect='move';if(over!==status)setOver(status);}},
    onDragLeave:e=>{if(!e.currentTarget.contains(e.relatedTarget))setOver(null);},
    onDrop:e=>{e.preventDefault();const task=dragging;setDragging(null);setOver(null);if(task)move(task,status);}});
  const stateButton=task=>{
    const status=statusOf(task.status),next=nextStatus(task.status);
    return <button type="button" className={'tk-state '+task.status} style={{'--tone':status.color}} title={status.label+' · press to move to '+next.label}
      aria-label={task.title+': '+status.label+'. Move to '+next.label} onClick={e=>{e.stopPropagation();move(task,next.key);}}>
      {task.status==='done'?<Icon name="check" size={13}/>:task.status==='in_progress'?<i aria-hidden="true"/>:null}</button>;
  };
  // Given to this person and not opened yet.
  const fresh=task=>!!task.mine&&!task.seen&&task.status!=='done';
  const total=all.length,doneShare=percent(counts.done,total);
  return <section id={id} role="tabpanel" aria-labelledby={labelledBy} className="admin-panel crm-panel tk-panel">
    <header className="admin-head">
      <div><h1>Tasks</h1><p>{!data?'Loading…':admin?'Give work to the people under you and follow it to Done.':'Work your admin gave you. Move each task along as you go.'}</p></div>
      <div className="crm-filters">
        {admin&&<Dropdown variant="pill" icon="users" label="Show tasks of" value={user} options={userOptions(data?.users)} onChange={setUser}/>}
        <label className="cp-search"><Icon name="search" size={16}/><span className="idle-sr">Search tasks</span>
          <input type="search" value={search} placeholder={admin?'Search task or user':'Search tasks'} onChange={e=>setSearch(e.target.value)}/></label>
        <div className="um-scope" role="tablist" aria-label="View">
          <button type="button" role="tab" aria-selected={view==='list'} onClick={()=>choose('list')}><Icon name="list" size={15}/>List</button>
          <button type="button" role="tab" aria-selected={view==='board'} onClick={()=>choose('board')}><Icon name="board" size={15}/>Board</button>
        </div>
        {admin&&<button type="button" className="tk-new" onClick={()=>setDraft(blank())}><Icon name="plus" size={16}/>New task</button>}
      </div>
    </header>
    {error&&<div className="admin-msg error" role="alert">{error}</div>}
    {!data?<div className="admin-empty" aria-busy="true"><span className="admin-spin" aria-hidden="true"/>Loading…</div>
    :!total?<div className="admin-empty"><Icon name="tasks" size={40}/><h2>No tasks yet</h2>
      <p>{admin?'Create the first task and assign it to someone under you. They are notified in their bell.':'When an admin gives you a task it appears here, and in your notification bell.'}</p>
      {admin&&<button type="button" className="tk-new" onClick={()=>setDraft(blank())}><Icon name="plus" size={16}/>New task</button>}</div>
    :<>
    <div className="tk-overview">
      <div className="tk-progress" role="img" aria-label={counts.done+' of '+total+' tasks done'}>
        <span className="tk-ring" style={{'--share':doneShare}}><strong>{doneShare}%</strong></span>
        <div><strong>{counts.done} of {total} done</strong>
          <ul>{STATUSES.map(status=><li key={status.key}><i className="crm-dot" style={{background:status.color}}/>{status.label}<b>{counts[status.key]}</b></li>)}</ul></div>
      </div>
      <div className="tk-quick" role="group" aria-label="Quick filters">
        {QUICK.map(option=>{const n=option.key?quickCount(option.key):total;
          return <button key={option.key||'all'} type="button" className={option.key} aria-pressed={quick===option.key} onClick={()=>setQuick(option.key)}>{option.label}<b>{n}</b></button>;})}
      </div>
    </div>
    {!shown.length?<div className="admin-empty"><h2>Nothing matches</h2><p>Change the search or the filter above.</p></div>
    :view==='list'?<div className={'tk-list'+(dragging?' is-dragging':'')}>
      {STATUSES.map(status=>{
        const rows=groups[status.key],open=!folded.has(status.key),target=dragging&&dragging.status!==status.key;
        return <section key={status.key} className={'tk-group'+(target&&over===status.key?' over':'')} style={{'--tone':status.color}} aria-label={status.label+', '+rows.length+' tasks'} {...dropProps(status.key)}>
          <header className="tk-group-head">
            <button type="button" className="tk-fold" aria-expanded={open} onClick={()=>fold(status.key)} aria-label={(open?'Hide ':'Show ')+status.label}><Icon name="chevron" size={15}/></button>
            <span className="tk-group-name">{status.label}</span><span className="tk-group-count">{rows.length}</span><small>{status.hint}</small>
            {admin&&<button type="button" className="tk-add" onClick={()=>setDraft(blank(status.key))}><Icon name="plus" size={14}/>Add task</button>}
          </header>
          {open&&<ul className="tk-rows">
            {rows.map(task=><li key={task.id} className={'tk-row'+(task.status==='done'?' done':'')+(dragging?.id===task.id?' dragging':'')+(landed===task.id?' landed':'')+(fresh(task)?' fresh':'')+(admin?'':' own')}
              {...dragProps(task)} onClick={()=>setOpened(task.id)}>
              {stateButton(task)}
              <div className="tk-main"><button type="button" className="tk-title" onClick={e=>{e.stopPropagation();setOpened(task.id);}}>{task.title}</button>
                {fresh(task)&&<span className="tk-fresh">New</span>}<Extras task={task}/></div>
              {admin&&<Person person={task.assignee}/>}
              <Due task={task}/>
              <Priority value={task.priority}/>
            </li>)}
            {!rows.length&&<li className="tk-none">{target?'Drop here to move it to '+status.label:'Nothing here'}</li>}
          </ul>}
        </section>;
      })}
    </div>
    :<div className={'tk-board'+(dragging?' is-dragging':'')}>
      {STATUSES.map(status=>{
        const cards=groups[status.key],target=dragging&&dragging.status!==status.key;
        return <section key={status.key} className={'tk-column'+(target?' target':'')+(target&&over===status.key?' over':'')} style={{'--tone':status.color}} aria-label={status.label+', '+cards.length+' tasks'} {...dropProps(status.key)}>
          <header className="tk-column-head"><i aria-hidden="true"/><h2>{status.label}</h2><span className="tk-group-count">{cards.length}</span>
            {admin&&<button type="button" className="row-icon" title={'Add a task to '+status.label} aria-label={'Add a task to '+status.label} onClick={()=>setDraft(blank(status.key))}><Icon name="plus" size={15}/></button>}</header>
          <div className="tk-cards">
            {target&&<div className="tk-drop" aria-hidden="true"><Icon name="plus" size={15}/>Move to {status.label}</div>}
            {cards.map(task=>{const list=checklistProgress(task);
              return <article key={task.id} className={'tk-card'+(task.status==='done'?' done':'')+(dragging?.id===task.id?' dragging':'')+(landed===task.id?' landed':'')} {...dragProps(task)} onClick={()=>setOpened(task.id)}>
                <div className="tk-card-top"><Priority value={task.priority}/>{fresh(task)&&<span className="tk-fresh">New</span>}{stateButton(task)}</div>
                <button type="button" className="tk-title" onClick={e=>{e.stopPropagation();setOpened(task.id);}}>{task.title}</button>
                {task.description&&<p className="tk-snippet">{task.description}</p>}
                {list.total>0&&<div className="tk-card-list"><div className="tk-meter" aria-hidden="true"><i style={{width:percent(list.done,list.total)+'%'}}/></div><small>{list.done}/{list.total}</small></div>}
                <footer><Due task={task}/>{task.comments>0&&<span className="tk-extra" title="Comments"><Icon name="chat" size={13}/>{task.comments}</span>}
                  {admin&&<Person person={task.assignee} small/>}</footer>
              </article>;})}
            {!cards.length&&!target&&<p className="tk-none">Nothing here</p>}
          </div>
        </section>;
      })}
    </div>}
    </>}
    {opened&&<TaskDrawer key={opened} taskId={opened} admin={admin} version={version} onClose={()=>setOpened(null)} onChanged={put}
      onEdit={task=>setDraft(editing(task))} onRemoved={gone=>{setData(d=>d&&{...d,tasks:d.tasks.filter(t=>t.id!==gone)});}}/>}
    {draft&&<TaskDialog draft={draft} users={data?.users} onClose={()=>setDraft(null)}
      onSaved={task=>{setDraft(null);put(task);setLanded(task.id);setVersion(v=>v+1);if(user&&String(task.assignee.id)!==user)load();}}/>}
  </section>;
}
