import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import Icon from './Icon.jsx';
import {LabelTicks,moveFocus} from './ChatRowMenu.jsx';

// The open chat's "Labels" picker, in the chat header beside the Campaign and Project pickers
// (ChatCrm.jsx), or alone for a customer known only by a linked ID. The same tick list as the
// chat-list row menu (ChatRowMenu.jsx LabelTicks), with the same data and the same change:
// App.jsx passes the row menu's `labels` object for this chat (label-board.js useLabelBoard, its
// change() posting /api/business-labels/chat-labels), so the chat list, the label filter and the
// campaign composer follow at once, and a regular user sees only the labels given to them.
// Ticking adds a label, unticking removes it; the menu stays open for several ticks.
// The button shows up to three label colour dots, or "Labels". The menu renders into <body> so
// the header never clips it.
export default function ChatLabelPicker({customer,labels,disabled=false}){
  const button=useRef(null),list=useRef(null);
  const [open,setOpen]=useState(false),[busy,setBusy]=useState(''),[error,setError]=useState('');
  const [place,setPlace]=useState(null);
  const carried=labels.all.filter(label=>labels.carried.includes(label.id));
  const names=carried.map(label=>label.name).join(', ');

  function close(focusButton=true){setOpen(false);setError('');if(focusButton)button.current?.focus();}
  useLayoutEffect(()=>{
    if(!open)return;
    function position(){
      const rect=button.current?.getBoundingClientRect();
      if(!rect)return;
      const width=Math.min(290,window.innerWidth-16);
      const left=Math.max(8,Math.min(rect.left,window.innerWidth-width-8));
      const below=window.innerHeight-rect.bottom-8,above=rect.top-8;
      const up=below<260 && above>below;
      setPlace({left,width,top:up?undefined:rect.bottom+6,bottom:up?window.innerHeight-rect.top+6:undefined,maxHeight:Math.max(160,Math.min(420,up?above:below))});
    }
    position();
    window.addEventListener('resize',position);
    return ()=>window.removeEventListener('resize',position);
  },[open]);
  useEffect(()=>{
    if(!open)return;
    const outside=event=>{if(!list.current?.contains(event.target) && !button.current?.contains(event.target))close(false);};
    // Scrolling the page or the thread moves the button away from the open menu.
    const scrolled=event=>{if(!list.current?.contains(event.target))close(false);};
    document.addEventListener('pointerdown',outside);
    document.addEventListener('scroll',scrolled,true);
    return ()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('scroll',scrolled,true);};
  },[open]);
  // Sending (or another chat opening) never leaves the menu open.
  useEffect(()=>{if(disabled && open)close(false);},[disabled,open]);
  useEffect(()=>{setOpen(false);setError('');},[customer]);
  const shown=open && !!place;
  useEffect(()=>{if(shown)list.current?.querySelector('button:not(:disabled)')?.focus();},[shown]);

  async function toggle(label,on){
    if(busy)return;
    setBusy('label:'+label.id);setError('');
    try{await labels.onChange(on?[]:[label.id],on?[label.id]:[]);}
    catch(err){setError(err.message||'The labels could not be changed.');}
    finally{setBusy('');}
  }
  function keys(event){
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close();return;}
    moveFocus(event,list.current);
  }
  return <div className={'dd dd-compact chat-crm-pick labels'+(open?' open':'')}>
    <button ref={button} type="button" className="dd-trigger" disabled={disabled} aria-haspopup="menu" aria-expanded={open}
      aria-label={'Labels of '+customer+': '+(names||'none')} title={names?'Labels: '+names:'Add a label to this chat'}
      onClick={()=>open?close():setOpen(true)}>
      <span className="dd-icon"><Icon name="tag" size={16}/></span>
      <span className="dd-value">{carried.length
        ? <span className="chat-label-dots" aria-hidden="true">{carried.slice(0,3).map(label=><i key={label.id} style={{background:label.color}}/>)}
          {carried.length>3 && <b>+{carried.length-3}</b>}</span>
        : <span className="dd-placeholder">Labels</span>}</span>
      <span className="dd-chevron"><Icon name="chevron" size={16}/></span>
    </button>
    {shown && createPortal(
      <div ref={list} className="assignee-menu" role="menu" aria-label={'Labels of '+customer} onKeyDown={keys}
        style={{left:place.left,width:place.width,top:place.top,bottom:place.bottom,maxHeight:place.maxHeight}}>
        <div className="assignee-head"><strong>Labels</strong><small>{customer}</small></div>
        <div className="assignee-scroll">
          {labels.all.length>0 && <div className="assignee-section chat-label-help"><small>Tick to add a label, untick to remove it. To change the label, tick the new one and untick the old.</small></div>}
          <LabelTicks labels={labels} busy={busy} onToggle={toggle}/>
        </div>
        {error && <p className="assignee-error" role="alert">{error}</p>}
      </div>,document.body)}
  </div>;
}
