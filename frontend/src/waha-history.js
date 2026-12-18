import {mentionedIds} from "./group-mentions.js";
import {messageAuthor} from "./group-members.js";
import { authorizedFetch } from "./auth.js";
import { receivedMedia } from "./media.js";
import { useCallback, useEffect, useRef, useState } from "react";
import { SESSION } from "./sender.js";
import { isGroupChat, conversationKey, quotedMessageId, quotedText } from "./conversations.js";
import { receipt } from "./receipts.js";
import { whenIdle } from "./lazy.js";
import { rangeQuery } from "./date-range.js";

// Read at call time: the open inbox can change without a page reload.
const base = () => "/api/" + encodeURIComponent(SESSION) + "/chats";
const limit = 50;
// Admins' chat list: chats per page, newest first. The first page shows at once;
// the next is asked for as the list is scrolled near its end (MoreChats.jsx).
export const CHAT_PAGE = 20;
// The rest of an admin's list is loaded behind the first page (the server answers
// it from its shared copy, chat-list.js, so this costs WhatsApp nothing): one page
// of this many whenever the browser is idle and the tab is visible, so search and
// the campaign tools see every chat. Not on a data-saving connection or a device
// with very little memory: there the list still grows as it is scrolled.
const BACKGROUND_PAGE = 50;
const backgroundAllowed = () => !(navigator.connection?.saveData || (navigator.deviceMemory || 8) <= 2);
const direct = /^\d+@(?:c\.us|lid|s\.whatsapp\.net)$/;
// When a chat was pinned in WhatsApp itself (seconds), or 0 (WEBJS: _chat.pin; others: pinned).
const phonePinOf = c => Number(c?._chat?.pin) > 0 ? Number(c._chat.pin) : c?._chat?.pinned === true ? 1 : 0;

// filter: extra query for a messages page (the shared date range, date-range.js).
async function page(path, offset, signal, size = limit, filter = "") {
  const messages = path.endsWith("/messages");
  const url = base() + path + "?limit=" + size + "&offset=" + offset + filter + "&downloadMedia=";
  let response = await authorizedFetch(url + messages, {signal});
  if ([502,503,504].includes(response.status)) {
    await response.body?.cancel();
    signal.throwIfAborted();
    response = await authorizedFetch(url + "false", {signal});
  }
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    const reason = typeof detail?.error === "string" ? " " + detail.error.slice(0,240) : "";
    const source = messages ? "Conversation history" : "Chat list";
    throw new Error(source + " (offset " + offset + ") returned HTTP " + response.status + "." + reason);
  }
  const data = await response.json();
  if (!Array.isArray(data)) throw new Error("WAHA returned an invalid history page.");
  return data;
}

// WAHA returns some older history messages that WhatsApp Web has not fully
// loaded (ackName UNKNOWN) without `timestamp` or `_data.t`; in practice these
// were messages containing links. Multiplying undefined gave NaN, which the
// chronological sort cannot place, so such a message stuck to the end of the
// thread like the latest one. Seconds since the epoch, or null when unknown:
function seconds(msg) {
  for (const value of [msg?.timestamp, msg?._data?.t, msg?._data?.mediaKeyTimestamp]) {
    const number = Number(value);
    if (value != null && Number.isFinite(number) && number > 0) return number;
  }
  return null;
}

// Milliseconds for each row of a WAHA message page. A row without a time is
// placed between its neighbours, since WAHA returns the page in time order.
export function pageTimestamps(rows) {
  const known = rows.map(seconds);
  const dated = known.filter(value => value != null);
  const newestFirst = dated.length < 2 || dated[0] >= dated.at(-1);
  return known.map((value, index) => {
    if (value != null) return value * 1000;
    let before = null, after = null;
    for (let j = index - 1; j >= 0 && before == null; j--) before = known[j];
    for (let j = index + 1; j < known.length && after == null; j++) after = known[j];
    const newer = newestFirst ? before : after, older = newestFirst ? after : before;
    if (newer != null && older != null) return (newer + older) * 500;
    if (older != null) return older * 1000 + 1;
    if (newer != null) return newer * 1000 - 1;
    return null;
  });
}

// WhatsApp keeps housekeeping rows in the message list: the "messages are
// end-to-end encrypted" / "security code changed" notices, system templates,
// group events, protocol rows and reaction rows. The phone shows them as small
// notices or not at all; they were never sent or received, so they are not
// shown as message bubbles here (reactions appear on the message they react to).
const systemRows = new Set(["e2e_notification","notification_template","notification","gp2","protocol",
  "broadcast_notification","pinned_message","keep_in_chat","reaction","debug","newsletter_notification"]);
const rowType = msg => msg?._data?.type || msg?.type || "";
export const isSystemRow = msg => systemRows.has(rowType(msg));
// What to show for a row with no text and no loaded media, by WhatsApp type.
const placeholders = {image:"Photo",video:"Video",sticker:"Sticker",document:"Document",ptt:"Voice message",audio:"Audio",
  location:"Location",vcard:"Contact card",multi_vcard:"Contact cards",revoked:"This message was deleted",
  ciphertext:"Waiting for this message",call_log:"Call",poll_creation:"Poll"};

// mediaUrl: passed to receivedMedia when the message is not the open inbox's.
export function historicalMessage(chatId, msg, fallback = null, mediaUrl) {
  if ((!direct.test(chatId) && !isGroupChat(chatId)) || !msg || isSystemRow(msg)) return null;
  const {id,ack} = receipt(msg);
  if (!id) return null;
  const number = chatId.replace(/@(?:c\.us|s\.whatsapp\.net)$/, "");
  const known = seconds(msg);
  const timestamp = known != null ? known * 1000 : fallback;
  if (!Number.isFinite(timestamp)) return null;
  const media = receivedMedia(msg, mediaUrl);
  const item = { id:(msg.fromMe ? "remote:" : "incoming:") + id, remote:true,
    ...(isGroupChat(chatId) ? {mentions:mentionedIds(msg)} : {}),
    reactions:Array.isArray(msg._data?.reactions) ? msg._data.reactions.map(r => ({actor:r.key?.fromMe ? "self" : "peer",text:r.text,at:Number(r.senderTimestampMs)||0})) : [],
    text:media.kind==="voice" ? "" : msg.body || (msg.hasMedia ? "" : placeholders[rowType(msg)] || "Message"), ...media, timestamp,
    time:new Date(timestamp).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"}) };
  // A reply: the ID of the message it quotes, and its text when WhatsApp sent it.
  const quote = quotedMessageId(msg) ? {quotedId:quotedMessageId(msg),quoteText:quotedText(msg)} : {};
  if (!msg.fromMe) return {...item,sender:chatId,...(isGroupChat(chatId) ? messageAuthor(msg) : {}),alreadyRead:ack >= 3,...quote};
  return {...item,chatId,recipients:[number],total:1,results:[{number,id,ack,ok:true}],...quote};
}

// A non-numeric time must never reach the comparator: NaN leaves items unsorted.
export const byTime = (a, b) => (Number.isFinite(a.timestamp) ? a.timestamp : 0) - (Number.isFinite(b.timestamp) ? b.timestamp : 0);

// A message this browser sent is already in `local`, so WhatsApp's row for the same
// message is left out. Not for a message sent to several people or to a campaign: that
// one shows in the broadcast's or campaign's own thread only, so each person's copy must
// still come from WhatsApp, or their own chat would not show what they were sent.
export function mergeHistory(local, remote, contacts = new Map()) {
  const ids = new Set(local.map(item=>item.id));
  const shared = item => !!item.labelId || (item.recipients?.length > 1 && conversationKey(item.recipients,contacts).includes(","));
  for (const item of local) {
    if (shared(item)) continue;
    for (const r of item.results || []) if (r.id) ids.add("remote:"+r.id);
  }
  const enriched = local.map(item => {
    const quote = !item.quotedId && item.sender && remote.get(item.id)?.quotedId;
    const quoteText = item.quoteText || remote.get(item.id)?.quoteText;
    const media = !item.src && remote.get(item.id);
    const restored = media?.src ? {...item,src:media.src,kind:media.kind,filename:media.filename} : item;
    const match = remote.get(item.id) || (item.results?.length === 1 && remote.get("remote:"+item.results[0].id));
    const withMentions = match?.mentions?.length ? {...restored,mentions:match.mentions} : restored;
    const row = quote ? {...withMentions,quotedId:quote,quoteText} : withMentions;
    if (!isGroupChat(item.sender) || !remote.get(item.id)?.participant) return row;
    const author = remote.get(item.id);
    return {...row, participantAlt:author.participant, participantLid:author.participantLid || row.participantLid, participantName:row.participantName || author.participantName};
  });
  return [...enriched,...[...remote.values()].filter(item=>!ids.has(item.id))].sort(byTime);
}

// includeGroups: an admin's view (every chat of the number, groups included).
// onPhones: told the phone behind each linked ID before the chats are shown.
// range: the shared date range. The open chat's messages are read for that period
// only (WAHA filters them), a page at a time; the chat list is not affected.
export function useWahaHistory(selectedId, contacts, includeGroups, onPhones, range) {
  const filter = range ? rangeQuery(range) : "";
  const [messages,setMessages] = useState(new Map());
  const [directory,setDirectory] = useState(new Map());
  // When each chat was last active, including system notices, so a chat whose
  // latest row is a notice keeps its place in the list.
  const [activity,setActivity] = useState(new Map());
  // Chats pinned in WhatsApp itself (on the phone): id -> when (seconds). Read only:
  // WAHA cannot pin; the list shows them first (App.jsx). Every row taken in says
  // whether it is pinned, so an unpin on the phone clears it with the next read.
  const [phonePins,setPhonePins] = useState(new Map());
  const notePins = useCallback(rows => setPhonePins(previous => {
    let next = null;
    for (const c of rows) {
      const at = phonePinOf(c), had = previous.get(c.id);
      if ((had || 0) === at) continue;
      next ??= new Map(previous);
      if (at) next.set(c.id,at); else next.delete(c.id);
    }
    return next ?? previous;
  }), []);
  const chatId = directory.has(selectedId) ? selectedId : [...directory.keys()].find(id =>
    contacts.has(id) && contacts.get(id)+"@c.us" === selectedId) || selectedId;
  const [overviewError,setOverviewError] = useState("");
  // True until the chat list has arrived (or failed), for the list's loader.
  const [loading,setLoading] = useState(true);
  const [messageError,setMessageError] = useState("");
  const [retry,setRetry] = useState(0);
  const [more,setMore] = useState(null);
  const [request,setRequest] = useState(null);
  // Admins' paged chat list: where the next page starts (null: none left), and
  // the page loader of the current inbox (dropped when it changes).
  const [cursor,setCursor] = useState(null);
  const [loadingMore,setLoadingMore] = useState(false);
  const [moreError,setMoreError] = useState("");
  const pager = useRef(null);
  // The background loader stops for this list after a failure (scrolling still asks).
  const backgroundOff = useRef(false);
  // When the newest page was last read, so a refresh is not repeated within seconds.
  const lastRefresh = useRef(0);
  function append(items) {
    setMessages(previous => {
      const next = new Map(previous);
      for (const item of items) if (item && (item.src || !next.get(item.id)?.src)) next.set(item.id,item);
      return next;
    });
  }
  // Rows of the chat list, as the server answers a page ({chats, recent, phones}), into
  // the list: names, last activity and each chat's newest real message. A chat whose
  // newest rows are only system notices is left out. Used by the list's own pages and by
  // the campaign filter's pages (label-chats.js). Returns how many were taken in.
  const phonesSeen = useRef(onPhones);
  phonesSeen.current = onPhones;
  const take = useCallback(({chats:page,recent,phones,pinnedChats}) => {
    if (!Array.isArray(page)) throw new Error("WAHA returned an invalid chat list.");
    if (phones) phonesSeen.current?.(phones);
    // The first page also brings the chats pinned on the phone from further down.
    const chats = Array.isArray(pinnedChats) ? [...page,...pinnedChats] : page;
    const listed = [], found = [];
    for (const c of chats) {
      if (!direct.test(c.id) && !isGroupChat(c.id)) continue;
      const rows = isSystemRow(c.lastMessage) ? recent?.[c.id] : null;
      if (Array.isArray(rows)) {
        const times = pageTimestamps(rows);
        const real = rows.map((msg,index)=>historicalMessage(c.id,msg,times[index])).filter(Boolean);
        if (!real.length) continue;
        found.push(...real);
      }
      listed.push(c);
    }
    setDirectory(previous => new Map([...previous,...listed.map(c=>[c.id,c.name || c._chat?.name || c.id])]));
    notePins(listed);
    // The newer of the two: a list answered from the server's recent copy never
    // moves back a chat that a live message has just moved up.
    setActivity(previous => new Map([...previous,...listed.map(c=>[c.id,Math.max(previous.get(c.id) || 0,(Number(c._chat?.t) || Number(c.lastMessage?.timestamp) || 0)*1000)])]));
    // The chat's own time (_chat.t) stands in if its last message has none.
    append([...listed.map(c=>historicalMessage(c.id,c.lastMessage,Number(c._chat?.t)*1000)),...found]);
    return page.filter(c => listed.includes(c)).length;
  }, [notePins]);
  useEffect(() => {
    const controller = new AbortController();
    setOverviewError("");
    // The inbox this list is for. An answer that arrives after the open inbox
    // changed belongs to the other WhatsApp number and is dropped unread.
    const opened = SESSION;
    const current = () => { if (SESSION !== opened) controller.abort(); controller.signal.throwIfAborted(); };
    function show(chats) {
      setDirectory(previous => new Map([...previous,...chats.map(c=>[c.id,c.name || c._chat?.name || c.id])]));
      notePins(chats);
      // The newer of the two: a list answered from the server's recent copy never
      // moves back a chat that a live message has just moved up.
      setActivity(previous => new Map([...previous,...chats.map(c=>[c.id,Math.max(previous.get(c.id) || 0,(Number(c._chat?.t) || Number(c.lastMessage?.timestamp) || 0)*1000)])]));
      // The chat's own time (_chat.t) stands in if its last message has none.
      append(chats.map(c=>historicalMessage(c.id,c.lastMessage,Number(c._chat?.t)*1000)));
    }
    // Admins: one page of the list per request, newest first, from where the
    // last page stopped. The server has already read the newest rows of every
    // chat whose latest row is a system notice (`recent`), so a notice-only
    // chat, which the phone does not list, never appears, and the others get
    // their newest real message. A chat the server could not read is kept and
    // ordered by activity. Returns where the next page starts, or null.
    async function loadPage(offset, size = CHAT_PAGE) {
      const query = new URLSearchParams({limit:size,offset,phones:1});
      const response = await authorizedFetch("/api/chat-list?"+query,{signal:controller.signal,cache:"no-store"});
      if (!response.ok) {
        const detail = await response.json().catch(() => null);
        throw new Error("Chat list returned HTTP " + response.status + "." + (typeof detail?.error === "string" ? " " + detail.error.slice(0,240) : ""));
      }
      const answer = await response.json();
      current();
      take(answer);
      const {next} = answer;
      return Number.isInteger(next) && next > offset ? next : null;
    }
    async function loadAll() {
      setCursor(await loadPage(0));
      lastRefresh.current = Date.now();
      pager.current = {loadPage,signal:controller.signal};
    }
    // Regular users: the server answers with just their assigned customers.
    async function loadAssigned() {
      for (let offset=0;;offset+=limit) {
        const chats = await page("/overview",offset,controller.signal);
        current();
        show(chats.filter(chat=>direct.test(chat.id)));
        if (chats.length < limit) break;
      }
    }
    const load = includeGroups ? loadAll : loadAssigned;
    setLoading(true);
    setCursor(null);
    setMoreError("");
    setLoadingMore(false);
    pager.current = null;
    backgroundOff.current = false;
    const done = () => { if (!controller.signal.aborted) setLoading(false); };
    load().catch(err=>{if (!controller.signal.aborted) setOverviewError(err.message);}).finally(done);
    return () => { controller.abort(); pager.current = null; };
  }, [retry,includeGroups]);
  // The next page of an admin's list. One at a time; an answer for an inbox
  // that has since been left is dropped (loadPage's own check). `quiet`: asked by
  // the background loader, whose failure stops it without an error on screen.
  const busy = useRef(false);
  const loadMore = useCallback((size = CHAT_PAGE, quiet = false) => {
    const current = pager.current;
    if (!current || busy.current || cursor === null) return;
    busy.current = true;
    setLoadingMore(true);
    setMoreError("");
    current.loadPage(cursor,size).then(next => { if (!current.signal.aborted) setCursor(next); })
      .catch(err => { if (current.signal.aborted) return; if (quiet) backgroundOff.current = true; else setMoreError(err.message); })
      .finally(() => { busy.current = false; if (!current.signal.aborted) setLoadingMore(false); });
  }, [cursor]);
  // The rest of the list, behind the first page: the next page once the browser
  // is idle, while the tab is visible. Each page that arrives schedules the next.
  useEffect(() => {
    if (!includeGroups || loading || cursor === null || loadingMore || moreError || backgroundOff.current || !backgroundAllowed()) return;
    let cancel = () => {};
    const go = () => { if (document.visibilityState === "visible") loadMore(BACKGROUND_PAGE,true); };
    const wait = () => { cancel(); cancel = whenIdle(go,3000); };
    const shown = () => { if (document.visibilityState === "visible") wait(); };
    wait();
    document.addEventListener("visibilitychange",shown);
    return () => { cancel(); document.removeEventListener("visibilitychange",shown); };
  }, [includeGroups,loading,cursor,loadingMore,moreError,loadMore]);
  // The newest chats again, merged in where the list already is: after the live
  // connection came back (App.jsx), or the tab is shown again after a while.
  // Messages that came meanwhile were not received live; the server's copy has
  // them. The rows already loaded and where the list continues stay as they are.
  const refresh = useCallback(() => {
    const current = pager.current;
    if (!current || current.signal.aborted || Date.now() - lastRefresh.current < 5000) return;
    lastRefresh.current = Date.now();
    current.loadPage(0).catch(() => { /* the next refresh tries again */ });
  }, []);
  useEffect(() => {
    if (!includeGroups) return;
    const shown = () => { if (document.visibilityState === "visible" && Date.now() - lastRefresh.current > 30000) refresh(); };
    document.addEventListener("visibilitychange",shown);
    return () => document.removeEventListener("visibilitychange",shown);
  }, [includeGroups,refresh]);
  useEffect(() => {
    setMessageError("");
    setMore(null);
    if (!chatId) return;
    // "Load older" belongs to one chat and one period: another period starts at its newest page.
    const offset = request?.chatId === chatId && request.filter === filter ? request.offset : 0;
    const controller = new AbortController();
    page("/"+encodeURIComponent(chatId)+"/messages",offset,controller.signal,limit,filter).then(rows=>{
      const times = pageTimestamps(rows);
      append(rows.map((msg,index)=>historicalMessage(chatId,msg,times[index])));
      if (rows.length >= limit) setMore({chatId,filter,offset:offset+limit});
    }).catch(err=>{if (!controller.signal.aborted) setMessageError(err.message);});
    return () => controller.abort();
  },[chatId,request,retry,filter]);
  return {messages,directory,activity,phonePins,loading,take,error:overviewError || messageError,retry:()=>setRetry(n=>n+1),
    more:!loading && cursor !== null ? () => loadMore() : null,loadingMore,moreError,refresh,
    older:more?.chatId === chatId && more.filter === filter ? ()=>setRequest(more) : null};
}
