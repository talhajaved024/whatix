import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BULK_MAX, QUEUED_FROM, bulkAllowance, bulkDuration, clockTime } from "../bulk.js";
import Icon from "./Icon.jsx";

// Choose who a campaign message goes to. Every member is listed, but at most
// BULK_MAX can be ticked: a bulk message reaches at most that many people at a time.
// Long lists are drawn a few hundred rows at a time, so slow machines stay smooth.
const PAGE = 200;

export default function RecipientPicker({title, members, initial, renderName, onSave, onClose}) {
  const dialog = useRef(null);
  const [picked, setPicked] = useState(() => new Set(initial));
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(PAGE);
  const [allowance, setAllowance] = useState(null);
  useLayoutEffect(() => { const el = dialog.current; el.showModal(); return () => el.close(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    bulkAllowance(controller.signal).then(setAllowance).catch(() => {});
    return () => controller.abort();
  }, []);
  const digits = query.replace(/[^\d]/g, "");
  const filtered = useMemo(() => digits ? members.filter(id => id.includes(digits)) : members, [members, digits]);
  useEffect(() => setShown(PAGE), [digits]);
  const full = picked.size >= BULK_MAX;
  function toggle(id) {
    setPicked(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else if (next.size < BULK_MAX) next.add(id);
      return next;
    });
  }
  // Ticks the first people of the (searched) list until BULK_MAX are chosen.
  function fill() {
    setPicked(previous => {
      const next = new Set(previous);
      for (const id of filtered) { if (next.size >= BULK_MAX) break; next.add(id); }
      return next;
    });
  }
  const count = picked.size;
  return <dialog ref={dialog} className="idle-dialog recipient-picker" aria-labelledby="recipient-picker-title"
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <h2 id="recipient-picker-title">Choose recipients</h2>
    <div className="recipient-picker-body">
      <p>{title} has {members.length} {members.length === 1 ? "person" : "people"}. One message can go to at most <strong>{BULK_MAX}</strong> at a time.
        {count >= QUEUED_FROM && <> More than 10 are sent 10–15 at a time with a 10–15 minute pause, so {count} people take {bulkDuration(count)}.</>}</p>
      {allowance && <p className={"recipient-allowance" + (allowance.remaining < Math.min(count, BULK_MAX) ? " short" : "")}>
        Today on this WhatsApp number: {allowance.used} of {allowance.limit} people reached with bulk messages, <strong>{allowance.remaining} left</strong>
        {allowance.remaining < allowance.limit && allowance.resetAt ? <> (more from {clockTime(allowance.resetAt)})</> : null}.</p>}
      <div className="recipient-tools">
        <label className="recipient-search"><Icon name="search" size={16}/><span className="visually-hidden">Search numbers</span>
          <input type="search" inputMode="tel" placeholder="Search numbers" value={query} onChange={event => setQuery(event.target.value)}/></label>
        <button type="button" disabled={full || !filtered.some(id => !picked.has(id))} onClick={fill}>Select first {BULK_MAX}</button>
        <button type="button" disabled={!count} onClick={() => setPicked(new Set())}>Clear</button>
      </div>
      <p className={"recipient-count" + (full ? " full" : "")} role="status">{count} of {BULK_MAX} selected{full && " · the limit is reached; untick someone to choose another"}</p>
      <ul className="recipient-list">
        {filtered.slice(0, shown).map(id => <li key={id}>
          <label className={!picked.has(id) && full ? "locked" : undefined}>
            <input type="checkbox" checked={picked.has(id)} disabled={!picked.has(id) && full} onChange={() => toggle(id)}/>
            <span>{renderName(id)}</span>
          </label>
        </li>)}
        {!filtered.length && <li className="recipient-empty">No number matches “{query}”.</li>}
      </ul>
      {filtered.length > shown && <button type="button" className="label-show-all" onClick={() => setShown(value => value + PAGE)}>
        Show more ({filtered.length - shown} not shown)</button>}
    </div>
    <div className="idle-actions">
      <button type="button" className="idle-leave" onClick={onClose}>Cancel</button>
      <button type="button" className="idle-keep" disabled={!count} onClick={() => onSave(members.filter(id => picked.has(id)))}>
        {count ? "Use " + count + (count === 1 ? " person" : " people") : "Choose someone"}</button>
    </div>
  </dialog>;
}
