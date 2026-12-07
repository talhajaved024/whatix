// The CRM board: one column per WhatsApp Business label of the chosen WhatsApp
// number, and under each the customers that carry it.
// - One request (`/api/label-board` of that number): the server keeps one copy for
//   everyone and answers a regular user with their own labels and customers only.
//   Read again every 30 s while the page is visible; the last answer shows at once
//   when the board is opened again.
// - Moving: a card is dragged onto another label's column to move the customer
//   there (holding Ctrl or Alt adds the label and keeps the old one). The "Labels"
//   button on a card lists every label with a tick: ticking gives the customer
//   one more, unticking takes one away, so it also works by touch and keyboard.
//   A customer with several labels has a card under each, naming the others.
//   The screen changes at once; if WhatsApp refuses, it is put back and says why.
// - "No label" (first column, only when it has cards): the CRM clients of this
//   number that carry no label, so a client whose last label was removed is still
//   on the board and can be given one.
// - A card is a customer. One who is also a CRM client (assigned to someone)
//   shows who handles them, their campaign and project, the stage dots and the
//   reminder bulb. An admin or manager can take an unassigned customer themselves
//   ("Assign to me"). The chat button opens the customer in a pop-up chat window.
// - Paging: a column draws its first SHOWN (30) cards. Scrolling to the end of a
//   column draws the next 30, and so on; the button there does the same for the
//   keyboard. The whole board comes in one answer (the server bounds it), so the
//   next page needs no request: only the drawing is paged, which is what costs.
//   A column scrolled out of view sideways draws nothing more until it is seen,
//   and cards scrolled out of view are skipped by the browser (content-visibility).
//   Changing the number, the search or a filter starts every column at 30 again.
// - Four columns at a time: on a desktop exactly ACROSS (4) columns fill the board
//   (crm.css), and scrolling sideways stops at the next four. Columns are drawn a
//   group ahead: the first eight, then four more whenever the last drawn one comes
//   into view, so a number with dozens of labels does not draw them all at once.
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {authorizedFetch,onAuthChange} from '../auth.js';
import {campaignApi} from '../inbox.js';
import {labelPalette} from '../business-labels.js';
import {STAGES,stageOf} from '../crm.js';
import Icon from './Icon.jsx';
import {inRange,rangeBounds,rangeLabel} from '../date-range.js';

const POLL=30000,SHOWN=30,ACROSS=4,NONE='';
const remembered=new Map();
onAuthChange(signedIn=>{if(!signedIn)remembered.clear();});
export const colorOf=label=>/^#[0-9a-f]{6}$/i.test(label.colorHex||'')?label.colorHex:labelPalette[label.color]||labelPalette[0];
const keyOf=member=>member.phone||'lid:'+member.lid;
const order=(a,b)=>!a.phone===!b.phone?(a.phone||a.lid).localeCompare(b.phone||b.lid):a.phone?-1:1;

// The board after a customer's labels changed, before the server confirms it.
function changed(data,member,add,remove){
  const key=keyOf(member);
  return {...data,labels:data.labels.map(label=>{
    const has=label.members.some(m=>keyOf(m)===key);
    if(remove.includes(label.id) && has)return {...label,total:Math.max(0,label.total-1),members:label.members.filter(m=>keyOf(m)!==key)};
    if(add.includes(label.id) && !has)return {...label,total:label.total+1,members:[...label.members,member].sort(order)};
    return label;
  })};
}

// Also read by the Dashboard, which shares the remembered answer.
export function useLabelBoard(session){
  const [state,setState]=useState(()=>({session,data:remembered.get(session)??null,error:''}));
  const [reload,setReload]=useState(0);
  // Changes still being saved: an answer read meanwhile would undo them on screen.
  const saving=useRef(0);
  useEffect(()=>{
    if(!session)return;
    const controller=new AbortController();
    setState(previous=>previous.session===session?previous:{session,data:remembered.get(session)??null,error:''});
    async function load(){
      if(saving.current)return;
      try{
        const response=await authorizedFetch(campaignApi(session,'/api/label-board'),{cache:'no-store',signal:controller.signal});
        const body=await response.json().catch(()=>null);
        if(controller.signal.aborted || saving.current)return;
        if(!response.ok || !Array.isArray(body?.labels))throw new Error(typeof body?.error==='string'?body.error:'The WhatsApp labels could not be loaded (HTTP '+response.status+').');
        remembered.set(session,body);
        // The same answer again changes nothing on screen.
        setState(previous=>previous.session===session && previous.data?.at===body.at && previous.data?.stamp===body.stamp && !previous.error?previous:{session,data:body,error:''});
      }catch(error){
        if(!controller.signal.aborted)setState(previous=>({...previous,session,error:error.message||'The WhatsApp labels could not be loaded.'}));
      }
    }
    load();
    const poll=setInterval(()=>{if(document.visibilityState==='visible')load();},POLL);
    return ()=>{controller.abort();clearInterval(poll);};
  },[session,reload]);
  // Add and remove labels of one customer: shown at once, then saved.
  const change=useCallback(async(member,add,remove)=>{
    saving.current++;
    setState(previous=>previous.session===session && previous.data?{...previous,data:changed(previous.data,member,add,remove)}:previous);
    try{
      const response=await authorizedFetch(campaignApi(session,'/api/business-labels/chat-labels'),{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({contactId:member.phone||member.lid+'@lid',add,remove})});
      if(!response.ok){
        const body=await response.json().catch(()=>null);
        throw new Error(typeof body?.error==='string'?body.error:response.status===403?'You cannot change the labels of this customer.':'The labels could not be changed (HTTP '+response.status+').');
      }
    }finally{
      saving.current--;
      // Read again either way: to confirm it, or to put the card back.
      if(!saving.current)setReload(n=>n+1);
    }
  },[session]);
  return {...(state.session===session?state:{session,data:null,error:''}),change};
}

// The end of a column: seen while scrolling, it asks for the next page. A button,
// so it also works by keyboard and where the observer is missing.
function NextPage({count,total,onMore}){
  const ref=useRef(null),more=useRef(onMore);
  more.current=onMore;
  useEffect(()=>{
    if(typeof IntersectionObserver==='undefined' || !ref.current)return;
    const observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting))more.current();});
    observer.observe(ref.current);
    return ()=>observer.disconnect();
  // Observed again after each page: still in view (a short page) loads the next one.
  },[total-count]);
  return <button type="button" ref={ref} className="crm-more" onClick={onMore}>Show {Math.min(SHOWN,total-count)} more of {total}</button>;
}

// clients: the CRM clients on screen (already narrowed by the board's filters).
// narrowed: a user, project or campaign filter is on, so only those clients' cards show.
// range: the shared date range (date-range.js). With a range, a card shows only if
// that customer's chat was last active inside it (`at` on the member, or
// `clientActivity` for a client with no label); a customer with no known activity
// is hidden until "All" dates is chosen.
// renderTags(client): the campaign and project pickers. onAssigned(): a customer was taken, read the clients again.
export default function LabelBoard({session,canChoose,numberLabel,admin,clients,narrowed,needle,digits,aliases,range,onOpenChat,onRemind,onMove,renderTags,onAssigned}){
  const dated=!!range && !!(range.from || range.to);
  const bounds=useMemo(()=>dated?rangeBounds(range):null,[dated,range]);
  const {data,error,change}=useLabelBoard(session);
  const [more,setMore]=useState({});
  const [drag,setDrag]=useState(null),[over,setOver]=useState(null);
  const [menu,setMenu]=useState(null);          // column id + '|' + customer key of the open label list
  const [busy,setBusy]=useState(()=>new Set()),[failure,setFailure]=useState('');
  const [taking,setTaking]=useState('');
  // How many columns are drawn, and the board itself (the sideways scroller).
  const [across,setAcross]=useState(ACROSS),strip=useRef(null);
  useEffect(()=>{setMenu(null);setFailure('');setAcross(ACROSS);if(strip.current)strip.current.scrollLeft=0;},[session]);
  useEffect(()=>{setMore({});},[session,needle,narrowed,bounds]);
  useEffect(()=>{if(!failure)return;const timer=setTimeout(()=>setFailure(''),8000);return ()=>clearTimeout(timer);},[failure]);
  // phone -> this number's clients with that phone (a customer can sit with several users).
  const byPhone=useMemo(()=>{
    const map=new Map();
    for(const client of clients??[]){
      if(client.session!==session)continue;
      const phone=String(client.phoneNumber);
      if(map.has(phone))map.get(phone).push(client);else map.set(phone,[client]);
    }
    return map;
  },[clients,session]);
  // customer key -> the labels they carry, in column order.
  const carried=useMemo(()=>{
    const map=new Map();
    for(const label of data?.labels??[])for(const member of label.members){
      const key=keyOf(member);
      if(map.has(key))map.get(key).push(label);else map.set(key,[label]);
    }
    return map;
  },[data]);
  const columns=useMemo(()=>{
    const activity=data?.clientActivity??{};
    const matches=(member,found)=>{
      if(narrowed && !found)return false;
      if(bounds){
        const at=member.at ?? (member.phone?activity[member.phone]:null);
        if(!at || !inRange(at*1000,bounds))return false;
      }
      if(!needle)return true;
      const name=member.phone?aliases[member.phone]:'';
      return (digits && (member.phone||member.lid).includes(digits)) ||
        [name,...(found??[]).flatMap(c=>[c.name,c.username,c.campaignCode,c.projectName])].some(v=>String(v??'').toLowerCase().includes(needle));
    };
    const list=(data?.labels??[]).map(label=>{
      const cards=[];
      for(const member of label.members){
        const found=member.phone?byPhone.get(member.phone):null;
        if(matches(member,found))cards.push({member,found});
      }
      return {label,cards,color:colorOf(label)};
    });
    const loose=[];
    if(data)for(const [phone,found] of byPhone)if(!carried.has(phone) && matches({phone},found))loose.push({member:{phone},found});
    loose.sort((a,b)=>a.member.phone.localeCompare(b.member.phone));
    return loose.length?[{label:{id:NONE,name:'No label',total:loose.length,members:loose},cards:loose,color:'#9aa9a1',none:true},...list]:list;
  },[data,byPhone,carried,narrowed,needle,digits,aliases,bounds]);

  // The last drawn column came into view (it is at once for the first four): draw the next four.
  const total=columns.length,drawn=Math.min(across,total);
  useEffect(()=>{
    const last=strip.current?.querySelector(':scope > .crm-column:last-of-type');
    if(!last || drawn>=total)return;
    if(typeof IntersectionObserver==='undefined'){setAcross(total);return;}
    const observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting))setAcross(count=>count+ACROSS);},{root:strip.current,rootMargin:'0px 120px'});
    observer.observe(last);
    return ()=>observer.disconnect();
  },[drawn,total,data?.at]);

  async function apply(member,add,remove){
    const key=keyOf(member);
    if(busy.has(key) || (!add.length && !remove.length))return;
    setBusy(set=>new Set(set).add(key));setFailure('');
    try{await change(member,add,remove);}
    catch(err){setFailure(err.message||'The labels could not be changed.');}
    finally{setBusy(set=>{const next=new Set(set);next.delete(key);return next;});}
  }
  function drop(event,target){
    event.preventDefault();
    const from=drag;setDrag(null);setOver(null);
    if(!from || from.column===target)return;
    const has=(carried.get(keyOf(from.member))??[]).some(label=>label.id===target);
    const keep=event.ctrlKey || event.altKey || event.metaKey;
    apply(from.member,target===NONE || has?[]:[target],from.column===NONE || (keep && target!==NONE)?[]:[from.column]);
  }
  async function take(phone){
    if(taking || !data?.account)return;
    setTaking(phone);setFailure('');
    try{
      const response=await authorizedFetch(campaignApi(session,'/api/campaign-contacts/self'),{method:'PUT',
        headers:{'Content-Type':'application/json','X-Campaign-Phone':data.account},body:JSON.stringify({phoneNumber:Number(phone)})});
      if(!response.ok){
        const body=await response.json().catch(()=>null);
        throw new Error(typeof body?.error==='string'?body.error:'The customer could not be assigned to you (HTTP '+response.status+').');
      }
      await onAssigned?.();
    }catch(err){setFailure(err.message||'The customer could not be assigned to you.');}
    finally{setTaking('');}
  }

  if(!session && !canChoose)return <div className="admin-empty"><h2>No WhatsApp number yet</h2><p>Labels belong to a WhatsApp number. They appear here once a number is available to you.</p></div>;
  if(!session)return <div className="admin-empty"><h2>Choose a WhatsApp number</h2><p>Labels belong to one WhatsApp number. Choose a number in the WhatsApp number filter above to see its labels and the customers under each.</p></div>;
  if(!data)return error?<div className="admin-msg error" role="alert">{error}</div>
    :<div className="admin-empty" aria-busy="true"><span className="admin-spin" aria-hidden="true"/>Loading labels…</div>;
  if(!data.labels.length)return <div className="admin-empty"><h2>No labels on {numberLabel||'this number'}</h2>
    <p>{admin?'Create a label in WhatsApp Business, or in the Chat tab with Manage campaigns, and add chats to it. Each label then appears here as a column.':'No WhatsApp label is available to you on this number yet.'}</p></div>;
  const labels=data.labels;
  return <>
    {error&&<div className="admin-msg error" role="alert">{error} Showing the last labels read.</div>}
    {failure&&<div className="admin-msg error" role="alert">{failure}</div>}
    <div ref={strip} className={'crm-board by-label'+(drag?' is-dragging':'')}>
      {columns.slice(0,drawn).map(({label,cards,color,none})=>{
        const limit=more[label.id]??SHOWN;
        const hidden=none?0:label.total-label.members.length;
        const target=drag && drag.column!==label.id;
        return <section key={label.id||'none'} className={'crm-column'+(none?' no-label':'')+(target && over===label.id?' over':'')} style={{'--stage':color}}
          aria-label={label.name+', '+cards.length+' customers'}
          onDragOver={target?event=>{event.preventDefault();event.dataTransfer.dropEffect=event.ctrlKey||event.altKey?'copy':'move';if(over!==label.id)setOver(label.id);}:undefined}
          onDragLeave={target?event=>{if(!event.currentTarget.contains(event.relatedTarget))setOver(current=>current===label.id?null:current);}:undefined}
          onDrop={target?event=>drop(event,label.id):undefined}>
          <header className="crm-column-head">
            <span className="crm-column-mark" aria-hidden="true"/><h2 title={label.name}>{label.name}</h2><span className="crm-count">{cards.length}</span>
            {none?<small className="crm-label-note">Clients that carry no label yet</small>
              :label.failed?<small className="crm-label-note">Could not be read just now. Trying again shortly.</small>
              :hidden>0&&<small className="crm-label-note">{admin?'Showing '+label.members.length+' of '+label.total:label.members.length+' of '+label.total+' chats here are yours'}</small>}
          </header>
          <div className="crm-cards">
            {target&&<div className="crm-drop" aria-hidden="true">{none?'Drop to remove from '+(labels.find(l=>l.id===drag.column)?.name||'the label'):'Drop to move here'}</div>}
            {cards.slice(0,limit).map(({member,found})=>{
              const phone=member.phone,client=found?.[0],key=keyOf(member);
              const name=phone?aliases[phone]:'';
              const stage=client?stageOf(client.stage):null;
              const mine=carried.get(key)??[],others=mine.filter(l=>l.id!==label.id);
              const open=menu===label.id+'|'+key,saving=busy.has(key);
              return <article key={key} className={'crm-client crm-label-card'+(drag?.key===key && drag.column===label.id?' dragging':'')+(saving?' saving':'')}
                draggable={!saving} aria-busy={saving}
                onDragStart={event=>{event.dataTransfer.effectAllowed='copyMove';event.dataTransfer.setData('text/plain',phone?'+'+phone:member.lid);setMenu(null);setDrag({member,key,column:label.id});}}
                onDragEnd={()=>{setDrag(null);setOver(null);}}>
                <div className="crm-client-top">
                  <span className="crm-avatar" aria-hidden="true">{name?name.slice(0,1).toUpperCase():<Icon name="person" size={16}/>}</span>
                  <div className="crm-client-id"><strong>{name||(phone?'+'+phone:'WhatsApp ID')}</strong><small>{name?'+'+phone:phone?'':member.lid}</small></div>
                  <div className="crm-client-tools">
                    {phone&&onOpenChat&&<button type="button" className="crm-chat" title="Open chat" aria-label={'Open chat with +'+phone} onClick={()=>onOpenChat({session,phoneNumber:phone})}><Icon name="chat" size={16}/></button>}
                    {client&&onRemind&&<button type="button" className="crm-chat crm-bulb" title="Reminders for this client" aria-label={'Reminder for +'+phone} onClick={()=>onRemind(client)}><Icon name="bulb" size={16}/></button>}
                  </div>
                </div>
                {!phone?<p className="crm-client-meta"><span>Phone number not known yet</span></p>
                :!client?<p className="crm-client-meta"><span className="crm-unassigned">{admin?'Not assigned to a user':'Not in your clients'}</span>
                  {admin&&data.account&&!narrowed&&<button type="button" className="crm-take" disabled={!!taking} onClick={()=>take(phone)}>
                    <Icon name="userPlus" size={13}/>{taking===phone?'Assigning…':'Assign to me'}</button>}</p>
                :<>
                  <p className="crm-client-meta">
                    {admin&&<span title="Assigned to"><Icon name="person" size={13}/>{found.slice(0,2).map(c=>c.name||c.username).join(', ')+(found.length>2?' +'+(found.length-2):'')}</span>}
                    {client.followUps>0&&<span className="crm-fu-badge" title="Follow-ups with this client"><Icon name="check" size={12}/>{client.followUps}</span>}
                  </p>
                  {renderTags?.(client)}
                  <div className="crm-client-foot">
                    <small><i className="crm-dot" style={{background:stage.color}}/>{stage.label}</small>
                    {onMove&&<div className="crm-steps" role="group" aria-label={'Stage of +'+phone}>
                      {STAGES.map(s=><button key={s.key} type="button" aria-pressed={client.stage===s.key} title={client.stage===s.key?s.label:'Mark as '+s.label}
                        aria-label={(client.stage===s.key?'Stage: ':'Mark as ')+s.label} style={{'--step':s.color}} onClick={()=>onMove(client,s.key)}/>)}
                    </div>}
                  </div>
                </>}
                <div className="crm-labels">
                  <button type="button" className="crm-labels-toggle" aria-expanded={open} disabled={saving}
                    title="Choose the labels of this customer" onClick={()=>setMenu(open?null:label.id+'|'+key)}>
                    <Icon name="tag" size={13}/>{saving?'Saving…':'Labels'}
                    {others.length>0&&<span className="crm-labels-also" aria-label={'Also in '+others.map(l=>l.name).join(', ')}>
                      {others.slice(0,4).map(l=><i key={l.id} title={'Also in '+l.name} style={{background:colorOf(l)}}/>)}{others.length>4&&<b>+{others.length-4}</b>}</span>}
                    <svg aria-hidden="true" width="11" height="11" viewBox="0 0 16 16"><path d={open?'m3 10 5-5 5 5':'m3 6 5 5 5-5'} fill="none" stroke="currentColor" strokeWidth="2"/></svg>
                  </button>
                  {open&&<div className="crm-labels-list" role="group" aria-label={'Labels of '+(name||(phone?'+'+phone:'this customer'))}
                    onKeyDown={event=>{if(event.key==='Escape'){event.stopPropagation();setMenu(null);}}}>
                    {labels.map(l=>{
                      const on=mine.some(m=>m.id===l.id);
                      return <label key={l.id} className={on?'on':''}>
                        <input type="checkbox" checked={on} disabled={saving} onChange={()=>apply(member,on?[]:[l.id],on?[l.id]:[])}/>
                        <i style={{background:colorOf(l)}} aria-hidden="true"/><span>{l.name}</span></label>;
                    })}
                  </div>}
                </div>
              </article>;
            })}
            {!cards.length&&!target&&<p className="crm-column-empty"><Icon name="contacts" size={22}/>{needle||narrowed?'No match here':dated&&label.total>0?'No chat active in '+rangeLabel(range):label.total>0&&!admin?'None of this label’s chats are assigned to you':'No customer carries this label yet'}</p>}
            {cards.length>limit&&<NextPage count={limit} total={cards.length} onMore={()=>setMore(m=>({...m,[label.id]:(m[label.id]??SHOWN)+SHOWN}))}/>}
          </div>
        </section>;
      })}
    </div>
  </>;
}
