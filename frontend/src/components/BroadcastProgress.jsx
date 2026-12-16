import {clockTime} from "../bulk.js";

// The progress of a bulk message the server is sending (10-15 people at a time, 10-15
// minutes apart). Shown under the message or, for an album, once under the album.
// The bar is there from the start (submitting, queued), so the card never looks empty.
export default function BroadcastProgress({item}) {
  const {job} = item;
  if (job.status === "completed") return null;
  if (job.status === "rejected") return <p className="broadcast-progress bad" role="alert">{job.error}</p>;
  const parts = item.parts > 1 ? item.parts : 0;
  if (job.status === "completed_with_errors") return <details className="broadcast-progress">
    <summary>{job.sent} of {job.total} people reached{parts ? " with all " + parts + " parts" : ""} · {job.unsuccessful} need review</summary>
    {(item.results || []).filter(r => !r.ok).map(r => <p key={r.number}>+{String(r.number).replace(/@.*$/, "")} · {r.error}</p>)}
  </details>;
  const {processed = 0, total = 0, sent = 0, unsuccessful = 0} = job;
  const percent = total ? Math.round(processed / total * 100) : 0;
  const state = job.status === "submitting" ? "Handing it to the server…"
    : job.status === "queued" ? "Waiting for your earlier bulk message to finish"
    : job.status === "waiting" ? "Next 10–15 people at " + clockTime(job.nextBatchAt)
    : "Sending now";
  return <div className="broadcast-progress" role="group" aria-label="Bulk message progress">
    <div className="broadcast-progress-head">
      <strong>Bulk message{parts ? " · " + parts + " parts each" : ""}</strong>
      <span>{processed} of {total} people · {percent}%</span>
    </div>
    <progress aria-label="Bulk message progress" value={processed} max={total || 1}/>
    <div className="broadcast-progress-state" role="status">
      {item.reconnecting ? "Reconnecting…" : state}
      {processed > 0 && <span> · {sent} reached{unsuccessful ? " · " + unsuccessful + " not reached" : ""}</span>}
    </div>
  </div>;
}
