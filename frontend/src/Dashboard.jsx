import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import Dropdown from './components/Dropdown.jsx';
import MyTags from './components/MyTags.jsx';
import Icon from './components/Icon.jsx';
import {colorOf,useLabelBoard} from './components/LabelBoard.jsx';
import DateRange from './components/DateRange.jsx';
import {inRange,rangeBounds,rangeLabel,useDateRange} from './date-range.js';
import {CLIENTS_CHANGED,STAGES,crmApi,crmPath,filterLabel,filterOptions,lastAnswer,percent,useCrmLists,useCrmNumber,userOptions} from './crm.js';
import './crm.css';

// Dashboard: the figures of the CRM Board. The board's columns are the WhatsApp
// labels of one number, so for a chosen number (or the only one) this shows:
// - tiles: customers carrying a label, how many of them someone handles, how many
//   nobody does (admins), how many carry several labels, and clients with no label;
// - "Customers in each label": one bar per label, largest first, in the label's
//   own colour, with a grey part for customers nobody handles yet (admins). A
//   customer with several labels counts under each, as on the board;
// - customers by label (ring) and clients per user split by label (admins): the
//   legends are the board's columns, not the four stages;
// - tables with every figure (the stage counts live there).
// It reads the same two answers as the board (the label board of the number and
// the clients list), so opening one after the other costs nothing new, and counts
// in the browser. With "All numbers" of several chosen there are no labels to
// show (labels belong to one number): the stage figures per number show instead.
// A regular user sees their own clients; an admin everyone's in their realm, and
// can narrow to one user (themselves included), campaign or project.
const POLL=30000;
// Part-to-whole ring. parts: {key,label,color,value} in order (the board's labels,
// or the four stages when no number is chosen); centre: {value,label} shown at rest.
// Segments are arcs with a small gap; hovering one shows its figure in the middle.
function Donut({parts,centre,title,active,onActive}){
  const sum=parts.reduce((n,part)=>n+part.value,0);
  const R=54,C=2*Math.PI*R,GAP=parts.filter(part=>part.value).length>1?3:0;
  let offset=0;
  const shown=active?parts.find(part=>part.key===active):null;
  return <div className="crm-donut">
    <svg viewBox="0 0 140 140" role="img" aria-label={title+': '+parts.map(part=>part.value+' '+part.label).join(', ')}>
      <circle cx="70" cy="70" r={R} fill="none" stroke="#e3ebe5" strokeWidth="16"/>
      {sum>0&&parts.map(part=>{
        const length=part.value/sum*C,start=offset;offset+=length;
        if(!length)return null;
        const arc=Math.max(Math.min(length,1.5),length-GAP);
        return <circle key={part.key} cx="70" cy="70" r={R} fill="none" stroke={part.color} strokeWidth={active===part.key?20:16}
          strokeDasharray={arc+' '+(C-arc)} strokeDashoffset={-start} transform="rotate(-90 70 70)"
          opacity={active&&active!==part.key?.35:1} onMouseEnter={()=>onActive(part.key)} onMouseLeave={()=>onActive(null)}/>;
      })}
    </svg>
    <div className="crm-donut-centre" aria-hidden="true">
      <strong>{shown?shown.value:centre.value}</strong>
      <span>{shown?shown.label+' · '+percent(shown.value,sum)+'%':centre.label}</span>
    </div>
  </div>;
}
// One stacked bar per row (a label, a user or a WhatsApp number), on one shared
// scale. parts: the segments in order ({key,label,color}); a row holds a count per
// part key, a total, a name and optionally the colour of its dot (a label's own),
// which a part without a colour takes. A client with several labels is in several
// parts, so the scale is the longest bar, not the largest total.
function Bars({rows,parts=STAGES,active,onActive}){
  const max=Math.max(1,...rows.map(row=>Math.max(row.total,parts.reduce((n,part)=>n+(row[part.key]||0),0))));
  const [tip,setTip]=useState(null);
  const box=useRef(null);
  const show=(event,row,part)=>{
    const area=box.current.getBoundingClientRect();
    setTip({x:Math.min(Math.max(event.clientX-area.left,90),area.width-90),y:event.clientY-area.top+box.current.scrollTop,
      text:row.name+' · '+part.label+': '+row[part.key]+' of '+row.total+' ('+percent(row[part.key],row.total)+'%)'});
    onActive(part.key);
  };
  return <div className="crm-bars" ref={box} onMouseLeave={()=>{setTip(null);onActive(null);}}>
    {rows.map(row=><div className="crm-bar-row" key={row.key}>
      <span className="crm-bar-name" title={row.name}>{row.dot&&<i className="crm-dot" style={{background:row.dot}}/>}{row.name}</span>
      <span className="crm-bar-track">
        {parts.map(part=>row[part.key]>0&&<span key={part.key} className="crm-bar-part" style={{width:row[part.key]/max*100+'%',background:part.color||row.dot,opacity:active&&active!==part.key?.35:1}}
          onMouseMove={event=>show(event,row,part)}/>)}
      </span>
      <span className="crm-bar-total">{row.total}</span>
    </div>)}
    {tip&&<div className="crm-tip" role="status" style={{left:tip.x,top:tip.y}}>{tip.text}</div>}
  </div>;
}
// Nobody handles the customer yet: a neutral grey, not one of the stage colours.
const OPEN={key:'open',label:'Not assigned',color:'#a9b6af'};
// A client carrying none of the number's labels: the board's "No label" column.
const NONE={key:'none',label:'No label',color:'#9aa9a1'};
const blank=()=>({total:0,new:0,interested:0,closed:0,waste:0,open:0,none:0});
export default function Dashboard({id,labelledBy,admin}){
  const [user,setUser]=useState('');
  // Admins: narrow the figures to the clients filed under one campaign code.
  // Everyone: to the clients filed under one project.
  const [campaign,setCampaign]=useState('');const[project,setProject]=useState('');
  const lists=useCrmLists(),campaigns=lists.campaigns;
  const number=useCrmNumber(),session=number.value;
  const path=crmPath('/clients',{session:session||number.target,user,campaign,project});
  // Opened again: what it showed last, at once (refreshed right after).
  const [data,setData]=useState(()=>lastAnswer(path));const[error,setError]=useState('');const[updated,setUpdated]=useState(0);
  const [active,setActive]=useState(null);
  const seq=useRef(0);
  const load=useCallback(async()=>{
    const mine=++seq.current;
    try{
      const body=await crmApi(path);
      if(mine!==seq.current)return;
      setData(body);setError('');setUpdated(Date.now());
    }catch(err){
      if(mine!==seq.current)return;
      // The chosen user, campaign, project or number was removed: back to everything.
      if(err.status===400&&(user||campaign||project||session)){setUser('');setCampaign('');setProject('');number.choose('');return;}
      setError(err.message);
    }
  },[path,user,campaign,project,session,number.choose]);
  useEffect(()=>{
    load();
    const poll=setInterval(()=>{if(document.visibilityState==='visible')load();},POLL);
    window.addEventListener(CLIENTS_CHANGED,load);
    return ()=>{clearInterval(poll);window.removeEventListener(CLIENTS_CHANGED,load);};
  },[load]);
  // Labels belong to one number: the chosen one, or the only one this person has.
  const target=number.target,narrowed=!!(user||campaign||project);
  const board=useLabelBoard(target);
  // The shared dates (date-range.js): with one number chosen, only customers whose chat
  // was last active inside them are counted, as on the board. Across all numbers there
  // is no chat activity to go by, so every client counts and a note says so.
  const range=useDateRange(),dated=!!(range.from||range.to)&&!!target;
  const bounds=useMemo(()=>dated?rangeBounds(range):null,[dated,range]);
  // Everyone at once: compare the users. One person: compare their WhatsApp numbers.
  const perUser=admin&&!user;
  const figures=useMemo(()=>{
    if(!data)return null;
    const totals=blank(),byUser=new Map(),byNumber=new Map(),byPhone=new Map();
    if(bounds && !board.data)return null;
    // phone -> when the chat was last active (seconds), from the board answer.
    const activity=new Map(Object.entries(board.data?.clientActivity??{}));
    for(const label of board.data?.labels??[])for(const member of label.members)if(member.phone && member.at)activity.set(member.phone,member.at);
    const active=id=>{const at=activity.get(id);return !!at && inRange(at*1000,bounds);};
    // phone -> the labels the customer carries on this number ('label:<id>' keys).
    const tagged=new Map();
    if(target && board.data)for(const label of board.data.labels)for(const member of label.members){
      if(!member.phone || (bounds && !(member.at && inRange(member.at*1000,bounds))))continue;
      if(!tagged.has(member.phone))tagged.set(member.phone,[]);
      tagged.get(member.phone).push('label:'+label.id);
    }
    for(const row of data.clients){
      if(bounds && !active(String(row.phoneNumber)))continue;
      const stage=STAGES.some(s=>s.key===row.stage)?row.stage:'new';
      const tags=row.session===target?tagged.get(String(row.phoneNumber)):null;
      const add=(map,key,make)=>{
        if(!map.has(key))map.set(key,{...blank(),...make()});
        const item=map.get(key);item.total++;item[stage]++;
        if(tags)for(const tag of tags)item[tag]=(item[tag]||0)+1;else item.none++;
      };
      totals.total++;totals[stage]++;
      add(byUser,row.userId,()=>({key:row.userId,name:row.name||row.username,username:row.username}));
      add(byNumber,row.session,()=>({key:row.session,name:row.campaignPhone?'+'+row.campaignPhone:row.session}));
      // The board shows a customer's first client row; the figures follow it.
      if(row.session===target && !byPhone.has(String(row.phoneNumber)))byPhone.set(String(row.phoneNumber),stage);
    }
    const sorted=map=>[...map.values()].sort((a,b)=>b.total-a.total);
    let labels=null,summary=null;
    if(target && board.data){
      const seen=new Map();
      labels=board.data.labels.map(label=>{
        const row={...blank(),key:label.id,name:label.name,dot:colorOf(label),failed:label.failed};
        for(const member of label.members){
          const stage=member.phone?byPhone.get(member.phone):undefined;
          // Narrowed to a user, campaign or project: only their clients count, as on the board.
          if(!stage && (narrowed || !admin))continue;
          if(bounds && !(member.at && inRange(member.at*1000,bounds)))continue;
          row.total++;row[stage||'open']++;
          const id=member.phone||'lid:'+member.lid;
          seen.set(id,(seen.get(id)||0)+1);
        }
        row.assigned=row.total-row.open;
        return row;
      });
      let handled=0,several=0,loose=0;
      for(const [id,count] of seen){if(byPhone.has(id))handled++;if(count>1)several++;}
      for(const phone of byPhone.keys())if(!seen.has(phone))loose++;
      summary={customers:seen.size,handled,open:seen.size-handled,several,loose,labels:labels.length};
      labels.sort((a,b)=>b.total-a.total||a.name.localeCompare(b.name));
    }
    return {totals,byUser:sorted(byUser),byNumber:sorted(byNumber),labels,summary};
  },[data,board.data,target,narrowed,admin,bounds]);
  const totals=figures?.totals,labels=figures?.labels,summary=figures?.summary;
  const rows=perUser?figures?.byUser:figures?.byNumber;
  const chosen=data?.users?.find(u=>String(u.id)===user);
  const showOpen=admin&&!narrowed;
  // The legends follow the board's columns: the number's labels, then "No label".
  // Without a number chosen (or its labels unread) there are none: the stages show.
  const byLabel=useMemo(()=>labels?[...labels.filter(row=>row.total>0).map(row=>({key:'label:'+row.key,label:row.name,color:row.dot,value:row.total})),
    ...(summary.loose?[{...NONE,value:summary.loose}]:[])]:null,[labels,summary]);
  const ring=byLabel??STAGES.map(stage=>({...stage,value:totals?.[stage.key]??0}));
  const ringSum=ring.reduce((n,part)=>n+part.value,0);
  const rowParts=byLabel?[...byLabel.filter(part=>part.key!==NONE.key),NONE]:STAGES;
  const held={key:'assigned',label:admin?'Assigned to a user':'Your clients'};
  const parts=showOpen?[held,OPEN]:[held];
  const who=admin?(user?'this user':'a user'):'you';
  return <section id={id} role="tabpanel" aria-labelledby={labelledBy} className="admin-panel crm-panel">
    <header className="admin-head">
      <div><h1>Dashboard</h1><p>{!data?'Loading…':(admin?(chosen?chosen.name+'’s clients':'Clients of all users')+(campaign?' · '+filterLabel('campaigns',campaigns,campaign):''):'Your clients')+(data&&session?' on '+number.label:'')+(data&&project?' · '+filterLabel('projects',lists.projects,project):'')}{updated>0&&<span> · Updated {new Date(updated).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}</span>}</p></div>
      <div className="crm-filters">
        {number.shown&&<Dropdown variant="pill" icon="phone" label="WhatsApp number" value={session} options={number.options} onChange={number.choose}/>}
        {admin&&<Dropdown variant="pill" icon="users" label="Show clients of" value={user} options={userOptions(data?.users)} onChange={setUser}/>}
        {admin&&<Dropdown variant="pill" icon="tag" label="Campaign" value={campaign} onChange={setCampaign} options={filterOptions('campaigns',campaigns)}/>}
        {admin&&<Dropdown variant="pill" icon="folder" label="Project" value={project} onChange={setProject} options={filterOptions('projects',lists.projects)}/>}
        <DateRange compact about="customers"/>
        <button type="button" className="admin-refresh" onClick={load}>Refresh</button>
      </div>
    </header>
    {!admin&&<MyTags lists={lists} value={{projects:project,campaigns:campaign}} onChange={(kind,id)=>kind==='projects'?setProject(id):setCampaign(id)}/>}
    {error&&<div className="admin-msg error" role="alert">{error}</div>}
    {target&&board.error&&<div className="admin-msg error" role="alert">{board.error}{board.data?' Showing the last labels read.':''}</div>}
    {!figures||(target&&!board.data&&!board.error)?<div className="admin-empty" aria-busy="true"><span className="admin-spin" aria-hidden="true"/>Loading…</div>:<>
      {summary?<div className="crm-tiles">
        <div className="crm-tile total"><span className="crm-tile-label"><Icon name="tag" size={15}/>Customers with a label</span><strong>{summary.customers}</strong>
          <small>in {summary.labels} label{summary.labels===1?'':'s'} of {number.targetLabel}</small></div>
        <div className="crm-tile"><span className="crm-tile-label"><Icon name="person" size={14}/>{admin?'Assigned':'Your clients'}</span><strong>{summary.handled}</strong>
          <small>{showOpen?percent(summary.handled,summary.customers)+'% handled by a user':'carrying a label'}</small></div>
        {showOpen&&<div className={'crm-tile'+(active==='open'?' on':'')} onMouseEnter={()=>setActive('open')} onMouseLeave={()=>setActive(null)}>
          <span className="crm-tile-label"><i className="crm-dot" style={{background:OPEN.color}}/>Not assigned</span><strong>{summary.open}</strong>
          <small>{percent(summary.open,summary.customers)}% wait for a user</small></div>}
        <div className="crm-tile"><span className="crm-tile-label"><Icon name="tag" size={14}/>Several labels</span><strong>{summary.several}</strong>
          <small>carry more than one</small></div>
        <div className="crm-tile"><span className="crm-tile-label"><i className="crm-dot" style={{background:'#9aa9a1'}}/>No label</span><strong>{summary.loose}</strong>
          <small>client{summary.loose===1?'':'s'} of {who} without one</small></div>
        {!showOpen&&<div className={'crm-tile'+(active==='closed'?' on':'')} onMouseEnter={()=>setActive('closed')} onMouseLeave={()=>setActive(null)}>
          <span className="crm-tile-label"><i className="crm-dot" style={{background:STAGES[2].color}}/>Closed</span><strong>{totals.closed}</strong>
          <small>{percent(totals.closed,totals.total)}% of {totals.total} client{totals.total===1?'':'s'}</small></div>}
      </div>
      :<div className="crm-tiles">
        <div className="crm-tile total"><span className="crm-tile-label"><Icon name="contacts" size={15}/>Total clients</span><strong>{totals.total}</strong>
          <small>{perUser?'assigned to '+figures.byUser.length+' user'+(figures.byUser.length===1?'':'s'):'assigned to '+who}</small></div>
        {STAGES.map(stage=><div key={stage.key} className={'crm-tile'+(active===stage.key?' on':'')} onMouseEnter={()=>setActive(stage.key)} onMouseLeave={()=>setActive(null)}>
          <span className="crm-tile-label"><i className="crm-dot" style={{background:stage.color}}/>{stage.label}</span>
          <strong>{totals[stage.key]}</strong><small>{percent(totals[stage.key],totals.total)}% of total</small></div>)}
      </div>}
      {!target&&number.shown&&<div className="admin-msg" role="note">Labels belong to one WhatsApp number. Choose a number above to see its labels; these are the figures of all numbers together{range.from||range.to?', for every date (the dates apply once a number is chosen)':''}.</div>}
      {dated&&<div className="admin-msg" role="note">Counting customers whose chat was last active in {rangeLabel(range)}. Choose All in the dates to count everyone.</div>}
      <div className="crm-charts">
        {labels&&<article className="crm-card wide">
          <h2>Customers in each label</h2>
          {!labels.length?<p className="crm-card-empty">{admin?'This number has no labels yet. Create one in WhatsApp Business or in the Chat tab (Manage campaigns).':'No label is available to you on this number yet.'}</p>
          :!summary.customers?<p className="crm-card-empty">{narrowed?'No client matching these filters carries a label.':admin?'No customer carries a label yet. Add chats to a label in the Chat tab or on the CRM Board.':'None of your clients carries a label yet.'}</p>
          :<>
            <Bars rows={labels} parts={parts} active={active} onActive={setActive}/>
            <ul className="crm-key">{showOpen&&<><li><i className="crm-dot" style={{background:(labels.find(row=>row.assigned>0)||labels[0]).dot}}/>{held.label} (in the label’s colour)</li>
              <li><i className="crm-dot" style={{background:OPEN.color}}/>{OPEN.label}</li></>}
              <li className="crm-key-note">A customer with several labels is counted under each.</li></ul>
          </>}
        </article>}
        {ringSum>0&&<article className="crm-card">
          <h2>{byLabel?'Customers by label on '+number.targetLabel:'Clients by stage'}</h2>
          <div className="crm-stage-chart">
            <Donut parts={ring} title={byLabel?'Customers by label':'Clients by stage'} centre={byLabel?{value:summary.customers+summary.loose,label:'Customers'}:{value:totals.total,label:'Total clients'}} active={active} onActive={setActive}/>
            <ul className="crm-legend">{ring.map(part=><li key={part.key} className={active===part.key?'on':undefined} onMouseEnter={()=>setActive(part.key)} onMouseLeave={()=>setActive(null)}>
              <i className="crm-dot" style={{background:part.color}}/><span title={part.label}>{part.label}</span><strong>{part.value}</strong><em>{percent(part.value,ringSum)}%</em></li>)}</ul>
          </div>
          {byLabel&&summary.several>0&&<p className="crm-card-note">A customer with several labels is counted under each, so the shares are of {ringSum} label places.</p>}
        </article>}
        {totals.total>0&&(perUser||!target)&&<article className="crm-card">
          <h2>{perUser?'Clients per user':'Clients per WhatsApp number'}</h2>
          <Bars rows={rows} parts={rowParts} active={active} onActive={setActive}/>
          <ul className="crm-key" aria-hidden="true">{rowParts.map(part=><li key={part.key}><i className="crm-dot" style={{background:part.color}}/>{part.label}</li>)}</ul>
        </article>}
        {labels&&labels.length>0&&<article className="crm-card wide">
          <h2>Figures per label</h2>
          <div className="crm-table-wrap"><table className="crm-table">
            <thead><tr><th scope="col">Label</th><th scope="col">Customers</th>{showOpen&&<th scope="col">Assigned</th>}{showOpen&&<th scope="col">Not assigned</th>}
              {STAGES.map(stage=><th scope="col" key={stage.key}>{stage.label}</th>)}<th scope="col">Closed rate</th></tr></thead>
            <tbody>{labels.map(row=><tr key={row.key}>
              <th scope="row"><i className="crm-dot" style={{background:row.dot}}/> {row.name}{row.failed&&<small> could not be read just now</small>}</th><td>{row.total}</td>
              {showOpen&&<td>{row.assigned}</td>}{showOpen&&<td>{row.open}</td>}
              {STAGES.map(stage=><td key={stage.key}>{row[stage.key]}</td>)}<td>{percent(row.closed,row.assigned)}%</td></tr>)}</tbody>
            <tfoot><tr><th scope="row">All{target?' on '+number.targetLabel:''} <small>each customer counted once{summary.loose?', '+summary.loose+' without a label':''}</small></th><td>{summary.customers+summary.loose}</td>
              {showOpen&&<td>{totals.total}</td>}{showOpen&&<td>{summary.open}</td>}
              {STAGES.map(stage=><td key={stage.key}>{totals[stage.key]}</td>)}<td>{percent(totals.closed,totals.total)}%</td></tr></tfoot>
          </table></div>
        </article>}
        {totals.total>0&&(perUser||!target)&&rows.length>1&&<article className="crm-card wide">
          <h2>{perUser?'Figures per user':'Figures per WhatsApp number'}</h2>
          <div className="crm-table-wrap"><table className="crm-table">
            <thead><tr><th scope="col">{perUser?'User':'WhatsApp number'}</th><th scope="col">Total</th>{STAGES.map(stage=><th scope="col" key={stage.key}>{stage.label}</th>)}<th scope="col">Closed rate</th></tr></thead>
            <tbody>{rows.map(row=><tr key={row.key}>
              <th scope="row">{row.name}{perUser&&<small> @{row.username}</small>}</th><td>{row.total}</td>
              {STAGES.map(stage=><td key={stage.key}>{row[stage.key]}</td>)}<td>{percent(row.closed,row.total)}%</td></tr>)}</tbody>
            <tfoot><tr><th scope="row">All</th><td>{totals.total}</td>{STAGES.map(stage=><td key={stage.key}>{totals[stage.key]}</td>)}<td>{percent(totals.closed,totals.total)}%</td></tr></tfoot>
          </table></div>
        </article>}
      </div>
      {!totals.total&&!summary?.customers&&<div className="admin-empty"><h2>{narrowed||session?'No clients match':'No clients yet'}</h2><p>{narrowed?'File clients under a campaign or project on the CRM board, or choose another filter.':admin?'Clients appear here once customers are assigned to users (Assign Contacts, the chat list, or Assign to me on the board).':'Customers assigned to you appear here.'}</p></div>}
    </>}
  </section>;
}
