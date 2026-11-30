import Icon from './Icon.jsx';
// A tick list of WhatsApp numbers, for allotting numbers to an admin.
// numbers: [{name, phone, status}] (name: the WAHA session); value: the ticked names.
export default function NumberChecks({numbers,value,onChange,disabled=false,label='WhatsApp numbers'}){
 if(!numbers)return <p className="um-number-note" role="status">Loading numbers…</p>;
 if(!numbers.length)return <p className="um-number-note">No WhatsApp number to allot yet.</p>;
 const toggle=name=>onChange(value.includes(name)?value.filter(n=>n!==name):[...value,name]);
 return <div className="um-number-checks" role="group" aria-label={label}>
  {numbers.map(n=><label key={n.name} className={value.includes(n.name)?'on':undefined}>
   <input type="checkbox" checked={value.includes(n.name)} disabled={disabled} onChange={()=>toggle(n.name)}/>
   <Icon name="phone" size={14}/><span>{n.phone?'+'+n.phone:n.name}</span>
   <small>{n.name}{n.status==='WORKING'?'':' · not connected'}</small>
  </label>)}
 </div>;
}
// The numbers the signed-in owner of a realm can allot: [{name, phone, status}].
export async function loadOwnNumbers(authorizedFetch,signal){
 const response=await authorizedFetch('/api/admin/whatsapp-numbers',{signal,cache:'no-store'});
 if(!response.ok)throw new Error('The WhatsApp numbers could not be loaded.');
 const body=await response.json();
 const phoneOf=row=>/^(\d+)(?::\d+)?@(?:c\.us|s\.whatsapp\.net)$/.exec(row?.me?.id||'')?.[1]||null;
 return (Array.isArray(body?.sessions)?body.sessions:[]).map(row=>({name:row.name,status:row.status,phone:phoneOf(row)}))
  .sort((a,b)=>(b.name===body.defaultSession)-(a.name===body.defaultSession)||a.name.localeCompare(b.name));
}
