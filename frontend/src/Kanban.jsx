import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {authorizedFetch} from './auth.js';
import Dropdown from './components/Dropdown.jsx';
import Icon from './components/Icon.jsx';
import {STAGES,crmApi,percent,stageOf,userOptions} from './crm.js';
import './crm.css';

// Board (CRM tab): every assigned client is a card in the column of its stage.
// Drag a card to another column, or press one of the four stage dots on the
// card (touch and keyboard). A move can be undone from the message that
// follows it. A regular user moves their own clients; an admin sees everyone's
// in their realm, can narrow the board to one user, and can move any card.
// Cards show the user's own name for a client when they have set one.
const POLL=30000,SHOWN=60;
const since=iso=>{
  if(!iso)return '';
  const days=Math.floor((Date.now()-Date.parse(iso))/86400000);
  return days<1?'today':days===1?'yesterday':days<30?days+' days ago':new Date(iso).toLocaleDateString([],{day:'numeric',month:'short',year:'numeric'});
};
export default function Kanban({id,labelledBy,admin,subtabs,onOpenChat}){
  const [user,setUser]=useState('');
  const [data,setData]=useState(null);const[error,setError]=useState('');const[search,setSearch]=useState('');
  const [dragging,setDragging]=useState(null);const[over,setOver]=useState(null);
  const [more,setMore]=useState({});
  // The card that just changed column (it pops in), and the move that can be undone.
  const [landed,setLanded]=useState(null);const[undo,setUndo]=useState(null);
  const [aliases,setAliases]=useState({});
  // The campaign codes of this realm (added by admins on the Add Campaign tab).
  const [campaigns,setCampaigns]=useState([]);
  useEffect(()=>{
    const read=()=>crmApi('/campaigns').then(body=>setCampaigns(body.campaigns)).catch(()=>{});
    read();
    authorizedFetch('/api/contact-aliases',{cache:'no-store'}).then(r=>r.ok?r.json():null).then(body=>{if(body?.aliases)setAliases(body.aliases);}).catch(()=>{});
    const poll=setInterval(()=>{if(document.visibilityState==='visible')read();},60000);
    return ()=>clearInterval(poll);
  },[]);
  const seq=useRef(0),moving=useRef(0);
  const load=useCallback(async()=>{
    const mine=++seq.current;
    try{
      const body=await crmApi('/clients'+(user?'?user='+user:''));
      // A move that is still saving would be undone on screen by an older answer.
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
  // File a client under a campaign code ('' for none).
  async function file(client,value){
    const campaignId=value===''?null:Number(value),chosen=campaigns.find(c=>c.id===campaignId);
    const put=(idValue,codeValue)=>setData(d=>d&&{...d,clients:d.clients.map(c=>c.id===client.id?{...c,campaignId:idValue,campaignCode:codeValue}:c)});
    put(campaignId,chosen?.code??null);setError('');moving.current++;
    try{await crmApi('/clients/'+client.id,{method:'PATCH',body:{campaignId}});}
    catch(err){put(client.campaignId,client.campaignCode);setError(err.message);if(err.status===404||err.status===422)load();}
    finally{moving.current--;}
  }
  const nameOf=client=>aliases[String(client.phoneNumber)];
  const digits=search.replace(/\D/g,''),needle=search.trim().toLowerCase();
  const columns=useMemo(()=>{
    const map=Object.fromEntries(STAGES.map(stage=>[stage.key,[]]));
    for(const client of data?.clients??[]){
      if(needle&&!((digits&&String(client.phoneNumber).includes(digits))||[client.name,client.username,client.campaignCode,aliases[String(client.phoneNumber)]].some(v=>String(v??'').toLowerCase().includes(needle))))continue;
      map[client.stage]?.push(client);
    }
    return map;
  },[data,needle,digits,aliases]);
  const total=data?.clients.length??0;
  const counts=useMemo(()=>Object.fromEntries(STAGES.map(stage=>[stage.key,(data?.clients??[]).filter(c=>c.stage===stage.key).length])),[data]);
  return <section id={id} role="tabpanel" aria-labelledby={labelledBy} className="admin-panel crm-panel crm-board-panel">
    {subtabs}
    <header className="admin-head">
      <div><h1>Board</h1><p>{!data?'Loading…':total+' client'+(total===1?'':'s')+' · drag a card, or press a stage dot on it'}</p></div>
      <div className="crm-filters">
        {admin&&<Dropdown variant="pill" icon="users" label="Show clients of" value={user} options={userOptions(data?.users)} onChange={setUser}/>}
        <label className="cp-search"><Icon name="search" size={16}/><span className="idle-sr">Search clients</span>
          <input type="search" value={search} placeholder={admin?'Search number, name, user or campaign':'Search number, name or campaign'} onChange={e=>setSearch(e.target.value)}/></label>
      </div>
    </header>
    {error&&<div className="admin-msg error" role="alert">{error}</div>}
    {!data?<div className="admin-empty" aria-busy="true"><span className="admin-spin" aria-hidden="true"/>Loading…</div>
    :!total?<div className="admin-empty"><h2>No clients yet</h2><p>{admin?'Assign customers to users on the Assign Contacts tab or from the chat list. Each one appears here as a card.':'Customers an admin assigns to you appear here as cards.'}</p></div>
    :<>
    {/* The whole pipeline at a glance: one strip, each stage's share. */}
    <div className="crm-pipeline" role="img" aria-label={'Pipeline: '+STAGES.map(s=>counts[s.key]+' '+s.label).join(', ')}>
      <div className="crm-pipeline-bar">{STAGES.map(stage=>counts[stage.key]>0&&<span key={stage.key} style={{flexGrow:counts[stage.key],background:stage.color}} title={stage.label+': '+counts[stage.key]}/>)}</div>
      <ul>{STAGES.map(stage=><li key={stage.key}><i className="crm-dot" style={{background:stage.color}}/>{stage.label}<strong>{counts[stage.key]}</strong><em>{percent(counts[stage.key],total)}%</em></li>)}</ul>
    </div>
    <div className={'crm-board'+(dragging?' is-dragging':'')}>
      {STAGES.map(stage=>{
        const cards=columns[stage.key],limit=more[stage.key]??SHOWN;
        const target=dragging&&dragging.stage!==stage.key;
        return <section key={stage.key} className={'crm-column'+(target?' target':'')+(target&&over===stage.key?' over':'')} style={{'--stage':stage.color}} aria-label={stage.label+', '+cards.length+' clients'}
          onDragOver={e=>{if(dragging){e.preventDefault();e.dataTransfer.dropEffect='move';if(over!==stage.key)setOver(stage.key);}}}
          onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget))setOver(null);}}
          onDrop={e=>{e.preventDefault();const card=dragging;setDragging(null);setOver(null);if(card)move(card,stage.key);}}>
          <header className="crm-column-head">
            <span className="crm-column-mark" aria-hidden="true"/><h2>{stage.label}</h2><span className="crm-count">{cards.length}</span>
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
                {onOpenChat&&<button type="button" className="crm-chat" title="Open chat" aria-label={'Open chat with +'+client.phoneNumber} onClick={()=>onOpenChat(client)}><Icon name="chat" size={16}/></button>}
              </div>
              <p className="crm-client-meta">{admin&&<span title="Assigned to"><Icon name="person" size={13}/>{client.name||client.username}</span>}
                <span title="On WhatsApp number"><Icon name="phone" size={13}/>+{client.campaignPhone}</span></p>
              <label className={'crm-campaign'+(client.campaignId?' set':'')}><Icon name="tag" size={13}/><span className="idle-sr">Campaign for +{client.phoneNumber}</span>
                <select value={client.campaignId??''} onChange={e=>file(client,e.target.value)}>
                  <option value="">No campaign</option>
                  {campaigns.map(c=><option key={c.id} value={c.id}>{c.code}</option>)}
                  {client.campaignId&&!campaigns.some(c=>c.id===client.campaignId)&&<option value={client.campaignId}>{client.campaignCode}</option>}
                </select></label>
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
    {undo&&<div className="crm-toast" role="status">
      <i className="crm-dot" style={{background:stageOf(undo.to).color}}/>
      <span><strong>{nameOf(undo.client)||'+'+undo.client.phoneNumber}</strong> moved to {stageOf(undo.to).label}</span>
      <button type="button" onClick={()=>move(undo.client,undo.from,true)}>Undo</button>
      <button type="button" className="crm-toast-close" aria-label="Dismiss" onClick={()=>setUndo(null)}><Icon name="close" size={14}/></button>
    </div>}
  </section>;
}
