import { useLayoutEffect, useRef } from "react";
import Icon from "./Icon.jsx";

// Shown before a message to several people when some of them never wrote to
// this WhatsApp number (backend recipient-history.js), or when that could not be
// checked. Messaging people who never contacted the number is the main reason
// WhatsApp restricts or bans numbers.
export default function BulkWarning({warning, label, onLeaveOut, onSendAll, onClose}) {
  const dialog = useRef(null);
  useLayoutEffect(() => { const el = dialog.current; el.showModal(); return () => el.close(); }, []);
  const {total, never, unknown, failed} = warning;
  const keep = total - never.length;
  const listed = [...never, ...unknown].slice(0, 12);
  const more = never.length + unknown.length - listed.length;
  return <dialog ref={dialog} className="idle-dialog bulk-warning" aria-labelledby="bulk-warning-title"
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <span className="bulk-warning-icon" aria-hidden="true"><Icon name="alert" size={26}/></span>
    {failed
      ? <><h2 id="bulk-warning-title">Recipients could not be checked</h2>
        <p>Whatix could not check whether these {total} people have written to this WhatsApp number before ({failed}).</p></>
      : <><h2 id="bulk-warning-title">{never.length === total ? (total === 2 ? "Neither" : "None") + " of these people has messaged this number"
          : never.length + " of " + total + " people never messaged this number"}</h2>
        <p>Sending to people who never contacted you is the main reason WhatsApp restricts or bans a number. Prefer people who wrote to you first or agreed to hear from you.</p></>}
    {!failed && <ul className="bulk-warning-list">
      {listed.map(id => <li key={id}>{label(id)}{unknown.includes(id) && <small> (could not be checked)</small>}</li>)}
      {more > 0 && <li>and {more} more</li>}
    </ul>}
    <div className="idle-actions bulk-warning-actions">
      <button type="button" className="idle-leave" autoFocus onClick={onClose}>Cancel</button>
      {!failed && keep > 0 && <button type="button" className="idle-keep" onClick={onLeaveOut}>
        Leave them out ({keep} {keep === 1 ? "person" : "people"} left)</button>}
      <button type="button" className="bulk-send-anyway" onClick={onSendAll}>Send to all {total} anyway</button>
    </div>
  </dialog>;
}
