import {inboxUrl,onInboxChange,openChatIn,openInbox,useInboxSession} from "./inbox.js";
import {InboxSwitcher} from "./AddNumber.jsx";
import DeleteChatDialog from "./components/DeleteChatDialog.jsx";
import {LabelHighlights,ContactHighlight} from "./components/LabelHighlights.jsx";
import ListLoader from "./components/ListLoader.jsx";
import MoreChats from "./components/MoreChats.jsx";
// Chat list rows drawn at first, and how many more each time it is scrolled to the end.
const ROW_WINDOW = 60, ROW_STEP = 40;
// The Assigned / Un-Assigned tabs of the chat list (admins, managers, the Super Admin and
// Outsiders; 10 December 2026). Every sign-in starts on Assigned; the choice then holds
// for this tab, across numbers, until signing out.
let chatTab = "assigned";
onAuthChange(signedIn => { if (!signedIn) chatTab = "assigned"; });
import RenameContact from "./components/RenameContact.jsx";
import {AliasContext,useContactAliases} from "./contact-aliases.js";
import DeleteLabelDialog from "./components/DeleteLabelDialog.jsx";
import {mentionParts,isSelfMention} from "./group-mentions.js";
import ContactName from "./components/ContactName.jsx";
import GroupDetails from "./components/GroupDetails.jsx";
import {loadGroupMembers,messageAuthor,phoneId} from "./group-members.js";
import { authorizedFetch, checkSession, onAuthChange, sessionRevoked, signedInElsewhere } from "./auth.js";
import { receivedMedia } from "./media.js";
import { Fragment, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { applyJob, broadcastTracker } from "./broadcasts.js";
import AttachmentAlbum, {attachmentGroups} from "./components/AttachmentAlbum.jsx";
import AttachmentStrip from "./components/AttachmentStrip.jsx";
import SessionPill from "./components/SessionPill.jsx";
// Loaded on demand: the phone-number rules behind "New chat" are about half of
// the app's code, and only admins starting a chat need them.
const NewChatDialog = lazyComponent(() => import("./components/NewChatDialog.jsx"));
// Admins: the open number's customers no user handles yet (opened from the Chats heading).
const UnassignedContacts = lazyComponent(() => import("./components/UnassignedContacts.jsx"));
import BroadcastProgress from "./components/BroadcastProgress.jsx";
import RecipientPicker from "./components/RecipientPicker.jsx";
import BulkWarning from "./components/BulkWarning.jsx";
import { BULK_MAX, QUEUED_FROM, checkRecipients } from "./bulk.js";
import AccountMenu from "./components/AccountMenu.jsx";
import { PENDING_CHAT, takePendingChat } from "./inbox.js";
import { OPEN_NUMBER } from "./phone-links.js";
import { linkify } from "./linkify.jsx";
import { SESSION, markAttended, sendFile, sendImage, sendSeen, sendText, sendVideo, sendVoice, uploadSizeError } from "./sender.js";

import { isGroupChat, conversationKey, groupConversations, stanzaOf } from "./conversations.js";
import { mergeHistory, useWahaHistory } from "./waha-history.js";
import { businessLabels, labelAudience, labelColor, labelRecipients } from "./business-labels.js";
import { ARCHIVED, useArchivedChats, useLabelChats } from "./label-chats.js";
import Dropdown from "./components/Dropdown.jsx";
import AssignedList from "./components/AssignedList.jsx";
import WaitingAlerts, {noticeSubject} from "./components/WaitingAlerts.jsx";
import {announceReminders, openReminder, useDueReminders} from "./crm.js";
import {openTask, useNewTasks} from "./tasks.js";
import {openSubscription, useSubscriptionAlerts} from "./subscription-alerts.js";
const ManageLabels = lazyComponent(() => import("./components/ManageLabels.jsx"));
import { lazyComponent } from "./lazy.js";
import {DateRangeChip} from "./components/DateRange.jsx";
import ChatCrm from "./components/ChatCrm.jsx";
import ChatLabelPicker from "./components/ChatLabelPicker.jsx";
import ChatIdle from "./components/ChatIdle.jsx";
import { useChatReads } from "./chat-reads.js";
import { useQuickReplyMenu } from "./components/QuickReplies.jsx";
import { rangeLabel, setDateRange, showsTime, useDateRange } from "./date-range.js";
import { applyHistoryChange, chatDeletionTimes, cleanSavedHistory, loadHistory, save, saveViewed } from "./history.js";
import { receipt, mergeAck } from "./receipts.js";
import Constellation from "./Constellation.jsx";

import Icon from "./components/Icon.jsx";
import ContactAvatar from "./components/ContactAvatar.jsx";
import { IncomingCalls, listenForCalls, useIncomingCalls } from "./components/IncomingCalls.jsx";

import {VoiceRecorder,VoicePlayer} from "./components/VoiceNote.jsx";
import {useMessageDeletion,visibleCopies,deletionPlaceholder} from "./message-deletion.js";
import {MessageMenu,DeleteMessageDialog} from "./components/MessageDeletion.jsx";
import ChatRowMenu from "./components/ChatRowMenu.jsx";
import ForwardDialog from "./components/ForwardDialog.jsx";
import {usePinnedChats} from "./pinned-chats.js";
import {colorOf,useLabelBoard} from "./label-board.js";
import {carriesFiles,fileKind,formats,namedFile,readBase64,transferFiles} from "./attachments.js";
import {useContactAssignees} from "./contact-assignees.js";

// Files added by a drop or a paste, at most this many in one message.
const DROP_MAX = 10;   // the server's limit for one bulk album too (backend broadcasts.js MAX_PARTS)
const BULK_ALBUM_BYTES = 49 * 1024 * 1024;   // the backend reads bulk bodies up to 52 MB
function Preview({kind, src, filename, incoming,recordedDuration}) {
  const viewer = useRef(null);
  const [expanded,setExpanded] = useState(false);
  const [failed,setFailed] = useState(false);
  const [retrying,setRetrying] = useState(false);
  const [fresh,setFresh] = useState(null);
  if (fresh) ({kind,src,filename} = fresh);
  useEffect(() => {
    if (expanded) viewer.current?.showModal();
  }, [expanded]);
  async function retry() {
    setRetrying(true);
    try {
      const chat = encodeURIComponent(incoming.sender??incoming.chatId);
      const id = encodeURIComponent(incoming.id.replace(/^(incoming|remote):/,""));
      const response = await authorizedFetch(`/api/${SESSION}/chats/${chat}/messages/${id}?downloadMedia=true`, {cache:"no-store"});
      if (!response.ok) throw new Error();
      const media = receivedMedia(await response.json());
      if (!media.src) throw new Error();
      setFresh({...media,src:media.src+"?v="+Date.now()});
      setFailed(false);
    } catch { setFailed(true); }
    finally { setRetrying(false); }
  }
  if (incoming && (!src || failed)) return <div className="media-unavailable">
    <small>{filename || kind} · Preview unavailable</small>
    <button type="button" disabled={retrying} onClick={retry}>{retrying ? "Loading…" : "Reload media"}</button>
    {src && <a href={src} download={filename || "attachment"}>Download</a>}
  </div>;
  if (!src) return <small>{filename || "Attachment"} · Media unavailable</small>;
  if (kind === "voice") return <VoicePlayer key={src} src={src} recordedDuration={recordedDuration} onError={()=>setFailed(true)}/>;
  if (kind === "document") return <a className="file-download" href={src} download={filename || "attachment"}><Icon name="document"/>{filename || "Download file"}</a>;
  if (kind === "video") return <video className="chat-player" src={src} aria-label={filename || "Video"} controls playsInline preload="metadata" onError={()=>setFailed(true)}/>;
  return <>
    <button type="button" className="photo-thumb" aria-label="View full image" onClick={()=>setExpanded(true)}>
      <img src={src} alt={filename || "Attached image"} onError={()=>setFailed(true)}/>
    </button>
    {expanded && <dialog className="photo-viewer" aria-label="Full image" ref={viewer} onClose={()=>setExpanded(false)}
      onClick={e=>{if(e.target === e.currentTarget) viewer.current.close();}}>
      <button type="button" autoFocus aria-label="Close image" onClick={()=>viewer.current.close()}><Icon name="close"/></button>
      <img src={src} alt={filename || "Attached image"}/>
    </dialog>}
  </>;
}

const senderLookups = new Map();
onInboxChange(() => senderLookups.clear());
// The chat list arrives with the phone behind each linked ID (digits -> digits),
// so its rows need no lookup of their own.
function rememberLidPhones(phones) {
  for (const [lid,number] of Object.entries(phones)) if (!senderLookups.has(lid)) senderLookups.set(lid,Promise.resolve(number));
}

function SenderLabel({sender,onResolved,groupMember,mention}) {
  const [resolved, setResolved] = useState(null);
  const lid = /^(\d+)@lid$/.exec(sender)?.[1];
  useEffect(() => {
    if (!lid) return;
    let active = true;
    if (!senderLookups.has(lid)) {
      const lookup = authorizedFetch(`/api/${SESSION}/lids/${lid}`)
        .then(async response => {
          if (!response.ok) return null;
          const {pn} = await response.json();
          return phoneId(pn).split("@")[0] || null;
        })
        .catch(() => null)
        .then(number => {
          if (!number) senderLookups.delete(lid);
          return number;
        });
      senderLookups.set(lid, lookup);
    }
    senderLookups.get(lid).then(number => {
      if (active && number) { setResolved({lid, number}); onResolved?.(sender,number); }
    });
    return () => { active = false; };
  }, [lid,sender,onResolved]);
  if (lid) return resolved?.lid === lid ? "+" + resolved.number : mention ? "Group member" : groupMember ? "Phone unavailable (WhatsApp ID " + lid + ")" : "WhatsApp ID · " + sender;
  return sender.replace(/^(\d+)@(?:c\.us|s\.whatsapp\.net)$/, "+$1");
}

function listenForReadPreference(refresh) {
  window.addEventListener("storage", refresh);
  window.addEventListener("read-preference-changed", refresh);
  return () => {
    window.removeEventListener("storage", refresh);
    window.removeEventListener("read-preference-changed", refresh);
  };
}

function allowsReadReceipts(preferenceKey) {
  try { return Boolean(preferenceKey) && localStorage.getItem(preferenceKey) === "on"; }
  catch { return false; }
}

function MessageReactions({id,peer,history,changes,onChange}) {
  const [open,setOpen] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const details = useRef(null);
  const [filter,setFilter] = useState("");
  const actors = new Map();
  for (const r of [...(history || []),changes.get(id+"|self"),changes.get(id+"|peer")]) {
    if (r && (!actors.has(r.actor) || actors.get(r.actor).at <= r.at)) actors.set(r.actor,r);
  }
  const counts = new Map();
  for (const {text} of actors.values()) if (text) counts.set(text,(counts.get(text)||0)+1);
  const people = ["self","peer"].map(actor=>actors.get(actor)).filter(r=>r?.text);
  const selected = counts.has(filter) ? filter : "";
  async function choose(emoji) {
    setBusy(true); setError("");
    const text = actors.get("self")?.text === emoji ? "" : emoji;
    try {
      const response = await authorizedFetch("/api/reaction",{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({messageId:id,reaction:text})});
      if (!response.ok) throw Error("Reaction could not be updated (HTTP "+response.status+").");
      onChange({id,actor:"self",text,at:Date.now()});
      setOpen(false);
      details.current?.close();
    } catch(err) { setError(err.message); } finally { setBusy(false); }
  }
  return <div className="message-reactions">
    {!!people.length && <button type="button" className="reaction-badge" aria-label={"View reactions, "+people.length} aria-haspopup="dialog"
      onClick={()=>{setOpen(false);setFilter("");details.current.showModal();}}>
      {[...counts.keys()].join(" ")}{people.length>1 && <small>{people.length}</small>}
    </button>}
    <button className="reaction-trigger" type="button" title="React to message" aria-label="React to message" aria-expanded={open} onClick={()=>setOpen(!open)}>☺</button>
    {open && <div className="reaction-picker" role="group" aria-label="Choose reaction">{[...new Set(["👍","❤️","😂","😮","😢","🙏",actors.get("self")?.text].filter(Boolean))].map(emoji=>
      <button type="button" key={emoji} disabled={busy} aria-pressed={actors.get("self")?.text===emoji} onClick={()=>choose(emoji)}>{emoji}</button>)}</div>}
    <dialog ref={details} className="reaction-details" aria-label="Message reactions"
      onClick={e=>{if(e.target===details.current)details.current.close();}}>
      <section>
        <header><strong>Message reactions</strong><button type="button" autoFocus aria-label="Close" onClick={()=>details.current.close()}>×</button></header>
        <div className="reaction-filters" role="group" aria-label="Filter reactions">
          <button type="button" aria-pressed={!selected} onClick={()=>setFilter("")}>All {people.length}</button>
          {[...counts].map(([emoji,count])=><button type="button" key={emoji} aria-pressed={selected===emoji} onClick={()=>setFilter(emoji)}>{emoji} {count}</button>)}
        </div>
        {people.filter(r=>!selected || r.text===selected).map(r=>r.actor==="self"
          ? <button className="reaction-person" type="button" key={r.actor} disabled={busy} onClick={()=>choose(r.text)}>
              <span>You<small>Click to remove</small></span><span>{r.text}</span></button>
          : <div className="reaction-person" key={r.actor}><ContactHighlight id={peer}><SenderLabel sender={peer}/></ContactHighlight><span>{r.text}</span></div>)}
        {!people.length && <p>No reactions</p>}
        {error && <small role="alert">{error}</small>}
      </section>
    </dialog>
    {error && <small role="alert">{error}</small>}
  </div>;
}

function IncomingBubble({body,authorLabel,item,children,menu,quote,mid,seen,onSeen,onResolved,preferenceKey,allowRead}) {
  const bubble = useRef(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (seen || !allowRead) return;
    let visible = false;
    let started = false;
    let mounted = true;
    function acknowledge() {
      if (!mounted || started || !visible || !allowsReadReceipts(preferenceKey) || document.visibilityState !== "visible" || !document.hasFocus()) return;
      started = true;
      stopWatching();
      sendSeen(item.sender).then(() => onSeen(item.id)).catch(err => {
        if (mounted) setError(err.message);
      });
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting && entry.intersectionRect.height > 0;
      acknowledge();
    });
    function stopWatching() {
      observer.disconnect();
      document.removeEventListener("visibilitychange", acknowledge);
      window.removeEventListener("focus", acknowledge);
    }
    observer.observe(bubble.current);
    document.addEventListener("visibilitychange", acknowledge);
    window.addEventListener("focus", acknowledge);
    return () => { mounted = false; stopWatching(); };
  }, [item.sender,item.id,attempt,seen,onSeen,preferenceKey,allowRead]);
  return <article className="bubble incoming" ref={bubble} data-mid={mid || undefined}>
    {menu}
    <strong>{authorLabel || <ContactName id={item.sender}><SenderLabel sender={item.sender} onResolved={onResolved}/></ContactName>}</strong>
    {quote}
    {item.kind && <Preview kind={item.kind} src={item.src} filename={item.filename} incoming={item}/>}
    <div className="body-text">{body}</div><div className="meta"><time>{new Date(item.timestamp).toLocaleDateString()} · {item.time}</time></div>
    {children}
    {allowRead && error && <div className="error" role="status">Read receipt failed · {error}
      <button type="button" onClick={() => { setError(""); setAttempt(value => value + 1); }}>Retry read receipt</button>
    </div>}
  </article>;
}

function Ticks({ack}) {
  if (ack === -1) return "Failed";
  if (!ack) return "Pending";
  const label = ack >= 3 ? "Read" : ack === 2 ? "Delivered" : "Sent";
  return <span className={ack >= 3 ? "receipt read" : "receipt"} title={label}>
    <svg viewBox="0 0 22 14" width="21" height="14" aria-hidden="true">
      <path d="m1 8 4 4 11-11" />{ack >= 2 && <path d="m9 10 2 2L21 1" />}
    </svg> {label}
  </span>;
}

function Delivery({item, acknowledgments, active}) {
  const results = item.results.map(result => ({...result,
    ack: mergeAck(result.ack, acknowledgments.get(result.id))}));
  const failed = results.some(r => !r.ok || r.ack === -1);
  const accepted = results.filter(r => r.ok && r.ack !== -1).length;
  const stage = results.reduce((lowest, r) => Math.min(lowest, r.ack ?? 0), 4);
  return <details><summary>{results.length < item.total ? (active ? "Sending…" : "Status unknown") : failed ? "View failures" : <Ticks ack={stage}/>} · {accepted}/{item.total}</summary>
    {results.map(r => <div className="result" key={r.number}><ContactHighlight id={r.number}>+{r.number}</ContactHighlight> · {r.ok ? <Ticks ack={r.ack}/> : r.error}
      {r.request && <details><summary>Request payload</summary><pre>{r.request}</pre></details>}</div>)}
  </details>;
}

// `nav` (super users' tabs) sits in the mast; while `panel` is shown the chat stays mounted but hidden, so drafts,
// history and the live stream (which carries session-ended) survive switching tabs.

// Notices that make a customer "New" until their chat is opened (the server's rule).
const aboutCustomer = item => item.type === "contact.assigned" || item.type === "requirement.assigned";
// Is something on screen that this Escape press should close instead of the open chat?
// An open menu or popover (its button says aria-expanded="true") or a dialog. Team-chat and
// pop-up chat windows mark their headers expanded while open; those are not menus. Elements
// in hidden tabs (no layout boxes) do not count.
function escapeTaken() {
  return [...document.querySelectorAll('[aria-expanded="true"]:not(.tc-head-main),dialog[open],[aria-modal="true"]')]
    .some(element => element.getClientRects().length > 0);
}

export default function App({onLogout,nav,panel,role,username,fullName,onShowChat,teamChat,onSendingChange,account}) {
  const [calls, dispatchCall] = useIncomingCalls();
  // Clients who got a holding reply and are still waiting (newest first).
  const [waiting, setWaiting] = useState([]);
  // What an admin assigned to this user (customers, a WhatsApp number, a
  // requirement), until opened or dismissed (newest first).
  const [assignments, setAssignments] = useState([]);
  // Dismissed in the bell: one notice, or several together (a grouped entry).
  // A customer's notice only leaves the bell; it stays as the chat's "New" tag
  // until that chat is opened. A WhatsApp number's notice is removed.
  const dismissAssignment = useCallback(target => {
    const ids = Array.isArray(target) ? target : [target];
    if (!ids.length) return;
    setAssignments(previous => previous.flatMap(item => !ids.includes(item.id) ? [item] : aboutCustomer(item) ? [{...item,hidden:true}] : []));
    const request = ids.length === 1 ? authorizedFetch("/api/assignment-notices/" + encodeURIComponent(ids[0]), {method:"DELETE"})
      : authorizedFetch("/api/assignment-notices", {method:"DELETE",headers:{"Content-Type":"application/json"},body:JSON.stringify({ids})});
    request.catch(() => {});
  }, []);
  const [newChatOpen,setNewChatOpen] = useState(false);
  const [unassignedOpen,setUnassignedOpen] = useState(false);
  const [message,setMessage] = useState("");
  const [attachments,setAttachments] = useState([]);
  const attachment = attachments[0];
  const [menu,setMenu] = useState(false);
  const [sending,setSending] = useState(false);
  useEffect(()=>{onSendingChange(sending);},[sending,onSendingChange]);
  const [reactions,setReactions] = useState(new Map());
  const [history,setHistory] = useState([]);
  // The history as last rendered, for work outside a state update (saving a bulk album's rows).
  const historyNow = useRef(history);
  historyNow.current = history;
  const [error,setError] = useState("");
  const [acknowledgments,setAcknowledgments] = useState(new Map());
  const trackedIds = useRef(new Set());
  const early = useRef(null);
  const [receiveStatus, setReceiveStatus] = useState("Connecting");
  const [sessionIdentity,setSessionIdentity] = useState(null);
  useEffect(() => {
    if (role !== "admin" && role !== "super_user") return;
    const controller = new AbortController();
    let timer, checkedAt = 0;
    async function refreshIdentity() {
      clearTimeout(timer);
      checkedAt = Date.now();
      try {
        const response = await authorizedFetch("/api/session-identity",{cache:"no-store",signal:controller.signal});
        if (!response.ok) throw new Error("Session identity unavailable");
        const identity = await response.json();
        if (!controller.signal.aborted) setSessionIdentity(identity);
      } catch {
        if (!controller.signal.aborted) setSessionIdentity({session:SESSION,number:null});
      } finally {
        // Every minute while the tab is visible; a hidden tab catches up when it is shown.
        if (!controller.signal.aborted) timer = setTimeout(()=>{ if (document.visibilityState === "visible") refreshIdentity(); },60000);
      }
    }
    const shown = () => { if (document.visibilityState === "visible" && Date.now() - checkedAt >= 60000) refreshIdentity(); };
    document.addEventListener("visibilitychange",shown);
    refreshIdentity();
    return () => { controller.abort(); clearTimeout(timer); document.removeEventListener("visibilitychange",shown); };
  }, [role]);
  const sessionName = sessionIdentity?.session || SESSION;
  const sessionLine = sessionIdentity?.number || (sessionIdentity ? "Number unavailable" : "Loading number…");
  const [streamGeneration, reopenStream] = useState(0);
  const [loaded,setLoaded] = useState(false);
  const [storageError,setStorageError] = useState("");
  const [view,setView] = useState("");
  const labelId = view.startsWith("label:") ? view.slice(6) : "";
  const [labelFilter,setLabelFilter] = useState("");
  const filterLabel = labelId || labelFilter;
  // The filter's Archive choice: WhatsApp's archived chats, not a campaign (label-chats.js).
  const archiveFilter = filterLabel === ARCHIVED;
  const [labels,setLabels] = useState(null);
  const [audience,setAudience] = useState(null);
  const [labelError,setLabelError] = useState("");
  const [revision,refreshLabels] = useState(0);
  const hasAdminAccess=role==="admin" || role==="super_user";
  // Admins: who handles each customer in this number, changeable from the chat list.
  const assignees=useContactAssignees(hasAdminAccess,{username,name:fullName});
  const [deletingLabel,setDeletingLabel]=useState(false);
  // The chats this person pinned to the top of their own list in this number.
  const pins=usePinnedChats();
  // This number's labels and who carries each (label-board.js, shared with the CRM
  // board), for the row menu's label ticks. Not read while another tab covers the chat.
  const inboxSession=useInboxSession();
  const labelBoard=useLabelBoard(panel?"":inboxSession);
  const labelChoices=useMemo(()=>(labelBoard.data?.labels??[]).map(item=>({id:item.id,name:item.name||"Label "+item.id,color:colorOf(item)})),[labelBoard.data]);
  // chat key (phone digits, or digits@lid while the phone is unknown) -> label IDs carried
  const carriedLabels=useMemo(()=>{
    const map=new Map();
    for(const item of labelBoard.data?.labels??[])for(const member of item.members){
      const key=member.phone||member.lid+"@lid";
      if(map.has(key))map.get(key).push(item.id);else map.set(key,[item.id]);
    }
    return map;
  },[labelBoard.data]);
  // The message being forwarded: {id, preview}.
  const [forwarding,setForwarding]=useState(null);
  // The message the next one replies to (quotes): {key (the chat), id, author, text}.
  const [replyTo,setReplyTo]=useState(null);
  const [notice,setNotice]=useState("");
  useEffect(()=>{if(!notice)return;const timer=setTimeout(()=>setNotice(""),6000);return ()=>clearTimeout(timer);},[notice]);
  // Files dragged over the open chat.
  const [dropping,setDropping]=useState(false);
  const dragDepth=useRef(0);
  const [personalChats,setPersonalChats]=useState({});
  const [deletingChat,setDeletingChat]=useState(null);
  function rememberPersonalChats(incoming){
    setPersonalChats(prev=>{
      const additions=Object.entries(incoming || {}).filter(([id,at])=>at>(prev[id] || 0));
      return additions.length?{...prev,...Object.fromEntries(additions)}:prev;
    });
  }
  const [historyChanges,setHistoryChanges]=useState(null);
  useEffect(()=>{
    const controller=new AbortController();
    async function sync(){
      try{
        const response=await authorizedFetch("/api/business-labels/history-changes",{signal:controller.signal});
        if(!response.ok)throw new Error();
        const changes=await response.json();
        if(!controller.signal.aborted){
          rememberPersonalChats(changes.personalChats);
          setHistoryChanges(prev=>JSON.stringify(prev)===JSON.stringify(changes)?prev:changes);
        }
      }catch{if(!controller.signal.aborted)setStorageError("Could not sync deleted conversations.");}
    }
    sync();
    // Only while the tab is on screen; returning to it catches up at once.
    const timer=setInterval(()=>{if(document.visibilityState==="visible")sync();},60000);
    const shown=()=>{if(document.visibilityState==="visible")sync();};
    document.addEventListener("visibilitychange",shown);
    return ()=>{controller.abort();clearInterval(timer);document.removeEventListener("visibilitychange",shown);};
  },[revision]);
  const [managingLabels,setManagingLabels]=useState(false);
  useEffect(() => {
    const refresh = () => refreshLabels(value => value + 1);
    window.addEventListener("focus",refresh);
    return () => window.removeEventListener("focus",refresh);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    setAudience(null);
    setLabelError("");
    async function load() {
      const list = await businessLabels(signal);
      if (signal.aborted) return;
      setLabels(list);
      // The list under a campaign filter pages itself (label-chats.js); every member is
      // read only for the campaign composer, from the server's resolved copy.
      if (!labelId) return;
      if (!list.some(label => label.id === labelId)) throw new Error("This campaign is no longer available.");
      const {members,total} = await labelAudience(labelId,signal);
      if (!signal.aborted) setAudience({labelId,members,total});
    }
    let loading=false;
    async function refresh(){
      if(loading)return;
      loading=true;
      try{await load();if(!signal.aborted)setLabelError("");}
      catch(err){if(!signal.aborted)setLabelError(err.message);}
      finally{loading=false;}
    }
    refresh();
    const timer=setInterval(()=>{if(document.visibilityState==="visible")refresh();},60000);
    return () => {clearInterval(timer);controller.abort();};
  }, [labelId,revision]);
  const [contacts,setContacts] = useState(new Map());
  const [viewed,setViewed] = useState(new Set());
  const seen = useRef(new Map());
  // Saved history belongs to one WhatsApp account; until the open inbox is
  // confirmed (just after switching inboxes) nothing is written.
  const confirmed = useRef(account);
  confirmed.current = account;
  const persist = useCallback((store,key,value) => {
    if (!confirmed.current) return;
    save(store,key,value).catch(() => setStorageError("History could not be saved in this browser. Check available storage."));
  }, []);
  // A bulk album is one job: the lead row is tracked, and its photos, videos and files
  // (rows with jobOf) each take their own part of every recipient's result (applyJob).
  const broadcasts = useMemo(() => broadcastTracker(username, (item, confirmed) => {
    if (confirmed) {
      for (const row of applyJob(historyNow.current,item)) {
        if (row.id !== item.id && row.jobOf !== item.id) continue;
        for (const result of row.results || []) if (result.id) trackedIds.current.add(result.id);
        persist("messages",row.id,{...row,src:row.blob ? undefined : row.src});
      }
    }
    setHistory(previous => applyJob(previous,item));
  }), [username,persist]);
  useEffect(() => () => broadcasts.close(), [broadcasts]);
  const rememberReaction = useCallback(change => {
    const key = change.id + "|" + change.actor;
    persist("reactions",key,change);
    setReactions(prev => prev.get(key)?.at > change.at ? prev : new Map(prev).set(key,change));
  },[persist]);
  const onSeen = useCallback(id => {
    seen.current.set(id,true);
    persist("seen",id,true);
  }, [persist]);
  const onResolved = useCallback((sender,number) => {
    setContacts(prev => prev.get(sender) === number ? prev : new Map(prev).set(sender,number));
    persist("contacts",sender,number);
  }, [persist]);
  useEffect(() => {
    if (!account) return;
    let active = true;
    loadHistory().then(data => {
      if (!active) return;
      const messages = data.messages.filter(item => !item.job || item.owner === username);
      for (const item of messages) {
        if (item.blob) { item.src = URL.createObjectURL(item.blob); blobUrls.current.add(item.src); }
        for (const r of item.results || []) if (r.id) trackedIds.current.add(r.id);
      }
      setHistory(messages);
      for (const item of messages) if (item.job && !item.jobOf) broadcasts.track(item);
      setReactions(data.reactions);
      setAcknowledgments(data.receipts);
      seen.current = data.seen;
      setViewed(data.viewed);
      setContacts(data.contacts);
    }).catch(() => { if (active) setStorageError("Saved history could not be opened."); })
      .finally(() => { if (active) setLoaded(true); });
    return () => { active = false; };
  }, [username,broadcasts,account]);
  // The chat list's refresh (useWahaHistory), called when the live stream comes
  // back: messages that came while it was away were not received live.
  const refreshChats = useRef(null);
  // Each person's own unread counts (chat-reads.js): opening a chat clears it for this
  // person only. A live message asks for them again shortly after (the stream below).
  const reads = useChatReads(inboxSession,contacts,!panel);
  const nudgeReads = useRef(null);
  nudgeReads.current = reads.nudge;
  // A customer no one holds wrote: their assignment may have just changed (prime manager).
  // A customer wrote into an archived chat: WhatsApp takes it out of Archived, so the archived
  // list is read again in a moment and the chat comes back into the list.
  const nudgeArchived = useRef(null);
  const nudgeAssignees = useRef(null);
  nudgeAssignees.current = sender => {
    const phone = String(sender || "").split("@")[0];
    if (assignees.ready && /^\d+$/.test(phone) && !assignees.assigneesOf(phone).length) assignees.nudge();
  };
  const streamWasReady = useRef(false);
  useEffect(() => {
    if (!loaded) return;
    const stream = new EventSource(inboxUrl("/api/incoming-text"));
    // WhatsApp reported a status change for this number (it also does so while the
    // number keeps working). The availability check asks again at once and decides
    // whether this view stays (inbox-availability.js); the stream is kept, and the
    // chat list is read again in case messages were missed meanwhile.
    let statusRefresh;
    stream.addEventListener('inbox-status',()=>{
      window.dispatchEvent(new Event('whatix-inbox-status'));
      clearTimeout(statusRefresh);
      statusRefresh=setTimeout(()=>refreshChats.current?.(),4000);
    });
    listenForCalls(stream, dispatchCall);
    stream.addEventListener("ready", () => {
      setReceiveStatus("Listening for messages");
      // Not the first connection (the list is loading then): a reconnect.
      if (streamWasReady.current) refreshChats.current?.();
      streamWasReady.current = true;
    });
    // Each new connection starts with the full list, so reconnects stay in sync.
    stream.addEventListener("client.waiting.snapshot", event => {
      try { setWaiting(JSON.parse(event.data).sort((a,b) => b.since - a.since)); } catch { /* malformed: keep the current list */ }
    });
    stream.addEventListener("client.waiting", event => {
      try { const alert = JSON.parse(event.data); setWaiting(previous => [alert, ...previous.filter(item => item.id !== alert.id)]); } catch { /* malformed */ }
    });
    stream.addEventListener("client.attended", event => {
      try { const {id} = JSON.parse(event.data); setWaiting(previous => previous.filter(item => item.id !== id)); } catch { /* malformed */ }
    });
    // Each new connection starts with the full list, so reconnects and other tabs stay in sync.
    stream.addEventListener("assignment.snapshot", event => {
      try {
        const rows = JSON.parse(event.data);
        if (!Array.isArray(rows)) return;
        setAssignments(rows);
        // Reminders shared with this user may have changed while the stream was away.
        if (rows.some(row => row.type === "reminder.shared")) announceReminders();
      } catch { /* malformed: keep the current list */ }
    });
    stream.addEventListener("assignment.added", event => {
      try {
        const notice = JSON.parse(event.data);
        // The same thing assigned again replaces its earlier notice, as on the server.
        setAssignments(previous => [notice, ...previous.filter(item => item.id !== notice.id && noticeSubject(item) !== noticeSubject(notice))]);
        // A reminder shared with this user: the bell's due list and the Calendar reread at once.
        if (notice.type === "reminder.shared") announceReminders();
      } catch { /* malformed */ }
    });
    // Dismissed in the bell (here or in another tab): out of the bell, still "New" on the chat.
    stream.addEventListener("assignment.hidden", event => {
      try { const {ids} = JSON.parse(event.data); setAssignments(previous => previous.map(item => ids.includes(item.id) ? {...item,hidden:true} : item)); } catch { /* malformed */ }
    });
    stream.addEventListener("assignment.removed", event => {
      try {
        const {id,ids,all} = JSON.parse(event.data), gone = Array.isArray(ids) ? ids : [id];
        setAssignments(previous => all ? [] : previous.filter(item => !gone.includes(item.id)));
      } catch { /* malformed */ }
    });
    stream.addEventListener("reaction", event => rememberReaction(JSON.parse(event.data)));
    stream.addEventListener("receipt", event => {
      const {id,ack} = JSON.parse(event.data);
      if (trackedIds.current.has(id) || broadcasts.hasActiveJobs()) {
        persist("receipts",id,ack);
        setAcknowledgments(prev => new Map(prev).set(id, mergeAck(prev.get(id), ack)));
      }
      if (early.current) {
        early.current.set(id, mergeAck(early.current.get(id), ack));
      }
    });
    // Admin revoke: the server names the reason on this stream; end locally and in sibling tabs.
    stream.addEventListener("session-ended", event => {
      let reason;
      try { reason = JSON.parse(event.data)?.reason; } catch { /* malformed: ignore */ }
      if (reason === "admin_revoked") { stream.close(); sessionRevoked(); }
      else if (reason === "signed_in_elsewhere") { stream.close(); signedInElsewhere(); }
    });
    // A drop may mean the session ended while we weren't listening (missed event, sleep): ask /me, at most every 10 s.
    // If the browser gave up on the stream (e.g. a 401 before a token refresh) but the session is fine, open a new one.
    let rechecked = 0;
    stream.onerror = () => {
      dispatchCall({type:"clear"});
      setReceiveStatus("Reconnecting");
      if (Date.now() - rechecked < 10000) return;
      rechecked = Date.now();
      checkSession().then(ok => ok, () => true).then(ok => {
        if (ok && stream.readyState === EventSource.CLOSED) setTimeout(() => reopenStream(n => n + 1), 3000);
      });
    };
    stream.onmessage = event => {
      const item = JSON.parse(event.data);
      const time = new Date(item.timestamp).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"});
      persist("messages",item.id,{...item,time});
      setHistory(previous => previous.some(existing => existing.id === item.id)
        ? previous : [...previous, {...item, time}]);
      if (item.sender) { nudgeReads.current?.(); nudgeAssignees.current?.(item.sender); nudgeArchived.current?.(item.sender); }
    };
    return () => {
      clearTimeout(statusRefresh);
      stream.close();
      dispatchCall({type:"clear"});
    };
  }, [loaded,persist,streamGeneration,dispatchCall,broadcasts]);
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  const lock = useRef(false);
  const currentBatch = useRef(null);
  const pickers = useRef({});
  const viewport = useRef(null);
  function jumpToLatest() {
    if (viewport.current) viewport.current.scrollTop = 0;
  }
  const blobUrls = useRef(new Set());
  const menuBox = useRef(null);
  const key = labelId ? view : conversationKey(view ? view.split(",") : [], contacts);
  const members = audience?.labelId === labelId ? audience.members : [];
  const labelNumbers = conversationKey(members,contacts);
  // A campaign message goes to at most BULK_MAX people (bulk.js). Everyone in the
  // campaign is listed in the picker; a campaign of up to BULK_MAX people starts with all of
  // them chosen, a larger one with nobody until the sender chooses.
  const campaignMembers = labelId && labelNumbers ? labelNumbers.split(",") : [];
  const [picks,setPicks] = useState(() => new Map());
  const picked = picks.get(labelId);
  const campaignChosen = picked ? campaignMembers.filter(id => picked.includes(id))
    : campaignMembers.length <= BULK_MAX ? campaignMembers : [];
  const numbers = labelId ? campaignChosen : view ? key.split(",") : [];
  const [choosing,setChoosing] = useState(false);
  // Recipients who never wrote to this number, found just before sending (bulk.js).
  const [bulkWarning,setBulkWarning] = useState(null);
  const bulkApproved = useRef("");
  const composer = useRef(null);
  // The campaign composer's recipients (view "label:<id>"): every member, from the server (labelAudience).
  const audienceLoaded = !!labelId && audience?.labelId === labelId;
  // Regular users only see chats whose every member is one of their assigned numbers (null until loaded).
  const [assignedNumbers,setAssignedNumbers] = useState(null);
  const restricted = role === "user";
  const visibleToUser = id => !restricted || (!!assignedNumbers && id.split(",").every(member => assignedNumbers.has(member)));
  const selectedId = view && !labelId && !view.includes(",") ? (view.includes("@") ? view : view+"@c.us") : "";
  // The dates shown in the open chat (date-range.js): this month until changed.
  const dateRange = useDateRange();
  const remote = useWahaHistory(selectedId,contacts,!restricted,rememberLidPhones,dateRange);
  refreshChats.current = remote.refresh;
  // The chat list under a campaign filter: the label's chats a page at a time, newest
  // first (label-chats.js), their rows taken into the list like its own pages.
  const labelList = useLabelChats(filterLabel, remote.take, revision);
  // Chats archived on WhatsApp are left out of the list, except under the Archive filter;
  // a campaign filter still lists its members (18 December 2026).
  const archivedChats = useArchivedChats(revision);
  const archivedKeys = useMemo(() => new Set(archivedChats.members.length ? conversationKey(archivedChats.members,contacts).split(",").filter(Boolean) : []), [archivedChats.members,contacts]);
  const tuckedAway = id => !filterLabel && archivedKeys.has(id);
  nudgeArchived.current = sender => { if (archivedKeys.size && archivedKeys.has(conversationKey([String(sender || "")],contacts))) archivedChats.nudge(); };
  const filterLoaded = !!filterLabel && labelList.loaded;
  const labelMembers = new Set(filterLoaded ? conversationKey(labelList.members,contacts).split(",").filter(Boolean) : []);
  // A regular user's label lists only their own customers; the server says how
  // many chats carry the label in all, so an empty or short list is explained.
  const labelShown = filterLoaded ? (labelList.count ?? labelMembers.size) : 0;
  const labelTotal = filterLoaded ? labelList.total : audienceLoaded ? audience.total : null;
  const chatsWord = n => n + (n === 1 ? " chat" : " chats");
  const labelReach = restricted && labelTotal != null && labelShown < labelTotal
    ? (labelShown ? labelShown + " of " + chatsWord(labelTotal) + " in this campaign are assigned to you"
      : chatsWord(labelTotal) + (labelTotal === 1 ? " has" : " have") + " this campaign; none are assigned to you")
    : archiveFilter ? (labelShown ? chatsWord(labelShown) + " archived on WhatsApp" : restricted ? "None of your customers’ chats are archived on WhatsApp" : "No chats are archived on WhatsApp")
    : labelShown + " individual chats";
  const emptyLabelReason = restricted && labelTotal
    ? chatsWord(labelTotal) + (labelTotal === 1 ? " has" : " have") + " this campaign, but none are assigned to you. An admin can assign them on the Assign Contacts tab."
    : "No individual chats are in this campaign yet. Add contacts to it with Manage campaigns.";
  const chatTimes=useMemo(()=>chatDeletionTimes(historyChanges,contacts),[historyChanges,contacts]);
  useEffect(()=>{
    if(!loaded || !historyChanges || (!chatTimes.size && !Object.keys(historyChanges.labels).length))return;
    cleanSavedHistory(historyChanges,chatTimes,contacts).catch(()=>setStorageError("Could not clean saved conversation history."));
  },[historyChanges,chatTimes,contacts,loaded]);
  const merged=useMemo(()=>{
    const apply=item=>applyHistoryChange(item,historyChanges,chatTimes,contacts);
    const local=history.map(apply).filter(Boolean);
    return mergeHistory(local,remote.messages,contacts).filter(item=>apply(item));
  },[history,remote.messages,historyChanges,chatTimes,contacts]);
  const deletion=useMessageDeletion(merged,view,!!panel);
  // Calendar reminders that have come due, for the bell.
  const reminders=useDueReminders();
  // Tasks an admin gave this user that they have not opened yet, for the bell.
  const newTasks=useNewTasks();
  // Super Admin: Outsiders whose subscription ends within 2 days or has ended, for the bell.
  const subscriptions=useSubscriptionAlerts(role==="super_user");
  // Quick replies: "/" in the composer lists this number's saved messages (QuickReplies.jsx).
  const messageField=useRef(null);
  // A chat opened from the list is ready for typing, with the caret after any draft. Only
  // with a mouse or trackpad: on a touch screen the keyboard would cover the chat. Never
  // from under an open dialog. After a send the box (disabled while sending) takes the
  // focus back when nothing else has it.
  const readyToType = useCallback(() => {
    const field = messageField.current;
    if (!field || field.disabled || field.hidden || !window.matchMedia?.("(pointer: fine)").matches) return;
    if (document.activeElement?.closest?.('[role="dialog"],dialog')) return;
    field.focus({preventScroll:true});
    const end = field.value.length;
    field.setSelectionRange(end,end);
  }, []);
  useEffect(() => {
    if (!key) return;
    const frame = requestAnimationFrame(readyToType);
    return () => cancelAnimationFrame(frame);
  }, [key,readyToType]);
  const wasSending = useRef(false);
  useEffect(() => {
    if (wasSending.current && !sending && (!document.activeElement || document.activeElement === document.body)) requestAnimationFrame(readyToType);
    wasSending.current = sending;
  }, [sending,readyToType]);
  // A reply with a photo or video adds it as an attachment of the message being written (the text
  // becomes its caption), through the same addFiles as the paperclip, a drop or a paste.
  const quick=useQuickReplyMenu({session:inboxSession,admin:hasAdminAccess,message,setMessage,textarea:messageField,
    disabled:sending || attachment?.kind==="voice",chatKey:key,attach:files=>addFiles(files)});
  const [deleteTarget,setDeleteTarget]=useState(null);
  const personalTimes=useMemo(()=>chatDeletionTimes({chats:personalChats},contacts),[personalChats,contacts]);
  const threads = useMemo(() => {
    const grouped = groupConversations(merged, contacts);
    for(const [id,items] of grouped){
      const cutoff=personalTimes.get(id);
      const current=cutoff?items.filter(item=>item.timestamp>cutoff):items;
      if(cutoff && !current.length)grouped.delete(id);
      else grouped.set(id,current.flatMap(item=>visibleCopies(item,deletion.states)));
    }
    for (const id of remote.directory.keys()) {
      const key = conversationKey([id],contacts);
      if (!grouped.has(key) && !chatTimes.has(key) && !personalTimes.has(key)) grouped.set(key,[]);
    }
    return grouped;
  }, [merged,contacts,remote.directory,deletion.states,chatTimes,personalTimes]);
  // A chat with nothing to show yet (its latest row was a system notice) is
  // ordered by when WhatsApp last saw activity in it.
  const activityByKey = useMemo(() => {
    const times = new Map();
    for (const [id,at] of remote.activity) {
      const chatKey = conversationKey([id],contacts);
      if (at > (times.get(chatKey) || 0)) times.set(chatKey,at);
    }
    return times;
  }, [remote.activity,contacts]);
  const lastActive = ([id,items]) => items.at(-1)?.timestamp || activityByKey.get(id) || 0;
  // The open conversation, limited to the chosen dates. The chat list is built from
  // every message (threads), so a chat never disappears from it because of the dates.
  const wholeThread = threads.get(key) || [];
  const visible = useMemo(()=>wholeThread.filter(item=>showsTime(item.timestamp,dateRange)),[wholeThread,dateRange]);
  // The open chat's messages by WhatsApp ID (without the chat part), so a reply can show
  // the message it quotes and scroll to it.
  const byStanza = useMemo(()=>{
    const map = new Map();
    for (const item of wholeThread) {
      const ids = item.sender ? [item.id.replace(/^(?:incoming|remote):/,"")] : (item.results || []).map(result => result.id);
      for (const id of ids) if (typeof id === "string" && /^(?:true|false)_/.test(id)) map.set(stanzaOf(id),item);
    }
    return map;
  },[wholeThread]);
  const outsideRange = wholeThread.length - visible.length;
  const activeKey = key;
  const groupId = !restricted && isGroupChat(key) ? key : "";
  const [detailsFor,setDetailsFor] = useState("");
  const [groupRevision,refreshGroup] = useState(0);
  const [roster,setRoster] = useState(null);
  useEffect(() => {
    if (!groupId) return;
    const controller = new AbortController();
    loadGroupMembers(groupId,controller.signal).then(members => {
      if (!controller.signal.aborted) setRoster({groupId,members});
    }).catch(err => {
      if (!controller.signal.aborted) setRoster({groupId,error:err.message});
    });
    return () => controller.abort();
  },[groupId,groupRevision]);
  const membersById = useMemo(() => new Map(roster?.members?.flatMap(member =>
    [member.id,member.phone].filter(Boolean).map(id => [id,member]))),[roster]);
  const groupContacts = useMemo(() => {
    const found = new Map();
    if (groupId) for (const item of visible) {
      if (item.sender !== groupId) continue;
      const author = messageAuthor(item);
      for (const id of [author.participant,author.participantLid].filter(Boolean)) {
        const previous = found.get(id);
        found.set(id,{phone:phoneId(author.participant) || previous?.phone,
          name:author.participantName || previous?.name});
      }
    }
    return found;
  },[visible,groupId]);
  function memberLabel(member,mention=false) {
    const contact = groupContacts.get(member.id) || groupContacts.get(member.phone);
    const name = member.name || contact?.name;
    const id = member.phone || contact?.phone || member.id;
    const number = phoneId(id);
    return <ContactName id={member.id || id} alternate={id} known={name} preferName={mention}>{number ? "+" + number.split("@")[0] :
      /^\d+@lid$/.test(id) ? <SenderLabel sender={id} groupMember mention={mention}/> : "Phone unavailable"}</ContactName>;
  }
  const photoIds = useMemo(()=>{
    const ids=new Map();
    function remember(raw){
      if(typeof raw!=='string'||!/^\d+@(lid|c\.us|s\.whatsapp\.net)$/.test(raw))return;
      const key=conversationKey([raw],contacts);
      if(!ids.has(key)||raw.endsWith('@lid'))ids.set(key,raw);
    }
    for(const raw of contacts.keys())remember(raw);
    for(const raw of remote.directory.keys())remember(raw);
    for(const [key,items] of threads){
      if(key.includes(',')||key.startsWith('label:'))continue;
      for(const item of items)remember(item.sender??item.recipients?.[0]);
    }
    return ids;
  },[contacts,remote.directory,threads]);
  // The chat list's rows, most recently active first. Under a campaign filter,
  // members whose chat has not been paged in yet are listed too (without a
  // preview until it arrives), since the list only holds the newest chats.
  // Pinned chats come first (the most recently active of them on top). One that has
  // not been paged in yet is listed too, like a campaign's members.
  // Assigned / Un-Assigned (not for regular users, who only ever see their own customers).
  // A customer is "assigned" when someone on this number holds them (any user or manager,
  // the prime manager included). Groups and broadcasts need no one and are listed under
  // Assigned; customers nobody holds, and linked IDs whose phone is unknown, under
  // Un-Assigned. Until the assignments are read, the list is not split.
  const [listTab,setListTabState] = useState(() => chatTab);
  const [unreadOnly,setUnreadOnly] = useState(false);
  const setListTab = value => { chatTab = value; setListTabState(value); };
  const listTabs = hasAdminAccess;
  const split = listTabs && assignees.ready;
  const bucketOf = id => id.includes(",") || isGroupChat(id) ? "assigned"
    : /^\d+$/.test(id) && assignees.assigneesOf(id).length ? "assigned" : "unassigned";
  const unreadChats = useMemo(() => {
    const result = new Map();
    if (reads.enabled) {
      for (const [raw,state] of reads.chats) {
        const id = conversationKey([raw],contacts);
        if (id === key || !(state.count || state.marked)) continue;
        const previous = result.get(id);
        result.set(id, previous ? {count:previous.count + state.count, marked:previous.marked || state.marked,
          last:Math.max(previous.last || 0,state.last || 0)} : state);
      }
    } else {
      for (const [id,items] of threads) {
        if (id.startsWith("label:")) continue;
        const count = items.reduce((n,item) => n + Number(!!item.sender && !item.remote && !viewed.has(item.id)),0);
        if (count) result.set(id,{count});
      }
    }
    return result;
  },[reads.enabled,reads.chats,contacts,key,threads,viewed]);
  const pinnedKeys = useMemo(() => new Set(pins.pinned.map(id => conversationKey([id],contacts))), [pins.pinned,contacts]);
  // Chats pinned in WhatsApp itself (on the phone): listed above everything, the newest
  // pin first, as the phone does; read only (WAHA cannot pin). Row key -> pin time.
  const phonePinned = useMemo(() => {
    const keys = new Map();
    for (const [id,at] of remote.phonePins) { const chatKey = conversationKey([id],contacts); if (at > (keys.get(chatKey) || 0)) keys.set(chatKey,at); }
    return keys;
  }, [remote.phonePins,contacts]);
  const chatRows = (() => {
    if (unreadOnly) {
      const rows = [];
      for (const [id] of unreadChats) {
        if (id === key || !visibleToUser(id) || tuckedAway(id) || (split && bucketOf(id) !== listTab) || (filterLabel && !labelMembers.has(id))) continue;
        if (!threads.has(id) && (chatTimes.has(id) || personalTimes.has(id))) continue;
        rows.push([id,threads.get(id) || []]);
      }
      return rows.sort(compareRows);
    }
    const rows = [...threads.entries()].filter(([id])=>!id.startsWith("label:") && visibleToUser(id) && !tuckedAway(id) && (!filterLabel || labelMembers.has(id)));
    if (filterLabel) { for (const id of labelMembers) if (!threads.has(id) && visibleToUser(id)) rows.push([id,[]]); }
    else { for (const id of pinnedKeys) if (id && !threads.has(id) && visibleToUser(id) && !archivedKeys.has(id) && !chatTimes.has(id) && !personalTimes.has(id)) rows.push([id,[]]); }
    return (split ? rows.filter(([id]) => bucketOf(id) === listTab) : rows).sort(compareRows);
  })();
  function compareRows(a,b) {
    const activity = row => lastActive(row) || (unreadOnly && unreadChats.get(row[0])?.last) || 0;
    return (phonePinned.get(b[0]) || 0) - (phonePinned.get(a[0]) || 0)
      || pinnedKeys.has(b[0]) - pinnedKeys.has(a[0]) || activity(b) - activity(a);
  }
  // Pin or unpin a row: a chat pinned under its linked ID is unpinned under that ID.
  async function togglePin(id,on) {
    if (on) return pins.toggle(id,true);
    for (const saved of pins.pinned.filter(item => conversationKey([item],contacts) === id)) await pins.toggle(saved,false);
  }
  // Add and remove labels of one chat-list row (a customer by phone, or by linked ID).
  async function changeRowLabels(id,add,remove) {
    const answer = await labelBoard.change(/^\d+$/.test(id) ? {phone:id} : {lid:id.split("@")[0]},add,remove);
    // The names' label colours are read again; the list filtered to a campaign follows at once.
    refreshLabels(value => value + 1);
    if (add.includes(filterLabel) || remove.includes(filterLabel)) labelList.adjust(id, add.includes(filterLabel));
    // A label that archives the chat on WhatsApp ("Needy"): say what WhatsApp did, and list it under Archive.
    if (answer?.archived === true) { setNotice("Label added. The chat was moved to Archived on WhatsApp. Find it under Archive in the campaign filter."); archivedChats.set(id,true); archivedChats.nudge(); if (archiveFilter) labelList.adjust(id,true); }
    else if (answer?.archived === false) setNotice("Label added, but WhatsApp did not move the chat to Archived. Remove the label and add it again, or archive the chat on the phone.");
    // The archiving label was taken off, or another label given: the chat is back in the normal list.
    if (answer?.unarchived === true) { setNotice("The chat was moved out of Archived on WhatsApp. It is back in the chat list."); archivedChats.set(id,false); archivedChats.nudge(); if (archiveFilter) labelList.adjust(id,false); }
    else if (answer?.unarchived === false) setNotice("Labels changed, but WhatsApp did not move the chat out of Archived. Unarchive it on the phone.");
    setAudience(previous => {
      if (!previous || !Array.isArray(previous.members) || (!add.includes(previous.labelId) && !remove.includes(previous.labelId))) return previous;
      const had = previous.members.includes(id), has = add.includes(previous.labelId);
      if (had === has) return previous;
      return {...previous,members:has ? [...previous.members,id].sort() : previous.members.filter(member => member !== id),
        total:previous.total == null ? previous.total : Math.max(0,previous.total + (has ? 1 : -1))};
    });
  }
  // Rows drawn so far: a long list (a big campaign, many pages) grows as it is
  // scrolled instead of drawing every row at once. Starts again per campaign.
  const [rowLimit,setRowLimit] = useState(ROW_WINDOW);
  useEffect(() => setRowLimit(ROW_WINDOW), [filterLabel,listTab,unreadOnly]);
  // Each tab's unread messages, live: the server's per-person counts cover every chat of
  // the number, not only the rows loaded so far (without them, the messages this browser
  // received live). The open chat counts as read, as its row shows.
  const tabUnread = (() => {
    if (!split) return null;
    const sum = {assigned:0,unassigned:0};
    for (const [id,state] of unreadChats) if (id !== key && !tuckedAway(id)) sum[bucketOf(id)] += state.count;
    return sum;
  })();
  const moreRows = chatRows.length > rowLimit;
  // Next page of chats from the server: the whole list's, or under a campaign
  // filter the campaign's (label-chats.js), 20 at a time either way.
  const pager = filterLabel ? {more:labelList.more,loadingMore:labelList.loadingMore,moreError:labelList.moreError} : remote;
  const morePages = (!unreadOnly || !!filterLabel) && !!(pager.more || pager.loadingMore || pager.moreError);
  function showMoreChats() {
    if (moreRows) setRowLimit(limit => limit + ROW_STEP);
    else pager.more?.();
  }
  const labelChats=useMemo(()=>Array.from(threads.keys())
    .filter(id=>/^\d+(?:@(lid|c\.us|s\.whatsapp\.net))?$/.test(id))
    .map(id=>({key:id,contactId:photoIds.get(id)??id})),[threads,photoIds]);
  const preferenceKey = activeKey ? "dispatch-read-receipts:"+SESSION+":"+activeKey : "";
  const allowRead = useSyncExternalStore(listenForReadPreference, () => allowsReadReceipts(preferenceKey));
  function changeReadPreference(checked) {
    try {
      if (checked) localStorage.setItem(preferenceKey, "on");
      else localStorage.removeItem(preferenceKey);
      window.dispatchEvent(new Event("read-preference-changed"));
    } catch { setStorageError("Could not save the read-receipt setting in this browser."); }
  }
  useEffect(() => {
    const unread = (threads.get(activeKey) || []).filter(item => item.sender && !item.remote && !viewed.has(item.id));
    if (!unread.length) return;
    let handled = false;
    function markViewed() {
      if (handled || document.visibilityState !== "visible" || !document.hasFocus()) return;
      handled = true;
      const ids = unread.map(item => item.id);
      setViewed(previous => new Set([...previous,...ids]));
      saveViewed(ids).catch(() => setStorageError("Unread counts could not be saved in this browser."));
      for (const sender of new Set(unread.map(item => item.sender))) if (!isGroupChat(sender)) markAttended(sender).catch(() => {});
    }
    markViewed();
    window.addEventListener("focus",markViewed);
    document.addEventListener("visibilitychange",markViewed);
    return () => {
      window.removeEventListener("focus",markViewed);
      document.removeEventListener("visibilitychange",markViewed);
    };
  }, [activeKey,threads,viewed]);
  // The open chat is read by this person (only while the window is in front), up to the
  // newest message the server counted. Asked once per chat and newest message.
  const readSent = useRef("");
  const openUnread = reads.enabled ? reads.lookup(activeKey) : null;
  useEffect(() => {
    // Not while another tab is shown: the chat stays mounted there, hidden.
    if (panel || !openUnread || !activeKey || activeKey.includes(",")) return;
    const mark = () => {
      const sent = activeKey + "|" + (openUnread.last ?? "") + "|" + !!openUnread.marked;
      if (readSent.current === sent || document.visibilityState !== "visible" || !document.hasFocus()) return;
      readSent.current = sent;
      reads.read(activeKey, openUnread.last ?? Date.now());
    };
    mark();
    window.addEventListener("focus",mark);
    document.addEventListener("visibilitychange",mark);
    return () => { window.removeEventListener("focus",mark); document.removeEventListener("visibilitychange",mark); };
  }, [activeKey,openUnread,reads,panel]);
  // Mark as unread / as read from a row's menu. The open chat is closed first, or
  // opening it would read it again at once.
  async function toggleRead(id,unread) {
    if (unread) { if (id === key) openChat(""); readSent.current = ""; await reads.markUnread(id); }
    else await reads.read(id, Date.now());
  }
  const isBroadcast = Boolean(labelId) || numbers.length > 1;
  const label = id => isGroupChat(id) ? remote.directory.get(id) || id : id.endsWith("@lid") ? id : "+" + id;
  function directLabel(id) {
    const raw = photoIds.get(id) || phoneId(id) || id;
    return <ContactName id={raw} alternate={id} known={remote.directory.get(raw)}>
      {id.endsWith("@lid") ? <SenderLabel sender={id} onResolved={onResolved}/> : label(id)}
    </ContactName>;
  }
  function highlightedRecipients(ids){
    return ids.map((id,i)=><Fragment key={id}>{i>0?", ":""}<ContactHighlight id={id}>{label(id)}</ContactHighlight></Fragment>);
  }
  const title = labelId ? labels?.find(item => item.id === labelId)?.name || "Campaign"
    : isBroadcast ? "Broadcast" : numbers.length ? label(numbers[0]) : "New chat";
  // Assignments still to show in the bell, and the customers of this WhatsApp
  // number whose chat the user has not opened since they were assigned ("New").
  const bellAssignments = useMemo(() => assignments.filter(item => !item.hidden), [assignments]);
  const newCustomers = useMemo(() => new Set(assignments.filter(item => aboutCustomer(item) && item.session === SESSION)
    .map(item => item.phoneNumber)), [assignments]);
  // Opening a newly assigned customer's chat (from the list, the bell or
  // anywhere else) ends its "New" tag, here and on the user's other devices.
  useEffect(() => {
    if (panel || !newCustomers.has(activeKey)) return;
    setAssignments(previous => previous.filter(item => !(aboutCustomer(item) && item.session === SESSION && item.phoneNumber === activeKey)));
    authorizedFetch("/api/assignment-notices/opened", {method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({session:SESSION,phoneNumber:activeKey})}).catch(() => {});
  }, [activeKey,newCustomers,panel]);
  // A regular user's own names for customers; null for admins (not offered to them).
  const aliases = useContactAliases(restricted);
  const [renaming,setRenaming] = useState("");
  const drafts = useRef(new Map());
  function openChat(next) {
    if (lock.current) return;
    if (next === view) {
      jumpToLatest();
      readyToType();
      return;
    }
    drafts.current.set(view || key, { message, attachments });
    const draft = drafts.current.get(next);
    setMessage(draft?.message || "");
    setAttachments(draft?.attachments || []);
    setMenu(false);
    setError("");
    setDetailsFor("");
    setView(next);
  }
  // Arrived from another tab to open a particular customer in this inbox.
  // A customer to open here, asked for from outside the Chat tab (openChatIn): when this
  // view mounts, and later while it stays open. A view of another inbox (about to be
  // replaced after a switch) leaves it for the one that follows.
  const takePending = useRef(null);
  takePending.current = () => { const key = takePendingChat(SESSION); if (key) { setLabelFilter(""); openChat(key); } };
  useEffect(() => {
    const opened = SESSION;
    takePending.current();
    const asked = () => { if (SESSION === opened) takePending.current(); };
    window.addEventListener(PENDING_CHAT,asked);
    return () => window.removeEventListener(PENDING_CHAT,asked);
  }, []);
  // A phone number pressed in a message (linkify.jsx, phone-links.js): its chat opens in
  // this inbox, as from New chat. A regular user only opens customers assigned to them.
  const openPressed = useRef(null);
  openPressed.current = phone => {
    if (!/^[1-9]\d{7,14}$/.test(phone)) return;
    if (restricted && !visibleToUser(phone)) { setNotice("+" + phone + " is not one of your assigned customers."); return; }
    onShowChat?.();
    setLabelFilter("");
    openChat(conversationKey([phone], contacts));
  };
  useEffect(() => {
    const pressed = event => openPressed.current(String(event.detail?.phone ?? ""));
    window.addEventListener(OPEN_NUMBER,pressed);
    return () => window.removeEventListener(OPEN_NUMBER,pressed);
  }, []);
  // The open chat's labels, for the Labels picker in its header: the same object the row menu gets
  // for that chat (direct chats only, by phone or linked ID), so both change labels the same way.
  const headLabels = !groupId && !isBroadcast && /^\d+(?:@lid)?$/.test(activeKey) ? {all:labelChoices,carried:carriedLabels.get(activeKey) || [],
    loading:!labelBoard.data && !labelBoard.error,error:labelBoard.data ? "" : labelBoard.error,onChange:(add,remove)=>changeRowLabels(activeKey,add,remove)} : null;
  const longest = numbers.reduce((a,b) => a.length >= b.length ? a : b, "");
  const file = attachment?.file;
  const url = attachment?.url?.trim();
  const validUrl = !!url && /^https?:\/\//i.test(url) && URL.canParse(url);
  // A queued bulk album travels to the server in one request, so its files share one size limit.
  const albumBytes = attachments.length > 1 && new Set(numbers).size >= QUEUED_FROM
    ? attachments.reduce((total,a) => total + (a.file ? 4 * Math.ceil(a.file.size / 3) : 0), 0) : 0;
  const sizeError = attachments.map(a => a.file && uploadSizeError(a.kind,longest,a.file,message,a.convert)).find(Boolean)
    || (albumBytes > BULK_ALBUM_BYTES ? "Together these files are too large for one bulk message (" + Math.ceil(albumBytes / 1048576) + " MB of "
      + Math.floor(BULK_ALBUM_BYTES / 1048576) + " MB once encoded). Remove some, or send them in two messages." : "");
  const ready = loaded && numbers.length && numbers.length <= BULK_MAX && !sizeError && (attachment ? file || validUrl : message.trim());

  useEffect(() => {
    const urls = blobUrls.current;
    return () => { for (const url of urls) URL.revokeObjectURL(url); };
  }, []);
  const chatHidden = Boolean(panel);
  useLayoutEffect(() => {
    if (!chatHidden) jumpToLatest();
  }, [activeKey,chatHidden]);

  useEffect(() => {
    if (!menu) return;
    const outside = e => { if (!menuBox.current?.contains(e.target)) setMenu(false); };
    const escape = e => { if (e.key === "Escape") setMenu(false); };
    document.addEventListener("pointerdown",outside);
    document.addEventListener("keydown",escape);
    return () => { document.removeEventListener("pointerdown",outside); document.removeEventListener("keydown",escape); };
  }, [menu]);

  // Escape closes the open chat and shows the neutral pane (ChatIdle), as in WhatsApp Web.
  // One thing per press: an open menu, popover or dialog, the quick-reply list or a reply
  // being written closes first (they handle Escape themselves). A key meant for a field
  // outside the conversation (the chat search) or for team chat and the pop-up chats is
  // left alone. The draft is kept (openChat), and focus goes back to the chat's row.
  const closeOnEscape = useRef(null);
  closeOnEscape.current = event => {
    if (!view || panel || lock.current) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("dialog,[role=dialog],.tc-dock,.tc-window")) return;
    if (target?.closest("input,textarea,select,[contenteditable=true]") && !target.closest(".window")) return;
    const row = document.querySelector('.chat-list .chat-row[aria-current="true"]');
    const refocus = !target || target === document.body || target.closest(".window");
    openChat("");
    if (refocus && row) requestAnimationFrame(() => { if (row.isConnected) row.focus({preventScroll:true}); });
  };
  useEffect(() => {
    // Read before any handler runs: once a menu has closed itself, the press must not
    // also close the chat.
    let taken = false;
    const before = event => { taken = event.key === "Escape" && escapeTaken(); };
    const after = event => {
      if (event.key !== "Escape" || taken || event.defaultPrevented || event.isComposing || event.repeat
        || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      closeOnEscape.current(event);
    };
    window.addEventListener("keydown",before,true);
    window.addEventListener("keydown",after);
    return () => { window.removeEventListener("keydown",before,true); window.removeEventListener("keydown",after); };
  }, []);

  function discard(a) {
    if (a.file && !history.some(item => item.src === a.src)) {
      URL.revokeObjectURL(a.src);
      blobUrls.current.delete(a.src);
    }
  }
  function replaceAttachment(next) {
    attachments.forEach(discard);
    setAttachments(next ? [next] : []);
    setError("");
  }
  // kind: what the paperclip menu was asked for. Without it (a drop or a paste) each
  // file goes as what it is: a photo, a video, or otherwise a document.
  function addFiles(files,kind) {
    if (!files.length) return;
    const invalid = files.find(f => !f.size || (kind && kind !== "document" && !formats[kind].includes(f.type)));
    if (invalid) return setError("Unsupported or empty file: " + invalid.name);
    const keep = attachments.filter(a => a.file && a.kind !== "voice");
    if (keep.length + files.length > DROP_MAX) return setError("Attach up to " + DROP_MAX + " files to one message.");
    const added = files.map(raw => {
      const file = kind ? raw : namedFile(raw);
      const src = URL.createObjectURL(file);
      blobUrls.current.add(src);
      return {kind:kind || fileKind(file),file,src,convert:false};
    });
    attachments.filter(a => !keep.includes(a)).forEach(discard);
    setAttachments([...keep,...added]);
    setError("");
  }
  function pickFile(e,kind) {
    const files = Array.from(e.target.files);
    e.target.value = "";
    addFiles(files,kind);
  }
  // Photos, videos and files dropped on the open chat, or pasted into it (a
  // screenshot, an image copied on this computer), become attachments of the message
  // being written. Nothing is sent until Send is pressed.
  const canAttach = loaded && numbers.length > 0 && !sending && !panel;
  const attachFrom = useRef(null);
  attachFrom.current = transfer => {
    const files = transferFiles(transfer);
    if (!files.length) return false;
    if (!canAttach) { if (!panel && !sending) setError("Open a chat first, then drop or paste the file."); return true; }
    addFiles(files);
    return true;
  };
  const dropTarget = {
    onDragEnter: e => { if (!carriesFiles(e)) return; e.preventDefault(); dragDepth.current++; if (canAttach) setDropping(true); },
    onDragOver: e => { if (!carriesFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = canAttach ? "copy" : "none"; },
    onDragLeave: e => { if (!carriesFiles(e)) return; dragDepth.current = Math.max(0,dragDepth.current-1); if (!dragDepth.current) setDropping(false); },
    onDrop: e => { if (!carriesFiles(e)) return; e.preventDefault(); dragDepth.current = 0; setDropping(false); attachFrom.current(e.dataTransfer); }
  };
  useEffect(() => {
    // A file dropped beside the chat must never make the browser leave the app to show it.
    const guard = e => { if (carriesFiles(e)) e.preventDefault(); };
    // Pasted while the chat is open: into the message box, or with nothing focused.
    // Text is left to the box (a copy from Word or Excel carries a picture of it too),
    // and so is a paste into any other field or window (search, a pop-up chat).
    const pasted = e => {
      const target = e.target instanceof Element ? e.target : null;
      const field = target?.closest("input,textarea,select,[contenteditable=true]");
      if (target?.closest("dialog,.tc-window") || (field && !composer.current?.contains(field))) return;
      if (e.clipboardData?.getData("text/plain")) return;
      if (attachFrom.current(e.clipboardData)) e.preventDefault();
    };
    const ended = () => { dragDepth.current = 0; setDropping(false); };
    window.addEventListener("dragover",guard);
    window.addEventListener("drop",guard);
    window.addEventListener("dragend",ended);
    document.addEventListener("paste",pasted);
    return () => { window.removeEventListener("dragover",guard); window.removeEventListener("drop",guard); window.removeEventListener("dragend",ended); document.removeEventListener("paste",pasted); };
  }, []);
  function patchAttachment(target,changes) {
    setAttachments(prev => prev.map(a => a === target ? {...a,...changes} : a));
  }
  async function submit(e) {
    e.preventDefault();
    if (!ready || lock.current) return;
    lock.current = true;
    setSending(true);
    setMenu(false);
    setError("");
    // Set once the message is on its way: a manager's message to a customer nobody holds
    // makes that customer theirs on the server, so the assignments are read again after it.
    let dispatched = false;
    try {
      if (labelId) {
        const list = await businessLabels();
        setLabels(list);
        if (!list.some(item => item.id === labelId)) {
          setAudience(null);
          throw new Error("This campaign is no longer available.");
        }
        const fresh = await labelRecipients(labelId);
        if (conversationKey(fresh,contacts) !== labelNumbers) {
          setAudience({labelId,members:fresh});
          throw new Error("Campaign members changed. Review the updated recipients before sending.");
        }
      }
      if (numbers.length > BULK_MAX) throw new Error("A message can go to at most " + BULK_MAX + " people at a time.");
      // Before a message to several people: warn about those who never wrote to
      // this number (the main cause of WhatsApp bans), once per set of recipients.
      const signature = [...new Set(numbers)].sort().join(",");
      if (numbers.length > 1 && bulkApproved.current !== signature) {
        let found;
        try { found = await checkRecipients([...new Set(numbers)]); }
        catch (err) { found = {neverMessaged:[], unknown:[], failed:err.message}; }
        if (!mounted.current) return;
        if (found.neverMessaged.length || found.unknown.length || found.failed) {
          setBulkWarning({signature, recipients:[...new Set(numbers)], total:new Set(numbers).size,
            never:found.neverMessaged, unknown:found.unknown, failed:found.failed});
          return;
        }
        bulkApproved.current = signature;
      }
      // A reply quotes one message of a one-to-one chat (or group); it goes with the first part sent.
      const reply = replyTo?.key === key && numbers.length === 1 && !labelId ? replyTo : null;
      const newAlbumId = attachments.length > 1 ? crypto.randomUUID() : undefined;
      // The text goes with the first attachment only (its caption), as in WhatsApp; the
      // album shows it once. Kept on the attachment, so a retry after a partial failure
      // does not give it to a later photo.
      const queue = attachments.length ? attachments.map((item,index) =>
        ({...item, albumId:item.albumId || newAlbumId, withCaption:item.withCaption ?? index === 0})) : [null];
      const payloadOf = async attachment => {
        const file = attachment?.file, url = attachment?.url?.trim();
        if (file) return {filename:file.name,mimetype:file.type || "application/octet-stream",data:await readBase64(file)};
        if (!attachment) return undefined;
        const ext = attachment.mime.split("/")[1].replace("jpeg","jpg");
        return {filename:attachment.name.trim() || attachment.kind+"."+ext,mimetype:attachment.mime,url};
      };
      const everyone = [...new Set(numbers)];
      dispatched = true;
      // From QUEUED_FROM people the server sends it, 10-15 at a time. Every photo, video
      // and file of the message is one job (backend broadcasts.js `parts`): each person
      // gets the whole album together. Before 16 December 2026 each attachment was its own
      // job, so the second photo came only after the first's whole run, and a fourth was refused.
      if (everyone.length >= QUEUED_FROM) {
        const parts = [];
        for (const attachment of queue) {
          const kind = attachment?.kind || "text";
          const payload = await payloadOf(attachment);
          if (!mounted.current) return;
          parts.push({kind, text:attachment && !attachment.withCaption ? "" : message, ...(payload ? {file:payload} : {}),
            ...(kind === "video" || kind === "voice" ? {convert:!!attachment.convert} : {})});
        }
        const jobId = crypto.randomUUID();
        currentBatch.current = jobId;
        const pendingBody = JSON.stringify(parts.length === 1 ? {id:jobId, recipients:everyone, ...parts[0]} : {id:jobId, recipients:everyone, parts});
        const job = {status:"submitting",total:everyone.length,processed:0,sent:0,unsuccessful:0,nextBatchAt:0};
        const timestamp = Date.now(), time = new Date().toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"});
        const rows = queue.map((attachment,index) => ({
          // 1 ms apart: history is ordered by time alone, so equal times would come back
          // from storage in key order and shuffle the album, caption first or not.
          id:index ? crypto.randomUUID() : jobId, albumId:attachment?.albumId, recipients:[...numbers], timestamp:timestamp + index, time,
          blob:attachment?.file, text:parts[index].text, kind:attachment?.kind, recordedDuration:attachment?.recordedDuration,
          filename:parts[index].file?.filename, src:attachment?.src || attachment?.url?.trim(), total:everyone.length, results:[],
          owner:username, job, part:index, ...(index ? {jobOf:jobId} : {pendingBody, ...(parts.length > 1 ? {parts:parts.length} : {})}),
          ...(labelId ? {labelId} : {})}));
        for (const row of rows) await save("messages",row.id,{...row,src:row.blob ? undefined : row.src});
        setHistory(previous => [...previous,...rows]);
        const status = await broadcasts.track(rows[0],true);
        if (status === "rejected") throw new Error("Broadcast submission failed. Check the message status.");
        setAttachments([]);
        drafts.current.delete(key); setView(key); setMessage("");
        return;
      }
      for (const [index, attachment] of queue.entries()) {
        const file = attachment?.file, url = attachment?.url?.trim();
        const payload = await payloadOf(attachment);
        if(!mounted.current)return;
        const id = crypto.randomUUID();
        currentBatch.current = id;
        const recipients=everyone.filter(number=>!attachment?.sentTo?.includes(number));
        const replyId = index === 0 && reply && attachment?.kind !== "voice" ? reply.id : null;
        const caption = attachment && !attachment.withCaption ? "" : message;
        const batch = {id, albumId:attachment?.albumId, recipients:[...numbers], timestamp:Date.now(), blob:file, text:caption,
          ...(replyId ? {quotedId:replyId,quoteText:reply.text,quoteAuthor:reply.author} : {}), kind:attachment?.kind, recordedDuration:attachment?.recordedDuration, filename:payload?.filename, src:attachment?.src || url, time:new Date().toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"}), total:recipients.length, results:[]};
        const stored = {...batch,src:file ? undefined : batch.src};
        if (labelId) { batch.labelId = labelId; stored.labelId = labelId; }
        persist("messages",id,stored);
        setHistory(prev => [...prev,batch]);
        let accepted = 0;
        for (const number of recipients) {
          if(!mounted.current)return;
          let result = {number,ok:true};
          early.current = new Map();
          try {
            let response;
            if (attachment?.kind === "image") response = await sendImage(number,payload,caption,undefined,replyId);
            else if (attachment?.kind === "video") response = await sendVideo(number,payload,caption,attachment.convert,undefined,replyId);
            else if (attachment?.kind === "voice") response = await sendVoice(number,payload,attachment.convert);
            else if (attachment?.kind === "document") response = await sendFile(number,payload,caption,undefined,replyId);
            else response = await sendText(number,message,undefined,replyId);
            const {id:messageId,ack} = receipt(response);
            if (messageId) trackedIds.current.add(messageId);
            result.id = messageId;
            result.ack = mergeAck(ack, early.current.get(messageId));
            accepted++;
          } catch (err) { result = {number,ok:false,error:err.message,request:err.request}; }
          stored.results = [...stored.results,result];
          persist("messages",id,{...stored});
          early.current = null;
          setHistory(prev => prev.map(item => item.id === id ? {...item,results:[...item.results,result]} : item));
        }
        if (accepted<recipients.length && (attachment || !accepted)) {
          const failed=stored.results.find(result=>!result.ok);
          setError(failed.error);
          if (attachment) setAttachments([{...attachment,sentTo:[...(attachment.sentTo??[]),...stored.results.filter(result=>result.ok).map(result=>result.number)]},...queue.slice(index+1)]);
          return;
        }
        setAttachments(queue.slice(index + 1));
      }
      drafts.current.delete(key); setView(key); setMessage(""); if (reply) setReplyTo(null);
    } catch (err) { setError(err.message); }
    finally {
      currentBatch.current = null; lock.current = false; setSending(false);
      if (dispatched && hasAdminAccess && assignees.ready && numbers.some(number => /^\d+$/.test(number) && !assignees.assigneesOf(number).length)) assignees.nudge();
    }
  }

  function messageBody(item) {
    if (!groupId || !item.text?.includes("@")) return linkify(item.text);
    const currentMember = id => roster?.groupId === groupId && membersById.get(id);
    const knownId = digits => {
      const matches = [digits+"@lid",digits+"@c.us"].filter(id => currentMember(id) || groupContacts.has(id) || isSelfMention(id,sessionIdentity));
      return matches.length === 1 ? matches[0] : null;
    };
    return mentionParts(item.text,item.mentions || [],knownId).map((part,index) => {
      if (typeof part === "string") return <Fragment key={index}>{linkify(part)}</Fragment>;
      const member = currentMember(part.id);
      const phone = member?.phone || groupContacts.get(part.id)?.phone || contacts.get(part.id);
      const self = isSelfMention(part.id,sessionIdentity,phone);
      return <strong key={index}>@{self ? "you" : memberLabel(member || {id:part.id},true)}</strong>;
    });
  }
  // A message's text for a quote: its words, or what it is ("Photo", "Voice message").
  function quotePreview(item) {
    const text = (item.text || "").trim();
    if (text) return text.length > 300 ? text.slice(0, 300) + "…" : text;
    return item.kind === "video" ? "Video" : item.kind === "voice" ? "Voice message" : item.kind === "document" ? (item.filename || "Document") : item.kind ? "Photo" : "Message";
  }
  // The quoted message on top of a reply: who wrote it and its text, from the message in
  // this chat when it is loaded (clicking it scrolls there), else from what WhatsApp sent.
  function quoteBlock(item) {
    const target = stanzaOf(item.quotedId), original = byStanza.get(target);
    const mine = original ? !original.sender : /^true_/.test(item.quotedId);
    let who = item.quoteAuthor;
    if (original?.sender && groupId) { const a = messageAuthor(original); who = memberLabel((roster?.groupId === groupId && membersById.get(a.participant)) || {id:a.participant,name:a.participantName}); }
    else if (original) who = mine ? "You" : directLabel(activeKey);
    else if (!who) who = mine ? "You" : groupId ? "A member" : directLabel(activeKey);
    const text = original ? quotePreview(original) : item.quoteText || "Original message not loaded";
    const jump = () => {
      const el = original && viewport.current?.querySelector('[data-mid="' + CSS.escape(target) + '"]');
      if (!el) return;
      el.scrollIntoView({block:"center",behavior:window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth"});
      el.classList.remove("quoted-flash"); void el.offsetWidth; el.classList.add("quoted-flash");
      setTimeout(() => el.classList.remove("quoted-flash"), 1600);
    };
    return <button type="button" className={"bubble-quote" + (mine ? " mine" : "")} disabled={!original} onClick={jump}
      title={original ? "Show the quoted message" : undefined}><strong>{who}</strong><span>{text}</span></button>;
  }
  // inAlbum: drawn inside an album, which shows the bulk progress once under itself.
  function renderMessage(item,inAlbum=false) {
    const body = messageBody(item);
    const id = item.sender ? item.id.replace(/^incoming:/,"") : item.results?.length === 1 ? item.results[0].id : null;
    const controls = id && !item.display && <MessageReactions id={id} peer={item.sender || item.chatId || String(item.results[0].number).replace(/^(\d+)$/,"$1@c.us")} changes={reactions} onChange={rememberReaction} history={remote.messages.get((item.sender?"incoming:":"remote:")+id)?.reactions}/>;
    // Any message WhatsApp knows by its ID can be forwarded to another chat of this number.
    const sourceId = item.display ? null : item.sender ? item.id.replace(/^(incoming|remote):/,"") : item.results?.find(r => r.ok !== false && r.id)?.id;
    const onForward = typeof sourceId === "string" && /^(?:true|false)_/.test(sourceId) ? () => setForwarding({id:sourceId,
      preview:item.text || item.filename || (item.kind === "video" ? "Video" : item.kind === "voice" ? "Voice message" : item.kind === "document" ? "Document" : item.kind ? "Photo" : "Message")}) : null;
    const author = groupId && item.sender === groupId ? messageAuthor(item) : null;
    const member = author && roster?.groupId === groupId && membersById.get(author.participant);
    const authorName = item.sender ? (author ? memberLabel(member || {id:author.participant,name:author.participantName}) : directLabel(activeKey)) : "You";
    // Reply (quote) to a message of a one-to-one chat or group, as in WhatsApp.
    const onReply = typeof sourceId === "string" && /^(?:true|false)_/.test(sourceId) && !isBroadcast && !labelId ? () => {
      setReplyTo({key, id:sourceId, author:authorName, text:quotePreview(item)});
      requestAnimationFrame(() => messageField.current?.focus());
    } : null;
    const mid = typeof sourceId === "string" ? stanzaOf(sourceId) : "";
    const quote = item.quotedId && !item.display ? quoteBlock(item) : null;
    const menu = (onForward || onReply) && <MessageMenu onForward={onForward} onReply={onReply}/>;
    if(item.sender)return <IncomingBubble body={body} authorLabel={author && memberLabel(member || {id:author.participant,name:author.participantName})} key={item.id} item={item} menu={menu} quote={quote} mid={mid} seen={item.alreadyRead || seen.current.has(item.id)} allowRead={allowRead} preferenceKey={preferenceKey} onSeen={onSeen} onResolved={onResolved}>{controls}</IncomingBubble>;
    const eligible=item.results?.filter(r=>deletion.states.get(r.id)?.mine)??[];
    const showJob = item.job && !item.display && item.job.status !== "completed";
    const jobCard = showJob && !inAlbum;
    return <Fragment key={JSON.stringify([item.id,item.display])}><article className="bubble" data-mid={mid || undefined}>
    {(!!eligible.length || onForward || onReply)&&<MessageMenu receipts={eligible} onForward={onForward} onReply={onReply} onDelete={receipts=>setDeleteTarget({receipts,broadcast:isBroadcast})}/>}
    {quote}
    {item.display?<div className="message-placeholder">{item.display==='revoked'?deletionPlaceholder:'Checking message…'}</div>:<>
      {item.kind && <Preview kind={item.kind} src={item.src} filename={item.filename} recordedDuration={item.recordedDuration} incoming={item.chatId?item:undefined}/>}
      <div className="body-text">{body}</div></>}
    <div className="meta"><time>{new Date(item.timestamp).toLocaleDateString()} · {item.time}</time>{!showJob && <Delivery active={sending && item.id === currentBatch.current} item={item} acknowledgments={acknowledgments}/>}</div>
    {controls}
  </article>{jobCard && <BroadcastProgress item={item}/>}</Fragment>;
  }

  return <AliasContext.Provider value={aliases}><LabelHighlights labels={labels} contacts={contacts}>
    <Constellation/>
    <header className="mast"><div className="brand"><img className="logo" src="/whatix.svg" alt=""/>Whatix!</div>{nav}<div className="mast-end">{role !== "user" && <SessionPill name={sessionName} number={sessionLine}/>}<WaitingAlerts alerts={waiting} onDismiss={id => setWaiting(previous => previous.filter(item => item.id !== id))}
      onOpen={alert => { onShowChat?.(); openChat(alert.openKey); markAttended(alert.chatId).catch(() => {}); }}
      assignmentAlerts={bellAssignments} onDismissAssignment={dismissAssignment}
      taskAlerts={newTasks.alerts} onDismissTask={newTasks.dismiss} onOpenTask={task => { newTasks.dismiss(task.id); openTask(task); }}
      subscriptionAlerts={subscriptions.alerts} onDismissSubscription={subscriptions.dismiss} onOpenSubscription={openSubscription}
      reminderAlerts={reminders.alerts} onDismissReminder={reminders.dismiss} onOpenReminder={reminder => { reminders.dismiss(reminder.id); openReminder(reminder); }}
      onOpenAssignment={notice => {
        dismissAssignment(notice.id);
        // A reminder about one of this user's clients: the Calendar opens on it.
        if (notice.type === "reminder.shared") openReminder({id:notice.reminder.id,dueDate:notice.reminder.dueDate});
        // A WhatsApp number given to this user: open that number's inbox.
        else if (notice.type === "number.assigned") { if (notice.session !== SESSION) openInbox(notice.session); onShowChat?.(); }
        // A customer (or a requirement's customer), possibly on another of this user's numbers.
        else if (notice.session === SESSION) { onShowChat?.(); openChat(notice.phoneNumber); }
        else { openChatIn(notice.session, notice.phoneNumber); onShowChat?.(); }
      }}
      chatAlerts={teamChat.alerts} onOpenChat={alert => teamChat.open(alert.contactId)} onDismissChat={alert => teamChat.markRead(alert.contactId)}/>{onLogout && <button type="button" className="auth-logout" onClick={onLogout}>Log out</button>}{(fullName || username) && <AccountMenu name={fullName || username}/>}</div></header>
    <IncomingCalls calls={calls} dispatch={dispatchCall}/>
    <main id="panel-chat" role={nav ? "tabpanel" : undefined} aria-labelledby={nav ? "tab-chat" : undefined} hidden={!!panel} className={view ? "has-chat" : undefined}>
      <aside className="audience">
        {!panel && <InboxSwitcher sending={sending} admin={hasAdminAccess} username={username}/>}
        {/* Admins: the Assigned / Un-Assigned tabs take the "Chats" title's row (the title stays
            for screen readers), and its two buttons become icons, so the list starts no lower. */}
        {listTabs ? <div className="chat-list-heading has-tabs"><h2 className="visually-hidden">Chats</h2>
          <div className="chat-tabs" role="tablist" aria-label="Which chats">
          {[["assigned","Assigned"],["unassigned","Un-Assigned"]].map(([value,name]) => {
            const count = tabUnread?.[value] || 0;
            return <button key={value} type="button" role="tab" aria-selected={listTab === value} disabled={sending}
              aria-label={name + (count ? ", " + count + " unread message" + (count === 1 ? "" : "s") : "")} onClick={() => setListTab(value)}>
              <span>{name}</span>{count > 0 && <b className="chat-tab-count" aria-hidden="true">{count > 999 ? "999+" : count}</b>}</button>;
          })}</div>
          <div className="chat-list-actions">
          <button type="button" className="unassigned-trigger" aria-label="Unassigned contacts" title="Contacts of this number no user handles yet" disabled={sending}
            onPointerEnter={UnassignedContacts.preload} onFocus={UnassignedContacts.preload} onClick={()=>setUnassignedOpen(true)}><Icon name="userPlus" size={16}/></button>
          <button type="button" className="new-chat-icon" aria-label="New chat" title="New chat" disabled={sending} onPointerEnter={NewChatDialog.preload} onFocus={NewChatDialog.preload} onClick={()=>setNewChatOpen(true)}><Icon name="plus" size={17}/></button></div></div>
        : <div className="chat-list-heading"><h2>Chats</h2></div>}
        <div className="history-picker">
          <label htmlFor="business-label" className="visually-hidden">Campaign</label>
          {/* One row (filter + icon actions) so the chat list starts high in the sidebar. */}
          <div className="label-picker-row">
            <Dropdown id="business-label" label="Campaign" value={filterLabel} disabled={sending} icon={archiveFilter?"archive":filterLabel?undefined:"tag"}
              searchPlaceholder="Search campaigns" onChange={value=>{setLabelFilter(value);openChat(value && value !== ARCHIVED ? "label:"+value : "");}}
              options={[{value:"",label:"All chats",description:"No campaign filter",icon:"chat"},
                {value:ARCHIVED,label:"Archive",description:"Chats archived on WhatsApp",icon:"archive"},
                ...(filterLabel && !archiveFilter && !labels?.some(item=>item.id===filterLabel) ? [{value:filterLabel,label:"Unavailable campaign"}] : []),
                ...(labels??[]).map(item=>({value:item.id,label:item.name||"Campaign "+item.id,swatch:labelColor(item)}))]}/>
            <label className="unread-filter" title="Show only unread chats">
              <input type="checkbox" checked={unreadOnly} onChange={event=>setUnreadOnly(event.target.checked)}/>Unread
            </label>
            <button type="button" className="label-tool" aria-label="Manage campaigns" title="Manage campaigns" disabled={sending} onPointerEnter={ManageLabels.preload} onFocus={ManageLabels.preload} onClick={()=>setManagingLabels(true)}><Icon name="sliders" size={17}/></button>
            <button type="button" className="label-tool" aria-label="Refresh campaigns" title="Refresh campaigns" disabled={sending} onClick={()=>refreshLabels(value=>value+1)}><Icon name="refresh" size={17}/></button>
          </div>
          {archiveFilter ? (labelList.error ? <small className="error" role="alert">{labelList.error}</small> : <small role="status">{!filterLoaded ? "Loading chats…" : labelReach}</small>)
            : labelError ? <small className="error" role="alert">{labelError}</small>
            : !labels ? <small role="status">Loading campaigns…</small>
            : !labels.length ? <small role="status">Create a campaign (a WhatsApp Business label), add your chats to it, then refresh here.</small>
            : filterLabel && (labelList.error ? <small className="error" role="alert">{labelList.error}</small>
              : <small role="status">{!filterLoaded ? "Loading chats…" : labelReach}</small>)}
        </div>
        {restricted && <AssignedList chatsOnly={unreadOnly} onOpen={openChat} onLoaded={setAssignedNumbers} current={key} disabled={sending} fresh={newCustomers}/>}
        <nav className="chat-list" aria-label="Saved conversations">
          {chatRows.slice(0,rowLimit).map(([id,items])=>{
            const members = id.split(",");
            const broadcast = members.length > 1;
            const latest = items.at(-1);
            const eligible=latest&&!latest.sender?latest.results?.filter(r=>deletion.states.get(r.id)?.mine):null;
            // This person's own count from the server; without it (no message copy kept), the
            // messages this browser received live and has not shown yet.
            const own = unreadChats.get(id);
            const unread = own?.count || 0;
            const markedUnread = !unread && !!own?.marked;
            // Every chat gets the row menu: pin it; for a customer also the labels; and for
            // admins who handles a customer with a known phone.
            const direct = !broadcast && /^\d+(?:@lid)?$/.test(id);
            const hasMenu = direct || (!broadcast && isGroupChat(id));
            const assignable = hasAdminAccess && assignees.ready && !broadcast && /^\d+$/.test(id);
            const pinned = pinnedKeys.has(id), onPhone = phonePinned.has(id);
            return <div key={id} className="chat-list-entry"><button type="button" className="chat-row" aria-current={id===key ? "true" : undefined}
              disabled={sending} onClick={()=>openChat(id)}>
              <ContactAvatar broadcast={broadcast || isGroupChat(id)} contactId={photoIds.get(id)??id}>
                {unread > 0 && <span className="unread-count" aria-label={unread+" unread "+(unread===1 ? "message" : "messages")}>{unread > 99 ? "99+" : unread}</span>}
                {markedUnread && <span className="unread-count marked" role="img" aria-label="Marked as unread"/>}</ContactAvatar>
              <span className="row-copy"><strong>{(name => pinned || onPhone ? <span className="row-name">{name}</span> : name)(broadcast ? "Broadcast · "+members.length : isGroupChat(id) ? label(id) : directLabel(id))}{onPhone && <i className="row-pin phone" role="img" aria-label="Pinned on the phone" title="Pinned on the phone in WhatsApp. Pin or unpin it there."><Icon name="pin" size={13}/></i>}{pinned && <i className="row-pin" role="img" aria-label="Pinned" title="Pinned to the top of your list"><Icon name="pin" size={13}/></i>}{newCustomers.has(id) && <em className="row-new">New</em>}</strong>
                {broadcast && <span title={members.map(label).join(", ")}>{highlightedRecipients(members)}</span>}
                <small>{latest?.display==='revoked'?deletionPlaceholder:latest?.display==='checking'?'Checking message…':latest ? latest.text || (latest.filename || (latest.kind==="video" ? "Video" : "Photo")) : "Open conversation"}</small></span>
            </button>
            {hasMenu && <div className="row-assignee"><ChatRowMenu number={id} customer={isGroupChat(id) ? label(id) : /^\d+$/.test(id) ? "+"+id : "this chat"} disabled={sending}
              pin={{on:pinned,phone:onPhone,onToggle:on=>togglePin(id,on)}}
              read={reads.enabled ? {unread:unread > 0 || markedUnread,onToggle:on=>toggleRead(id,on)} : null}
              assign={assignable ? {assigned:assignees.assigneesOf(id),users:assignees.users,onPick:assignees.reassign,onRemove:assignees.unassign} : null}
              labels={!direct ? null : {all:labelChoices,carried:carriedLabels.get(id) || [],loading:!labelBoard.data && !labelBoard.error,error:labelBoard.data ? "" : labelBoard.error,
                onChange:(add,remove)=>changeRowLabels(id,add,remove)}}/></div>}
            {!!eligible?.length&&!sending&&<MessageMenu key={latest.id} preview receipts={eligible} onDelete={receipts=>setDeleteTarget({receipts,broadcast})}/>}
            </div>;
          })}
          {(unreadOnly || split) && !chatRows.length && !remote.loading && !morePages && !(filterLabel && !filterLoaded)
            && (!unreadOnly || (reads.enabled !== null && loaded && (!restricted || assignedNumbers) && (!listTabs || split))) &&
            <p className="chat-tab-empty" role="status">{unreadOnly ? "No unread chats" : listTab === "assigned" ? "No assigned chats" : "Every customer here is assigned"}{archiveFilter ? " in the archive." : filterLabel ? " in this campaign." : "."}</p>}
          {remote.loading && !remote.directory.size && <ListLoader rows={threads.size ? 3 : 7} label="Loading chats…"/>}
          {filterLabel && !filterLoaded && !labelList.error && <ListLoader rows={5} label={archiveFilter ? "Loading the archived chats…" : "Loading the campaign’s chats…"}/>}
          {!remote.loading && (moreRows || morePages) && <MoreChats onMore={showMoreChats}
            busy={!moreRows && pager.loadingMore} error={moreRows ? "" : pager.moreError} progress={Math.min(rowLimit,chatRows.length)}/>}
        </nav>{remote.error &&<div className="error" role="status">{remote.error}<button type="button" onClick={remote.retry}>Retry history sync</button></div>}{storageError && <small className="error" role="alert">{storageError}</small>}
      </aside>
      <section className={"window"+(dropping ? " is-dropping" : "")} aria-label="Selected conversation" {...dropTarget}>
        {!view ? <ChatIdle error={error} onNewChat={hasAdminAccess && !sending ? () => setNewChatOpen(true) : null}/> : <>
        {dropping &&<div className="drop-hint" aria-hidden="true"><Icon name="image" size={34}/><strong>Drop to attach</strong><span>Photos, videos and files are added to your message. Nothing is sent until you press Send.</span></div>}
        <header className="chat-head"><button type="button" className="chat-back" aria-label="Back to chats" disabled={sending} onClick={()=>openChat("")}><Icon name="back"/></button>{groupId ? <button type="button" className="group-icon" aria-label={"View members of " + title}
          aria-haspopup="dialog" onClick={() => {setDetailsFor(groupId);refreshGroup(n => n+1);}}>
          <ContactAvatar broadcast/></button> : <ContactAvatar broadcast={isBroadcast} contactId={photoIds.get(activeKey)??activeKey}/>}
          {groupId && detailsFor === groupId && <GroupDetails title={title}
            members={roster?.groupId === groupId ? roster.members : null} error={roster?.groupId === groupId && roster.error}
            memberLabel={memberLabel} onRetry={() => refreshGroup(n => n+1)} onClose={() => setDetailsFor("")}/>}
          <div><h1>{activeKey && !isBroadcast && !groupId ? directLabel(activeKey) : title}{aliases && /^\d+$/.test(activeKey) &&
            <button type="button" className="rename-button" aria-label={(aliases.has(activeKey) ? "Rename" : "Name") + " this contact (only you see it)"} title="Rename for yourself"
              onClick={() => setRenaming(activeKey)}><Icon name="edit" size={15}/></button>}</h1><small>{isBroadcast && numbers.length > 0 && <>{highlightedRecipients(numbers)} · </>}<span role="status">{receiveStatus}</span></small></div>
          {activeKey && <label className="read-preference"><input type="checkbox" checked={allowRead}
            onChange={e=>changeReadPreference(e.target.checked)}/> Allow messages to be read</label>}
          {/* One compact row: the dates shown, then the customer's CRM campaign, project,
              WhatsApp labels, stage and reminder bulb (the same as on their Board card).
              A customer known only by a linked ID gets the Labels picker alone. */}
          {activeKey && <div className="chat-tools">
            <DateRangeChip about="messages"/>
            {/^[1-9]\d{6,14}$/.test(activeKey) && !groupId && !isBroadcast ? <ChatCrm session={inboxSession} phone={activeKey} admin={hasAdminAccess} alias={aliases?.get?.(activeKey)}
              labels={headLabels} labelsDisabled={sending} holders={assignees.ready ? activeKey+":"+assignees.assigneesOf(activeKey).map(a => a?.username ?? a?.id ?? String(a)).join(",") : ""}/>
              : headLabels && <ChatLabelPicker customer={/^\d+$/.test(activeKey) ? "+"+activeKey : "this chat"} labels={headLabels} disabled={sending}/>}
          </div>}
        </header>
        {deletion.error&&<div className="error" role="alert">{deletion.error}<button type="button" onClick={deletion.refresh}>Retry message status</button></div>}
        <div className="thread" ref={viewport} role="log" aria-label="Chat messages">
          <div className="thread-content">
          {remote.older && <button type="button" onClick={()=>remote.older()}>Load older messages</button>}
          {activeKey && (dateRange.from || dateRange.to) && <div className="range-note" role="note">
            <span>Showing messages of {rangeLabel(dateRange)}{outsideRange>0 ? " · "+outsideRange+" other"+(outsideRange===1?"":"s")+" hidden" : ""}</span>
            <button type="button" onClick={()=>setDateRange("","")}>Show all dates</button></div>}
          {!visible.length && (labelId && audienceLoaded && !campaignMembers.length
            ? <div className="empty"><Icon name="contacts" /><h2>No one to message in this campaign</h2><p>{emptyLabelReason}</p></div>
            : <div className="empty"><Icon name="chat" /><h2>Start a conversation</h2><p>{key ? "Type a message or attach a file." : "Select a chat or enter recipients to begin."}</p></div>)}
          {attachmentGroups(visible).map(({items})=>items.length===1 ? renderMessage(items[0]) :
            <AttachmentAlbum messageBody={messageBody} key={"album:"+items[0].id} items={items} renderMessage={item => renderMessage(item,true)}
              renderProgress={item => <BroadcastProgress item={item}/>}/>)}
          </div>
        </div>
        <form onSubmit={submit} ref={composer}>
          {labelId && campaignMembers.length > 1 && <div className={"bulk-bar" + (numbers.length ? "" : " bulk-bar-pick")} role="status">
            <Icon name="users" size={17}/>
            <span>{numbers.length
              ? <>Sending to <strong>{numbers.length}</strong> of {campaignMembers.length} people in this campaign{numbers.length >= QUEUED_FROM && <> · 10–15 at a time, 10–15 minutes apart</>}</>
              : <>This campaign has <strong>{campaignMembers.length}</strong> people. Choose up to {BULK_MAX} to message.</>}</span>
            <button type="button" disabled={sending} onClick={() => setChoosing(true)}>{numbers.length ? "Change" : "Choose recipients"}</button>
          </div>}
          {/* Photos, videos and files: one row of small tiles (AttachmentStrip), so the conversation
              keeps its room on a laptop screen. A voice draft or a media link keeps its card. */}
          {attachments.length > 0 && attachments.every(a => a.file && a.kind !== "voice") ? <AttachmentStrip attachments={attachments} disabled={sending} max={DROP_MAX}
            onRemove={a => { discard(a); setAttachments(previous => previous.filter(item => item !== a)); }}
            onConvert={(a,convert) => patchAttachment(a,{convert})}
            onAdd={attachments.length < DROP_MAX ? () => setMenu(true) : null}/> :
          <div className="attachment-list">{attachments.map((attachment,index) => {
            const {file,src} = attachment;
            return <fieldset key={src || index} disabled={sending} className="attachment"><div className="attach-head"><strong>{file?.name || "Attach a media link"}</strong><button type="button" aria-label="Remove attachment" onClick={()=>{discard(attachment);setAttachments(previous=>previous.filter(a=>a!==attachment));}}><Icon name="close"/></button></div>
            {file ? <Preview kind={attachment.kind} src={attachment.src} filename={file.name} recordedDuration={attachment.recordedDuration}/> : <div className="link-fields">
              <label>Media type<Dropdown variant="compact" label="Media type" value={attachment.kind} menuMinWidth={180} onChange={kind=>patchAttachment(attachment,{kind,mime:formats[kind][0],name:""})}
                options={[{value:"image",label:"Image",icon:"image"},{value:"video",label:"Video",icon:"video"},{value:"document",label:"Document",icon:"document"}]}/></label>
              <label>URL<input type="url" value={attachment.url} onChange={e=>patchAttachment(attachment,{url:e.target.value})} placeholder="https://…" /></label>
              <label>Filename<input value={attachment.name} onChange={e=>patchAttachment(attachment,{name:e.target.value})} placeholder="Optional" /></label>
              <label>Format<Dropdown variant="compact" label="Format" value={attachment.mime} menuMinWidth={180} onChange={mime=>patchAttachment(attachment,{mime})}
                options={formats[attachment.kind].map(m=>({value:m,label:m}))}/></label>
              {validUrl && <Preview kind={attachment.kind} src={url} filename={attachment.name}/>}
            </div>}
            {attachment.kind==="video" && <label className="convert"><input type="checkbox" checked={attachment.convert} onChange={e=>patchAttachment(attachment,{convert:e.target.checked})}/> Convert with FFmpeg</label>}
          </fieldset>;})}</div>}
          {(sizeError || error) && <div className="error" role="alert">{sizeError || error}</div>}
          {notice && <div className="sent-note" role="status"><Icon name="check" size={15}/>{notice}</div>}
          {hasAdminAccess && selectedId && /^\d+@(lid|c\.us|s\.whatsapp\.net)$/.test(selectedId) && <button
            className="label-delete-trigger" type="button" disabled={sending} onClick={()=>setDeletingChat({
              id:selectedId.replace(/@s\.whatsapp\.net$/,"@c.us"),alias:photoIds.get(activeKey)?.replace(/@s\.whatsapp\.net$/,"@c.us"),key:activeKey
            })}>Delete from my chats…</button>}
          {labelId && hasAdminAccess && <button className="label-delete-trigger" type="button" disabled={sending} onClick={()=>setDeletingLabel(true)}>Delete campaign…</button>}
          {replyTo?.key === key && numbers.length === 1 && <div className="reply-bar" role="group" aria-label="Replying to a message">
            <Icon name="reply" size={16}/>
            <div className="reply-quote"><strong>Replying to {replyTo.author}</strong><span>{replyTo.text}</span></div>
            <button type="button" aria-label="Cancel reply" title="Cancel reply" disabled={sending} onClick={()=>{setReplyTo(null);messageField.current?.focus();}}><Icon name="close" size={14}/></button>
          </div>}
          <div className="compose"><div className="tools" ref={menuBox}>
            <button className="clip" type="button" aria-label="Attach media" aria-expanded={menu} disabled={sending} onClick={()=>setMenu(!menu)}><Icon name="clip"/></button>
            {menu && <div className="popover">{["image","video","document"].map(kind=><button key={kind} type="button" onClick={()=>{setMenu(false);pickers.current[kind].click();}}><Icon name={kind}/>{kind === "image" ? "Photo" : kind === "video" ? "Video" : "Document"}</button>)}
              <button type="button" onClick={()=>{setMenu(false);replaceAttachment({kind:"image",mime:"image/jpeg",url:"",name:"",convert:false});}}><Icon name="link"/>Media link</button></div>}
            {["image","video","document"].map(kind=><input hidden key={kind} type="file" multiple aria-label={"Choose "+kind} ref={el=>pickers.current[kind]=el} accept={kind === "document" ? undefined : formats[kind].join(",")} onChange={e=>pickFile(e,kind)}/>)}
          </div><textarea ref={messageField} {...quick.fieldProps} hidden={attachment?.kind==="voice"} aria-label={attachment ? "Caption" : "Message"} rows="1" disabled={sending} value={message} placeholder={attachment ? "Add a caption…" : "Type a message, or / for quick replies"} onChange={e=>{setMessage(e.target.value);quick.setCaret(e.target.selectionStart??e.target.value.length);}} onKeyDown={e=>{if(quick.onKeyDown(e))return;if(e.key==="Escape" && replyTo){e.preventDefault();setReplyTo(null);return;}if(e.key==="Enter" && !e.shiftKey && !e.nativeEvent.isComposing){e.preventDefault();e.currentTarget.form.requestSubmit();}}}/>
          {quick.menu}
          {!panel && numbers.length>0 && !message && !attachment ? <VoiceRecorder key={view+"|"+key} disabled={sending} onError={setError} onDraft={(recording,recordedDuration)=>{
            const src=URL.createObjectURL(recording);blobUrls.current.add(src);
            replaceAttachment({kind:"voice",file:recording,src,recordedDuration,convert:!/^audio\/ogg.*opus/i.test(recording.type)});
          }}/> : <button className="send" aria-label={attachment?.kind==="voice"?"Send voice note":"Send message"} disabled={!ready || sending}><Icon name="send"/></button>}</div>
        </form></>}
        {/* Outside the composer's form: React passes a portal's events up to its parents, so
            the dialog's own submit would otherwise also send the draft. */}
        {quick.dialog}
      </section>
    </main>
    {typeof panel === "function" ? panel(number => {
      setLabelFilter("");
      openChat(number);
    }, sending) : panel}
    {choosing && labelId && <RecipientPicker title={title} members={campaignMembers} initial={numbers}
      renderName={id => /^\d+$/.test(id) ? directLabel(id) : label(id)} onClose={() => setChoosing(false)}
      onSave={chosen => { setPicks(previous => new Map(previous).set(labelId, chosen)); setChoosing(false); setError(""); }}/>}
    {bulkWarning && <BulkWarning warning={bulkWarning} label={label} onClose={() => setBulkWarning(null)}
      onSendAll={() => { bulkApproved.current = bulkWarning.signature; setBulkWarning(null); setTimeout(() => composer.current?.requestSubmit()); }}
      onLeaveOut={() => {
        const kept = bulkWarning.recipients.filter(id => !bulkWarning.never.includes(id));
        // The people left have all written before (or could not be checked): no second warning for them.
        bulkApproved.current = [...kept].sort().join(",");
        setBulkWarning(null);
        if (labelId) setPicks(previous => new Map(previous).set(labelId, kept));
        else {
          // Keep the typed message and attachments on the narrowed chat.
          const draft = {message, attachments};
          openChat(conversationKey(kept, contacts));
          setMessage(draft.message); setAttachments(draft.attachments);
        }
      }}/>}
    {hasAdminAccess && newChatOpen && <Suspense fallback={null}><NewChatDialog onClose={()=>setNewChatOpen(false)} onDone={recipients=>{
      setNewChatOpen(false);
      setLabelFilter("");
      openChat(conversationKey(recipients,contacts));
    }}/></Suspense>}
    {hasAdminAccess && unassignedOpen && !panel && <Suspense fallback={null}><UnassignedContacts assignees={assignees} onClose={()=>setUnassignedOpen(false)}
      onOpenChat={number=>{setUnassignedOpen(false);setLabelFilter("");openChat(number);}}/></Suspense>}
    {managingLabels&&<Suspense fallback={null}><ManageLabels canCreate={hasAdminAccess} labels={labels??[]} initialId={labelId} chats={labelChats} onClose={()=>setManagingLabels(false)}
      onRefresh={(id,created)=>{
        if(created)setLabels(previous=>[...(previous??[]).filter(l=>l.id!==id),created]);
        openChat('label:'+id);
        refreshLabels(value=>value+1);
      }}/></Suspense>}
    {deletingChat&&hasAdminAccess&&<DeleteChatDialog id={deletingChat.id} alias={deletingChat.alias} contact={directLabel(deletingChat.key)}
      onClose={()=>setDeletingChat(null)} onDeleted={state=>{
        rememberPersonalChats(state);setDeletingChat(null);openChat("");drafts.current.delete(deletingChat.key);
      }}/>}
    {deletingLabel&&labelId&&hasAdminAccess&&<DeleteLabelDialog id={labelId} name={title}
      onClose={()=>setDeletingLabel(false)} onChange={()=>refreshLabels(n=>n+1)} onDeleted={()=>{
        setDeletingLabel(false);setLabels(prev=>prev?.filter(label=>label.id!==labelId));setLabelFilter("");
        openChat("");drafts.current.delete("label:"+labelId);refreshLabels(n=>n+1);
      }}/>}
    {forwarding && <ForwardDialog key={forwarding.id} messageId={forwarding.id} preview={forwarding.preview}
      chats={chatRows.filter(([id]) => !id.includes(",") && (/^\d+(?:@lid)?$/.test(id) || isGroupChat(id))).map(([id]) => ({id,
        search:[id,remote.directory.get(id),remote.directory.get(photoIds.get(id)),aliases?.get(id)].filter(Boolean).join(" ").toLowerCase()}))}
      groups={!restricted} renderName={id => isGroupChat(id) ? label(id) : directLabel(id)} onClose={() => setForwarding(null)}
      onDone={(sentTo,withMessage) => { setForwarding(null); setNotice("Forwarded to " + sentTo.length + (sentTo.length === 1 ? " chat" : " chats") + (withMessage ? ", with your message." : ".")); remote.refresh?.();
        // WhatsApp may show the forwarded copy a moment after it accepts the forward; the server
        // makes it the sender's when it appears, so Delete is asked about again shortly.
        for (const wait of [3000,15000,35000]) setTimeout(() => deletion.refresh(),wait); }}/>}
    {deleteTarget&&<DeleteMessageDialog {...deleteTarget} states={deletion.states} remove={deletion.remove} onClose={()=>setDeleteTarget(null)}/>}
    {renaming && aliases && <RenameContact key={renaming} phone={renaming} current={aliases.get(renaming) || ""} onClose={() => setRenaming("")}/>}
  </LabelHighlights></AliasContext.Provider>;
}
