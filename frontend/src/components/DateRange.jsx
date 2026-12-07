// The From / To dates shared by the chat, the Dashboard, the CRM Board and the
// Calendar (date-range.js). It starts on the current month; "This month" puts it
// back, "All" removes both ends. Changing it on one screen changes it on all.
import {monthRange,resetDateRange,setDateRange,useDateRange} from '../date-range.js';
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
export {monthRange};
