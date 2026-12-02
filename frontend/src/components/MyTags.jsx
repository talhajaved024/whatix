import Icon from './Icon.jsx';
import {LIST_KINDS} from '../crm.js';

// A regular user's own campaigns and projects (those an admin assigned to them),
// as one-tap filters on the Dashboard, Board and Calendar. Pressing a chip shows
// only what is filed under it; pressing it again shows everything. Admins use
// the full dropdown filters instead.
// lists: {campaigns, projects} (already only this user's, from the server).
// value: {projects: id|'', campaigns: id|''}; onChange(kind, id|'').
// compact: one slim line that scrolls sideways (the Board, where height is precious).
export default function MyTags({lists,value,onChange,compact=false}){
  return <div className={'crm-mine'+(compact?' compact':'')} role="group" aria-label="Your projects and campaigns">
    {['projects','campaigns'].map(kind=>{
      const k=LIST_KINDS[kind],items=lists[kind],chosen=value[kind];
      return <div key={kind} className={'crm-mine-group '+kind}>
        <span className="crm-mine-label"><Icon name={k.icon} size={14}/>Your {k.noun}s</span>
        {items.length?<div className="crm-mine-chips">
          {items.map(item=>{const on=chosen===String(item.id);return <button key={item.id} type="button" className={'crm-mine-chip'+(on?' on':'')} aria-pressed={on}
            title={(on?'Show every client again':'Show only '+item[k.field])+(item.description?' · '+item.description:'')}
            onClick={()=>onChange(kind,on?'':String(item.id))}>
            {on&&<Icon name="check" size={12}/>}{item[k.field]}</button>;})}
        </div>
        :<span className="crm-mine-empty">No {k.noun}s assigned to you yet.</span>}
      </div>;
    })}
  </div>;
}
