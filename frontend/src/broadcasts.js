import { authorizedFetch, currentUser } from "./auth.js";

export function broadcastActive(job) {
  return job && !["completed", "completed_with_errors", "rejected"].includes(job.status);
}

// A bulk album (16 December 2026) is one server job whose results carry `parts`, one per
// photo, video or file. Each attachment is its own row in the history: the first (the
// "lead") holds the job and is the one tracked; the others have `jobOf` (the lead's ID)
// and `part` (their place), and take the job's state from the lead.
// One recipient's result as seen by part `index`, with that part's own receipt.
export function partResult(result, index) {
  if (!Array.isArray(result?.parts)) return result;
  const part = result.parts[index];
  if (!part) return {number:result.number, ok:false, error:result.error || "Not sent"};
  return {number:result.number, ok:!!part.ok, ...(part.id ? {id:part.id} : {}),
    ...(Number.isInteger(part.ack) ? {ack:part.ack} : {}), ...(part.ok ? {} : {error:part.error || result.error || "Not sent"})};
}
// The rows of history a tracked job updates: the lead and its parts, each with its own results.
export function applyJob(rows, lead) {
  if (!rows.some(row => row.id === lead.id)) return rows;
  const shaped = {...lead, results:(lead.results || []).map(result => partResult(result, 0))};
  return rows.map(row => row.id === lead.id ? shaped : row.jobOf === lead.id ? {...row, job:lead.job, reconnecting:lead.reconnecting,
    results:(lead.results || []).map(result => partResult(result, row.part))} : row);
}

// Each mounted account owns its timers and requests. A pending body survives reload
// until the first confirmed snapshot, so recovery can replay precisely the same POST.
export function broadcastTracker(owner, update) {
  const tasks = new Map();
  const lifetime = new AbortController();

  async function track(initial, submit = false) {
    if (!broadcastActive(initial.job) || tasks.has(initial.id) || lifetime.signal.aborted) return;
    let item = initial;
    const task = {};
    tasks.set(item.id, task);
    const active = () => !lifetime.signal.aborted && currentUser()?.username === owner;
    async function poll() {
      if (!active()) return;
      try {
        const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(60000)]);
        let response;
        if (!submit) {
          response = await authorizedFetch("/api/broadcasts/" + item.id, {signal, cache:"no-store"});
        }
        if (active() && item.pendingBody && (submit || response?.status === 404)) {
          submit = false;
          response = await authorizedFetch("/api/broadcasts", {
            method:"POST", headers:{"Content-Type":"application/json"}, body:item.pendingBody, signal
          });
          if ([400, 403, 409, 413, 422, 429].includes(response.status)) {
            const body = await response.json().catch(() => null);
            item = {...item, pendingBody:undefined, job:{...item.job, status:"rejected",
              error:body?.error || "Broadcast submission failed (HTTP " + response.status + ")."}};
          }
        }
        if (!active()) return;
        if (broadcastActive(item.job)) {
          if (!response?.ok) throw new Error();
          const {id, results, ...job} = await response.json();
          if (id !== item.id || !Array.isArray(results)) throw new Error();
          item = {...item, pendingBody:undefined, job, results:results.map(result => ({
            ...result, number:result.number.replace(/@(c\.us|s\.whatsapp\.net)$/, "")
          }))};
        }
        if (active()) update(item, true);
      } catch {
        if (!active()) return;
        item = {...item, reconnecting:true};
        update(item, false);
      }
      item = {...item, reconnecting:false};
      if (active() && broadcastActive(item.job)) task.timer = setTimeout(poll, 3000);
      else tasks.delete(item.id);
      return item.job.status;
    }
    return poll();
  }
  return {track, hasActiveJobs:() => tasks.size > 0, close() {
    lifetime.abort();
    for (const task of tasks.values()) clearTimeout(task.timer);
    tasks.clear();
  }};
}
