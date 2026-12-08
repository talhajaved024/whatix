// The From / To dates shared by the chat, the Dashboard, the CRM Board and the
// Calendar (date-range.js). It starts on the current month; "This month" puts it
// back, "All" removes both ends. Changing it on one screen changes it on all.
import {useEffect,useRef,useState} from 'react';
import {monthRange,rangeLabel,resetDateRange,setDateRange,useDateRange} from '../date-range.js';
import Icon from './Icon.jsx';
import './date-range.css';

export default function DateRange({compact=false,about='messages'}){
  const range=useDateRange();
  const all=!range.from && !range.to;
  return <div className={'date-range'+(compact?' compact':'')} role="group" aria-label={'Dates of the '+about+' shown'}>
    <Icon name="calendar" size={15}/>
    <label><span>From</span><input type="date" value={range.from} max={range.to||undefined} onChange={event=>setDateRange(event.target.value,range.to)}/></label>
    <label><span>To</span><input type="date" value={range.to} min={range.from||undefined} onChange={event=>setDateRange(range.from,event.target.value)}/></label>
    {range.custom&&<button type="button" title={'Back to '+new Date().toLocaleDateString([],{month:'long',year:'numeric'})} onClick={resetDateRange}>This month</button>}
    {!all&&<button type="button" title={'Show '+about+' of every date'} onClick={()=>setDateRange('','')}>All</button>}
  </div>;
}
// The same dates folded into one small chip (the chat header): it names the range and
// opens the From / To fields in a popover. Closed by Escape, a click outside, or Done.
export function DateRangeChip({about='messages'}){
  const range=useDateRange();
  const [open,setOpen]=useState(false);
  const wrap=useRef(null),button=useRef(null);
  useEffect(()=>{
    if(!open)return;
    const outside=event=>{if(!wrap.current?.contains(event.target))setOpen(false);};
    document.addEventListener('pointerdown',outside);
    return ()=>document.removeEventListener('pointerdown',outside);
  },[open]);
  const label=rangeLabel(range);
  return <div className="date-chip-wrap" ref={wrap} onKeyDown={event=>{if(event.key==='Escape' && open){event.stopPropagation();setOpen(false);button.current?.focus();}}}>
    <button ref={button} type="button" className={'date-chip'+(range.from||range.to?' set':'')} aria-expanded={open} aria-haspopup="dialog"
      aria-label={'Dates of the '+about+' shown: '+label} title={'Dates of the '+about+' shown'} onClick={()=>setOpen(value=>!value)}>
      <Icon name="calendar" size={14}/><span>{label.charAt(0).toUpperCase()+label.slice(1)}</span>
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 16 16"><path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="2"/></svg>
    </button>
    {open&&<div className="date-chip-pop" role="dialog" aria-label={'Dates of the '+about+' shown'}>
      <DateRange compact about={about}/>
      <button type="button" className="date-chip-done" onClick={()=>{setOpen(false);button.current?.focus();}}>Done</button>
    </div>}
  </div>;
}
export {monthRange};
