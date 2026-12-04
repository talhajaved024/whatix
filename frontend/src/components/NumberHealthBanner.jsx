import { useEffect, useState } from "react";
import { authorizedFetch } from "../auth.js";
import Icon from "./Icon.jsx";

// The Super Admin's warning when a WhatsApp number stops working (backend
// number-health.js), so a dropped number is noticed here, not by a client
// getting no answer. Read every 30 s while the page is visible, at once when it
// is shown again. Hiding it lasts until the list of problems changes.
const EVERY_MS = 30_000;
const HIDDEN_KEY = "whatix-health-hidden";

const STATUS = {
  FAILED: "failed",
  STOPPED: "stopped",
  SCAN_QR_CODE: "is logged out (waiting for a QR scan)",
  STARTING: "is stuck starting",
};
function ago(at) {
  const minutes = Math.max(1, Math.round((Date.now() - at) / 60000));
  if (minutes < 60) return minutes + " min";
  const hours = Math.round(minutes / 60);
  return hours < 48 ? hours + " h" : Math.round(hours / 24) + " days";
}
const describe = row => (row.main ? "Main number " : "") + row.name + (row.phone ? " (+" + row.phone + ")" : "");
// One fingerprint per set of problems: a new or different problem shows the banner again.
const fingerprint = report => JSON.stringify([report.waha.ok, ...report.numbers.map(row => [row.name, row.status, row.since])]);

export default function NumberHealthBanner({onOpenNumbers}) {
  const [report, setReport] = useState(null);
  const [hidden, setHidden] = useState(() => sessionStorage.getItem(HIDDEN_KEY) || "");
  useEffect(() => {
    const controller = new AbortController();
    let timer;
    async function read() {
      clearTimeout(timer);
      if (document.visibilityState === "visible") {
        try {
          const response = await authorizedFetch("/api/admin/number-health", {cache:"no-store", signal:controller.signal});
          if (response.ok) setReport(await response.json());
        } catch { /* the next round tries again */ }
      }
      if (!controller.signal.aborted) timer = setTimeout(read, EVERY_MS);
    }
    const shown = () => { if (document.visibilityState === "visible") read(); };
    read();
    document.addEventListener("visibilitychange", shown);
    return () => { controller.abort(); clearTimeout(timer); document.removeEventListener("visibilitychange", shown); };
  }, []);
  if (!report || (report.waha.ok && !report.numbers.length)) return null;
  const key = fingerprint(report);
  if (hidden === key) return null;
  const hide = () => { sessionStorage.setItem(HIDDEN_KEY, key); setHidden(key); };
  const count = report.numbers.length;
  return <div className="health-banner" role="alert">
    <Icon name="alert" size={20}/>
    <div className="health-copy">
      {!report.waha.ok
        ? <><strong>The WhatsApp service (WAHA) is not answering.</strong> No number can send or receive messages. It has been down for {ago(report.waha.since)}.</>
        : <><strong>{count === 1 ? "A WhatsApp number has stopped working." : count + " WhatsApp numbers have stopped working."}</strong> Clients writing to {count === 1 ? "it" : "them"} get no answer until {count === 1 ? "it is" : "they are"} reconnected.</>}
      {report.waha.ok && <ul>{report.numbers.map(row => <li key={row.name}>
        <strong>{describe(row)}</strong> {STATUS[row.status] || "is " + String(row.status).toLowerCase()} · for {ago(row.since)}
        {row.lastWorkingAt ? <> · last worked {new Date(row.lastWorkingAt).toLocaleString([], {day:"numeric", month:"short", hour:"2-digit", minute:"2-digit"})}</> : <> · never connected</>}
      </li>)}</ul>}
    </div>
    <div className="health-actions">
      {report.waha.ok && onOpenNumbers && <button type="button" className="health-open" onClick={onOpenNumbers}>Open Add Number</button>}
      <button type="button" className="health-hide" aria-label="Hide this warning until something changes" title="Hide until something changes" onClick={hide}><Icon name="close" size={16}/></button>
    </div>
  </div>;
}
