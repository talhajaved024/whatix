import {useCallback,useEffect,useRef,useState} from 'react';
import Dropdown from './components/Dropdown.jsx';
import MyTags from './components/MyTags.jsx';
import Icon from './components/Icon.jsx';
import {STAGES,crmApi,crmPath,filterLabel,filterOptions,lastAnswer,percent,useCrmLists,useCrmNumber,userOptions} from './crm.js';
import './crm.css';

// Dashboard: how many clients are assigned and how far they have got (New,
// Interested, Closed, Waste). A regular user sees their own clients; an admin
// sees everyone's in their realm and can narrow it to one user or campaign.
// A regular user narrows it with their own campaigns and projects (MyTags).
// Everyone with more than one WhatsApp number narrows it to one of them (the
// number lookup; it starts on the number open in the chat).
const POLL=30000;
// Part-to-whole of the four stages. Segments are arcs of one ring with a small
// gap between them; hovering (or focusing) a stage shows its figure in the middle.
function Donut({totals,active,onActive}){
  const R=54,C=2*Math.PI*R,GAP=totals.total&&STAGES.filter(s=>totals[s.key]).length>1?3:0;
  let offset=0;
  const shown=active?STAGES.find(s=>s.key===active):null;
  return <div className="crm-donut">
    <svg viewBox="0 0 140 140" role="img" aria-label={'Clients by stage: '+STAGES.map(s=>totals[s.key]+' '+s.label).join(', ')}>
      <circle cx="70" cy="70" r={R} fill="none" stroke="#e3ebe5" strokeWidth="16"/>
      {totals.total>0&&STAGES.map(stage=>{
        const length=totals[stage.key]/totals.total*C,start=offset;offset+=length;
        if(!length)return null;
        return <circle key={stage.key} cx="70" cy="70" r={R} fill="none" stroke={stage.color} strokeWidth={active===stage.key?20:16}
          strokeDasharray={Math.max(0,length-GAP)+' '+(C-Math.max(0,length-GAP))} strokeDashoffset={-start} transform="rotate(-90 70 70)"
          opacity={active&&active!==stage.key?.35:1} onMouseEnter={()=>onActive(stage.key)} onMouseLeave={()=>onActive(null)}/>;
      })}
    </svg>
    <div className="crm-donut-centre" aria-hidden="true">
      <strong>{shown?totals[shown.key]:totals.total}</strong>
      <span>{shown?shown.label+' · '+percent(totals[shown.key],totals.total)+'%':'Total clients'}</span>
    </div>
  </div>;
}
// One stacked bar per user (or per WhatsApp number), longest first, on one shared scale.
function Bars({rows,label,active,onActive}){
  const max=Math.max(1,...rows.map(row=>row.total));
  const [tip,setTip]=useState(null);
  const box=useRef(null);
  const show=(event,row,stage)=>{
    const area=box.current.getBoundingClientRect();
    setTip({x:event.clientX-area.left,y:event.clientY-area.top,text:label(row)+' · '+stage.label+': '+row[stage.key]+' of '+row.total+' ('+percent(row[stage.key],row.total)+'%)'});
    onActive(stage.key);
  };
  return <div className="crm-bars" ref={box} onMouseLeave={()=>{setTip(null);onActive(null);}}>
    {rows.map(row=><div className="crm-bar-row" key={row.userId??row.session}>
      <span className="crm-bar-name" title={label(row)}>{label(row)}</span>
      <span className="crm-bar-track">
        {STAGES.map(stage=>row[stage.key]>0&&<span key={stage.key} className="crm-bar-part" style={{width:row[stage.key]/max*100+'%',background:stage.color,opacity:active&&active!==stage.key?.35:1}}
          onMouseMove={event=>show(event,row,stage)}/>)}
      </span>
      <span className="crm-bar-total">{row.total}</span>
    </div>)}
    {tip&&<div className="crm-tip" role="status" style={{left:tip.x,top:tip.y}}>{tip.text}</div>}
  </div>;
}
export default function Dashboard({id,labelledBy,admin}){
  const [user,setUser]=useState('');
  // Admins: narrow the figures to the clients filed under one campaign code.
  // Everyone: to the clients filed under one project.
  const [campaign,setCampaign]=useState('');const[project,setProject]=useState('');
  const lists=useCrmLists(),campaigns=lists.campaigns;
  const number=useCrmNumber(),session=number.value;
  const path=crmPath('/summary',{session,user,campaign,project});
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
    return ()=>clearInterval(poll);
  },[load]);
  const totals=data?.totals;
  // Everyone at once: compare the users. One person: compare their WhatsApp numbers.
  const perUser=admin&&!user;
  const rows=perUser?data?.byUser:data?.byNumber;
  const rowLabel=perUser?row=>row.name:row=>row.phone?'+'+row.phone:row.session;
  const chosen=data?.users?.find(u=>String(u.id)===user);
  return <section id={id} role="tabpanel" aria-labelledby={labelledBy} className="admin-panel crm-panel">
    <header className="admin-head">
      <div><h1>Dashboard</h1><p>{!data?'Loading…':(admin?(chosen?chosen.name+'’s clients':'Clients of all users')+(campaign?' · '+filterLabel('campaigns',campaigns,campaign):''):'Your clients')+(data&&session?' on '+number.label:'')+(data&&project?' · '+filterLabel('projects',lists.projects,project):'')}{updated>0&&<span> · Updated {new Date(updated).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}</span>}</p></div>
      <div className="crm-filters">
        {number.shown&&<Dropdown variant="pill" icon="phone" label="WhatsApp number" value={session} options={number.options} onChange={number.choose}/>}
        {admin&&<Dropdown variant="pill" icon="users" label="Show clients of" value={user} options={userOptions(data?.users)} onChange={setUser}/>}
        {admin&&<Dropdown variant="pill" icon="tag" label="Campaign" value={campaign} onChange={setCampaign} options={filterOptions('campaigns',campaigns)}/>}
        {admin&&<Dropdown variant="pill" icon="folder" label="Project" value={project} onChange={setProject} options={filterOptions('projects',lists.projects)}/>}
        <button type="button" className="admin-refresh" onClick={load}>Refresh</button>
      </div>
    </header>
    {!admin&&<MyTags lists={lists} value={{projects:project,campaigns:campaign}} onChange={(kind,id)=>kind==='projects'?setProject(id):setCampaign(id)}/>}
    {error&&<div className="admin-msg error" role="alert">{error}</div>}
    {!data?<div className="admin-empty" aria-busy="true"><span className="admin-spin" aria-hidden="true"/>Loading…</div>:<>
      <div className="crm-tiles">
        <div className="crm-tile total"><span className="crm-tile-label"><Icon name="contacts" size={15}/>Total clients</span><strong>{totals.total}</strong>
          <small>{admin&&!user?'assigned to '+data.byUser.length+' user'+(data.byUser.length===1?'':'s'):'assigned'+(admin?' to this user':' to you')}</small></div>
        {STAGES.map(stage=><div key={stage.key} className={'crm-tile'+(active===stage.key?' on':'')} onMouseEnter={()=>setActive(stage.key)} onMouseLeave={()=>setActive(null)}>
          <span className="crm-tile-label"><i className="crm-dot" style={{background:stage.color}}/>{stage.label}</span>
          <strong>{totals[stage.key]}</strong><small>{percent(totals[stage.key],totals.total)}% of total</small></div>)}
      </div>
      {!totals.total?<div className="admin-empty"><h2>{campaign||project||session?'No clients match':'No clients yet'}</h2><p>{campaign||project?'File clients under a campaign or project on the CRM board, or choose another filter.':session?'No client is assigned on '+number.label+'. Choose another WhatsApp number, or All numbers.':admin?'Clients appear here once customers are assigned to users on the Assign Contacts tab or from the chat list.':'Clients appear here once an admin assigns customers to you.'}</p></div>
      :<div className="crm-charts">
        <article className="crm-card">
          <h2>Clients by stage</h2>
          <div className="crm-stage-chart">
            <Donut totals={totals} active={active} onActive={setActive}/>
            <ul className="crm-legend">{STAGES.map(stage=><li key={stage.key} className={active===stage.key?'on':undefined} onMouseEnter={()=>setActive(stage.key)} onMouseLeave={()=>setActive(null)}>
              <i className="crm-dot" style={{background:stage.color}}/><span>{stage.label}</span><strong>{totals[stage.key]}</strong><em>{percent(totals[stage.key],totals.total)}%</em></li>)}</ul>
          </div>
        </article>
        <article className="crm-card">
          <h2>{perUser?'Clients per user':'Clients per WhatsApp number'}</h2>
          <Bars rows={rows} label={rowLabel} active={active} onActive={setActive}/>
          <ul className="crm-key" aria-hidden="true">{STAGES.map(stage=><li key={stage.key}><i className="crm-dot" style={{background:stage.color}}/>{stage.label}</li>)}</ul>
        </article>
        <article className="crm-card wide">
          <h2>{perUser?'Figures per user':'Figures per WhatsApp number'}</h2>
          <div className="crm-table-wrap"><table className="crm-table">
            <thead><tr><th scope="col">{perUser?'User':'WhatsApp number'}</th><th scope="col">Total</th>{STAGES.map(stage=><th scope="col" key={stage.key}>{stage.label}</th>)}<th scope="col">Closed rate</th></tr></thead>
            <tbody>{rows.map(row=><tr key={row.userId??row.session}>
              <th scope="row">{rowLabel(row)}{perUser&&<small> @{row.username}</small>}</th><td>{row.total}</td>
              {STAGES.map(stage=><td key={stage.key}>{row[stage.key]}</td>)}<td>{percent(row.closed,row.total)}%</td></tr>)}</tbody>
            {rows.length>1&&<tfoot><tr><th scope="row">All</th><td>{totals.total}</td>{STAGES.map(stage=><td key={stage.key}>{totals[stage.key]}</td>)}<td>{percent(totals.closed,totals.total)}%</td></tr></tfoot>}
          </table></div>
        </article>
      </div>}
    </>}
  </section>;
}
