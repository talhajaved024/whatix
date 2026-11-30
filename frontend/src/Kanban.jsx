import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import Dropdown from './components/Dropdown.jsx';
import Icon from './components/Icon.jsx';
import {STAGES,crmApi,userOptions} from './crm.js';
import './crm.css';

// Kanban board: every assigned client is a card in the column of its stage.
// Drag a card to another column, or use the card's "Move to" list (touch and
// keyboard). A regular user moves their own clients; an admin sees everyone's
// in their realm, can narrow the board to one user, and can move any card.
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
  // The campaign codes of this realm (added by admins on the Add Campaign tab).
  const [campaigns,setCampaigns]=useState([]);
  useEffect(()=>{
    const read=()=>crmApi('/campaigns').then(body=>setCampaigns(body.campaigns)).catch(()=>{});
    read();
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
  async function move(client,stage){
    if(client.stage===stage)return;
    const before=client.stage;
    const put=(to,at)=>setData(d=>d&&{...d,clients:d.clients.map(c=>c.id===client.id?{...c,stage:to,stageAt:at??c.stageAt}:c)});
    put(stage,new Date().toISOString());setError('');moving.current++;
    try{await crmApi('/clients/'+client.id,{method:'PATCH',body:{stage}});}
    catch(err){put(before,client.stageAt);setError(err.message);if(err.status===404)load();}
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
  const digits=search.replace(/\D/g,''),needle=search.trim().toLowerCase();
  const columns=useMemo(()=>{
    const map=Object.fromEntries(STAGES.map(stage=>[stage.key,[]]));
    for(const client of data?.clients??[]){
      if(needle&&!((digits&&String(client.phoneNumber).includes(digits))||String(client.name??'').toLowerCase().includes(needle)||client.username.toLowerCase().includes(needle)||String(client.campaignCode??'').toLowerCase().includes(needle)))continue;
      map[client.stage]?.push(client);
    }
    return map;
  },[data,needle,digits]);
  const total=data?.clients.length??0;
  return <section id={id} role="tabpanel" aria-labelledby={labelledBy} className="admin-panel crm-panel crm-board-panel">
    {subtabs}
    <header className="admin-head">
      <div><h1>Board</h1><p>{!data?'Loading…':total+' client'+(total===1?'':'s')+' · drag a card to change its stage'}</p></div>
      <div className="crm-filters">
        {admin&&<Dropdown variant="pill" icon="users" label="Show clients of" value={user} options={userOptions(data?.users)} onChange={setUser}/>}
        <label className="cp-search"><Icon name="search" size={16}/><span className="idle-sr">Search clients</span>
          <input type="search" value={search} placeholder={admin?'Search number, user or campaign':'Search number or campaign'} onChange={e=>setSearch(e.target.value)}/></label>
      </div>
    </header>
    {error&&<div className="admin-msg error" role="alert">{error}</div>}
    {!data?<div className="admin-empty" aria-busy="true"><span className="admin-spin" aria-hidden="true"/>Loading…</div>
    :!total?<div className="admin-empty"><h2>No clients yet</h2><p>{admin?'Assign customers to users on the Assign Contacts tab or from the chat list. Each one appears here as a card.':'Customers an admin assigns to you appear here as cards.'}</p></div>
    :<div className="crm-board">
      {STAGES.map(stage=>{
        const cards=columns[stage.key],limit=more[stage.key]??SHOWN;
        return <section key={stage.key} className={'crm-column'+(over===stage.key&&dragging&&dragging.stage!==stage.key?' over':'')} aria-label={stage.label+', '+cards.length+' clients'}
          onDragOver={e=>{if(dragging){e.preventDefault();e.dataTransfer.dropEffect='move';if(over!==stage.key)setOver(stage.key);}}}
          onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget))setOver(null);}}
          onDrop={e=>{e.preventDefault();const card=dragging;setDragging(null);setOver(null);if(card)move(card,stage.key);}}>
          <header className="crm-column-head" style={{'--stage':stage.color}}>
            <i className="crm-dot" style={{background:stage.color}}/><h2>{stage.label}</h2><span className="crm-count">{cards.length}</span>
            <small>{stage.hint}</small>
          </header>
          <div className="crm-cards">
            {cards.slice(0,limit).map(client=><article key={client.id} className={'crm-client'+(dragging?.id===client.id?' dragging':'')} draggable
              onDragStart={e=>{e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain','+'+client.phoneNumber);setDragging(client);}}
              onDragEnd={()=>{setDragging(null);setOver(null);}}>
              <div className="crm-client-top"><strong>+{client.phoneNumber}</strong>
                {onOpenChat&&<button type="button" className="row-icon" title="Open chat" aria-label={'Open chat with +'+client.phoneNumber} onClick={()=>onOpenChat(client)}><Icon name="chat" size={16}/></button>}</div>
              <p className="crm-client-meta">{admin&&<span><Icon name="person" size={13}/>{client.name||client.username}</span>}
                <span><Icon name="phone" size={13}/>+{client.campaignPhone}</span></p>
              <label className="crm-campaign"><Icon name="tag" size={13}/><span className="idle-sr">Campaign for +{client.phoneNumber}</span>
                <select value={client.campaignId??''} onChange={e=>file(client,e.target.value)}>
                  <option value="">No campaign</option>
                  {campaigns.map(c=><option key={c.id} value={c.id}>{c.code}</option>)}
                  {client.campaignId&&!campaigns.some(c=>c.id===client.campaignId)&&<option value={client.campaignId}>{client.campaignCode}</option>}
                </select></label>
              <div className="crm-client-foot">
                <small>{client.stageAt?stage.label+' since '+since(client.stageAt):'Assigned '+since(client.assignedAt)}</small>
                <label className="crm-move"><span className="idle-sr">Move +{client.phoneNumber} to</span>
                  <select value={client.stage} onChange={e=>move(client,e.target.value)}>{STAGES.map(s=><option key={s.key} value={s.key}>{s.label}</option>)}</select></label>
              </div>
            </article>)}
            {!cards.length&&<p className="crm-column-empty">{needle?'No match':'Drop a client here'}</p>}
            {cards.length>limit&&<button type="button" className="crm-more" onClick={()=>setMore(m=>({...m,[stage.key]:limit+SHOWN}))}>Show {Math.min(SHOWN,cards.length-limit)} more of {cards.length}</button>}
          </div>
        </section>;
      })}
    </div>}
  </section>;
}
