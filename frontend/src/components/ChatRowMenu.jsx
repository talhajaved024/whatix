import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import Initials from './Initials.jsx';
import Icon from './Icon.jsx';

// The button at the end of a chat-list row, and the menu it opens. Up to three
// parts, each shown only to who may use it:
// - pin: put this chat at the top of the signed-in person's own list, or take it
//   back out (everyone).
// - read: mark the chat unread again for the signed-in person only, or read (everyone,
//   when the server keeps per-person read state: chat-reads.js).
// - assign (admins, a customer with a known phone): who handles the customer in the
//   open WhatsApp number. Picking a user assigns the customer to them, or moves it
//   to them if someone else had it (the others lose it); picking a user who already
//   has the customer takes it away from them again.
// - labels: the WhatsApp Business labels of this customer, as a tick list. Ticking
//   adds a label, unticking removes it, so a customer can carry several or be moved
//   from one to another. A regular user sees only the labels given to them, on their
//   own customers; the server checks it again.
// The button shows who handles the customer (admins) and a dot per label carried.
// The menu renders into <body> so the scrolling chat list never clips it.
export default function ChatRowMenu({number,customer,pin,read,assign,labels,disabled=false}){
  const chip=useRef(null),list=useRef(null);
  const [open,setOpen]=useState(false),[busy,setBusy]=useState(''),[error,setError]=useState('');
  const [place,setPlace]=useState(null);
  const assigned=assign?.assigned??[],users=assign?.users??[];
  const byName=new Map(users.map(user=>[user.username,user]));
  const firstName=byName.get(assigned[0])?.name||assigned[0];
  const names=assigned.map(username=>byName.get(username)?.name||username);
  const summary=names.length>1?names.slice(0,-1).join(', ')+' and '+names.at(-1):names[0];
  const unassigned=!assigned.length;
  // Holders first in the list; anyone assigned but no longer holding the number is still shown.
  const options=[...users,...assigned.filter(username=>!byName.has(username)).map(username=>({username,name:username,gone:true}))];
  const carried=labels?labels.all.filter(label=>labels.carried.includes(label.id)):[];

  function close(focusChip=true){setOpen(false);setError('');if(focusChip)chip.current?.focus();}
  useLayoutEffect(()=>{
    if(!open)return;
    function position(){
      const rect=chip.current?.getBoundingClientRect();
      if(!rect)return;
      const width=Math.min(290,window.innerWidth-16);
      const left=Math.max(8,Math.min(rect.right-width,window.innerWidth-width-8));
      const below=window.innerHeight-rect.bottom-8,above=rect.top-8;
      const up=below<300 && above>below;
      setPlace({left,width,top:up?undefined:rect.bottom+6,bottom:up?window.innerHeight-rect.top+6:undefined,maxHeight:Math.max(160,Math.min(460,up?above:below))});
    }
    position();
    window.addEventListener('resize',position);
    return ()=>window.removeEventListener('resize',position);
  },[open]);
  useEffect(()=>{
    if(!open)return;
    const outside=event=>{if(!list.current?.contains(event.target) && !chip.current?.contains(event.target))close(false);};
    // Scrolling the chat list moves the button away from the open menu.
    const scrolled=event=>{if(!list.current?.contains(event.target))close(false);};
    document.addEventListener('pointerdown',outside);
    document.addEventListener('scroll',scrolled,true);
    return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('scroll',scrolled,true);};
  },[open]);

  // Once the menu is on screen, focus its first choice.
  const shown=open && !!place;
  useEffect(()=>{if(shown)list.current?.querySelector('button:not(:disabled)')?.focus();},[shown]);
  async function pick(username){
    if(busy)return;
    // A click on someone who already has the customer unassigns them.
    const remove=assigned.includes(username);
    setBusy('user:'+username);setError('');
    try{await (remove?assign.onRemove:assign.onPick)(number,username);setBusy('');close();}
    catch(err){setBusy('');setError(err.message||(remove?'The customer could not be unassigned.':'The customer could not be moved.'));}
  }
  async function togglePin(){
    if(busy)return;
    setBusy('pin');setError('');
    try{await pin.onToggle(!pin.on);setBusy('');close();}
    catch(err){setBusy('');setError(err.message||'The chat could not be pinned.');}
  }
  async function toggleRead(){
    if(busy)return;
    setBusy('read');setError('');
    try{await read.onToggle(!read.unread);setBusy('');close();}
    catch(err){setBusy('');setError(err.message||'The chat could not be updated.');}
  }
  // The menu stays open: several labels can be ticked one after another.
  async function toggleLabel(label,on){
    if(busy)return;
    setBusy('label:'+label.id);setError('');
    try{await labels.onChange(on?[]:[label.id],on?[label.id]:[]);}
    catch(err){setError(err.message||'The labels could not be changed.');}
    finally{setBusy('');}
  }
  function keys(event){
    if(event.key==='Escape'){event.preventDefault();close();return;}
    moveFocus(event,list.current);
  }

  const labelNames=carried.map(label=>label.name).join(', ');
  const about=[pin?.phone?'Pinned on the phone.':'',pin?.on?'Pinned.':'',assign?(unassigned?'Not assigned to a user.':'Assigned to '+summary+'.'):'',carried.length?'Labels: '+labelNames+'.':''].filter(Boolean).join(' ');
  return <>
    <button type="button" ref={chip} className={'assignee-chip'+(assign && unassigned?' none':'')+(assign?'':' plain')} disabled={disabled} aria-haspopup="menu" aria-expanded={open}
      title={(about?about+' ':'')+'Click for chat options.'} aria-label={'Options for '+customer+(about?'. '+about:'')}
      onClick={()=>open?close():setOpen(true)}>
      {assign ? (unassigned ? <span className="assignee-none" aria-hidden="true"><Icon name="userPlus" size={13}/></span> : <Initials name={firstName} size={22}/>)
        : !carried.length && <span className="assignee-none" aria-hidden="true"><Icon name={labels?'tag':'pin'} size={13}/></span>}
      {assigned.length>1 && <span className="assignee-more">+{assigned.length-1}</span>}
      {carried.length>0 && <span className="assignee-dots" aria-hidden="true">{carried.slice(0,3).map(label=><i key={label.id} style={{background:label.color}}/>)}</span>}
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 16 16"><path d="m3 6 5 5 5-5" fill="none" stroke="currentColor" strokeWidth="2"/></svg>
    </button>
    {open && place && createPortal(
      <div ref={list} className="assignee-menu" role="menu" aria-label={'Options for '+customer} onKeyDown={keys}
        style={{left:place.left,width:place.width,top:place.top,bottom:place.bottom,maxHeight:place.maxHeight}}>
        <div className="assignee-head"><strong>{customer}</strong></div>
        <div className="assignee-scroll">
          {pin && <div className="assignee-options">
            <button type="button" role="menuitemcheckbox" aria-checked={pin.on} className={'assignee-option'+(pin.on?' on':'')} disabled={!!busy} onClick={togglePin}>
              <span className="assignee-glyph" aria-hidden="true"><Icon name="pin" size={16}/></span>
              <span className="assignee-who"><strong>{pin.on?'Unpin from the top':'Pin to the top'}</strong><small>{pin.on?'Pinned in your chat list':'First in your list. Only you see it.'}</small></span>
              {busy==='pin' ? <span className="assignee-state">Saving…</span> : pin.on ? <Icon name="check" size={16}/> : null}
            </button>
            {pin.phone && <div className="assignee-option assignee-note" role="note">
              <span className="assignee-glyph phone-pin" aria-hidden="true"><Icon name="pin" size={16}/></span>
              <span className="assignee-who"><strong>Pinned on the phone</strong><small>Pinned in WhatsApp itself, so it stays at the top for everyone on this number. Pin or unpin it on the phone.</small></span>
            </div>}
            {read && <button type="button" role="menuitem" className="assignee-option" disabled={!!busy} onClick={toggleRead}>
              <span className="assignee-glyph" aria-hidden="true"><Icon name={read.unread?'check':'chat'} size={16}/></span>
              <span className="assignee-who"><strong>{read.unread?'Mark as read':'Mark as unread'}</strong><small>{read.unread?'Clears the unread count for you':'Shows as unread for you until you open it. Others are not affected.'}</small></span>
              {busy==='read' && <span className="assignee-state">Saving…</span>}
            </button>}</div>}
          {assign && <>
            <div className="assignee-section"><strong>{unassigned?'Assign to a user or manager':'Assigned to'}</strong>
              <small>{unassigned?'Not assigned yet. Pick who handles this customer.':'Pick someone else to move this customer, or the ticked user to unassign.'}</small></div>
            <div className="assignee-options">
              {options.map(user=>{
                const on=assigned.includes(user.username);
                return <button key={user.username} type="button" role="menuitemradio" aria-checked={on}
                  className={'assignee-option'+(on?' on':'')} disabled={!!busy || (user.gone && !on)}
                  title={on?'Click to unassign '+user.name:undefined}
                  onClick={()=>pick(user.username)}>
                  <Initials name={user.name} size={28}/>
                  <span className="assignee-who"><strong>{user.name}</strong><small>@{user.username}{user.manager?' · Manager':''}{user.gone?' · no longer holds this number':''}</small></span>
                  {busy==='user:'+user.username ? <span className="assignee-state">{on?'Removing…':unassigned?'Assigning…':'Moving…'}</span>
                    : on ? <Icon name="check" size={16}/> : null}
                </button>;
              })}
              {!options.length && <p className="assignee-empty">No user holds this WhatsApp number yet. Assign it to someone on the Assign WA Num tab first.</p>}
            </div></>}
          {labels && <>
            <div className="assignee-section"><strong>Labels</strong>
              <small>{labels.all.length?'Tick to add a label, untick to remove it. To change the label, tick the new one and untick the old.':''}</small></div>
            <LabelTicks labels={labels} busy={busy} onToggle={toggleLabel}/></>}
        </div>
        {error && <p className="assignee-error" role="alert">{error}</p>}
      </div>,document.body)}
  </>;
}

// Up/Down/Home/End move between the enabled choices of an open menu (`box`).
export function moveFocus(event,box){
  if(!box || !['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
  event.preventDefault();
  const items=[...box.querySelectorAll('button[role^=menuitem]:not(:disabled)')];
  const at=items.indexOf(document.activeElement);
  const next=event.key==='Home'?0:event.key==='End'?items.length-1:(at+(event.key==='ArrowDown'?1:-1)+items.length)%items.length;
  items[next]?.focus();
}

// The label tick list of one customer: every label of the number (a regular user: only those given to
// them, as the server's label board answers), ticked when carried. Shared by this menu and the open
// chat's Labels picker (ChatLabelPicker.jsx), so both change labels the same way.
// labels: {all:[{id,name,color}], carried:[id], loading, error}. busy: 'label:<id>' while one saves.
export function LabelTicks({labels,busy,onToggle}){
  return <div className="assignee-options">
    {labels.all.map(label=>{
      const on=labels.carried.includes(label.id);
      return <button key={label.id} type="button" role="menuitemcheckbox" aria-checked={on}
        className={'assignee-option assignee-label'+(on?' on':'')} disabled={!!busy} onClick={()=>onToggle(label,on)}>
        <i className="assignee-swatch" style={{background:label.color}} aria-hidden="true"/>
        <span className="assignee-who"><strong>{label.name}</strong></span>
        {busy==='label:'+label.id ? <span className="assignee-state">{on?'Removing…':'Adding…'}</span> : on ? <Icon name="check" size={16}/> : null}
      </button>;
    })}
    {!labels.all.length && <p className="assignee-empty">{labels.loading?'Loading labels…':labels.error||'This WhatsApp number has no labels yet. Create one with Manage campaigns.'}</p>}
  </div>;
}
