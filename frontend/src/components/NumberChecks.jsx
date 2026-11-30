import Icon from './Icon.jsx';
// A tick list of WhatsApp numbers, for allotting several numbers to an admin or an Outsider.
// numbers: [{name, phone, status, disabled?, note?}] (name: the WAHA session). A number
// that cannot be chosen stays in the list, greyed out, with the reason as its note.
// value: the ticked names.
export default function NumberChecks({numbers,value,onChange,disabled=false,label='WhatsApp numbers'}){
 if(!numbers)return <p className="um-number-note" role="status">Loading numbers…</p>;
 if(!numbers.length)return <p className="um-number-note">No WhatsApp number to allot yet.</p>;
 const toggle=name=>onChange(value.includes(name)?value.filter(n=>n!==name):[...value,name]);
 return <div className="um-number-checks" role="group" aria-label={label}>
  {numbers.map(n=>{
   const on=value.includes(n.name),off=!!n.disabled&&!on;
   return <label key={n.name} className={[on&&'on',off&&'off'].filter(Boolean).join(' ')||undefined} title={off?n.note:undefined}>
    <input type="checkbox" checked={on} disabled={disabled||off} onChange={()=>toggle(n.name)}/>
    <Icon name="phone" size={14}/><span>{n.phone?'+'+n.phone:n.name}</span>
    <small>{n.note||n.name+(n.status==='WORKING'?'':' · not connected')}</small>
   </label>;
  })}
 </div>;
}
// The numbers the signed-in owner of a realm can allot to their admins: [{name, phone, status}].
export async function loadOwnNumbers(authorizedFetch,signal){
 const response=await authorizedFetch('/api/admin/whatsapp-numbers',{signal,cache:'no-store'});
 if(!response.ok)throw new Error('The WhatsApp numbers could not be loaded.');
 const body=await response.json();
 const phoneOf=row=>/^(\d+)(?::\d+)?@(?:c\.us|s\.whatsapp\.net)$/.exec(row?.me?.id||'')?.[1]||null;
 return (Array.isArray(body?.sessions)?body.sessions:[]).map(row=>({name:row.name,status:row.status,phone:phoneOf(row)}))
  .sort((a,b)=>(b.name===body.defaultSession)-(a.name===body.defaultSession)||a.name.localeCompare(b.name));
}
// The numbers the Super Admin can allot to one Outsider (ownerId: that Outsider, when
// editing one). The main number and numbers held by another Outsider are listed but
// cannot be ticked: a number belongs to one realm only.
export function outsiderChoices(numbers,ownerId){
 return (numbers??[]).map(n=>{
  const other=n.outsider&&n.outsider.id!==ownerId;
  return {name:n.name,phone:n.phone,status:n.status,disabled:!!n.main||!!other,
   note:n.main?'main number · stays with you':other?'allotted to '+(n.outsider.name||n.outsider.username):undefined};
 });
}
