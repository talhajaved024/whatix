// The Chat tab's campaign filter (8 December 2026): one label's chats, newest activity
// first, PAGE at a time, like the chat list itself. The server answers from its shared
// copies (backend /api/label-chats/:id: the CRM board's resolved members and the chat
// list's rows), so WhatsApp is not asked and the first page shows within a moment,
// whatever the label's size. Before, every member was read and every linked ID looked
// up from the browser before anything showed: a minute or more for a large label.
// - members: the customer keys listed so far (phone digits, or "<digits>@lid"), in the
//   server's order; their rows go into the chat list through `take` (waha-history.js),
//   so previews and times show as for any chat.
// - more(): the next page, asked as the list is scrolled near its end (MoreChats.jsx).
// - count: how many of the label's chats this person may see; total: how many carry it
//   (a regular user sees only their own customers, and the count explains the rest).
// - The first page is read again every minute while the tab is visible, and every 2 s
//   while the server is still reading chat times (activityPending, just after it
//   started): a list read then is replaced by the next read, since its order may be off;
//   otherwise members found there are added, never moved.
// - adjust(key, carries): a label given or taken in this tab shows at once.
import {useCallback,useEffect,useRef,useState} from "react";
import {authorizedFetch} from "./auth.js";

export const PAGE = 20;
// The filter's "Archive" choice (18 December 2026): not a campaign, but the customers whose
// chat WhatsApp keeps under Archived (backend /api/archived-chats, the same answer shape).
// The value can never be a label's ID (those are letters, digits, _ and -).
export const ARCHIVED = "@archived";
const REFRESH = 60000, SOON = 2000, SOON_MAX = 5;
// guessed: the list so far was read before the server knew every chat's time (just after
// it started), so its order may be off: the next read of the first page replaces it.
const empty = {labelId:"",members:[],next:null,total:null,count:null,loaded:false,guessed:false,loadingMore:false,moreError:"",error:""};

// Every customer whose chat is archived on WhatsApp (their keys, as `members` above), so the
// normal chat list can leave them out: they are listed only under the Archive filter
// (18 December 2026). Read once a minute while the tab is visible, and soon after nudge()
// (a customer wrote into an archived chat, which takes it out of Archived on WhatsApp;
// a label just archived one). set(key, archived): a change made in this tab, shown at once.
// A failed read keeps the last answer.
export function useArchivedChats(revision = 0) {
  const [members,setMembers] = useState([]);
  const reader = useRef(null), soon = useRef(0);
  useEffect(() => {
    const controller = new AbortController(), {signal} = controller;
    let timer = null;
    async function read() {
      try {
        const response = await authorizedFetch("/api/archived-chats?all=1", {cache:"no-store",signal});
        const body = response.ok ? await response.json().catch(() => null) : null;
        if (!signal.aborted && Array.isArray(body?.members)) setMembers(previous => {
          const next = body.members.filter(key => typeof key === "string");
          return next.length === previous.length && next.every((key,index) => key === previous[index]) ? previous : next;
        });
        return !!body?.activityPending;
      } catch { return false; }
    }
    async function loop() {
      clearTimeout(timer);
      const pending = document.visibilityState === "visible" ? await read() : false;
      if (!signal.aborted) timer = setTimeout(loop, pending ? SOON : REFRESH);
    }
    const shown = () => { if (document.visibilityState === "visible") loop(); };
    reader.current = loop;
    setMembers([]);
    loop();
    document.addEventListener("visibilitychange",shown);
    return () => { controller.abort(); clearTimeout(timer); clearTimeout(soon.current); reader.current = null; document.removeEventListener("visibilitychange",shown); };
  }, [revision]);
  const nudge = useCallback((wait = 3000) => { clearTimeout(soon.current); soon.current = setTimeout(() => reader.current?.(), wait); }, []);
  const set = useCallback((key,archived) => setMembers(previous => previous.includes(key) === archived ? previous : archived ? [key,...previous] : previous.filter(member => member !== key)), []);
  return {members,nudge,set};
}

export function useLabelChats(labelId, take, revision = 0) {
  const [state,setState] = useState(empty);
  const pager = useRef(null);
  useEffect(() => {
    setState({...empty,labelId});
    pager.current = null;
    if (!labelId) return;
    const controller = new AbortController(), {signal} = controller;
    let timer = null, soon = 0;
    async function read(offset) {
      const response = await authorizedFetch((labelId === ARCHIVED ? "/api/archived-chats" : "/api/label-chats/" + encodeURIComponent(labelId)) + "?limit=" + PAGE + "&offset=" + offset, {cache:"no-store",signal});
      const body = await response.json().catch(() => null);
      if (!response.ok || !Array.isArray(body?.members)) throw new Error(typeof body?.error === "string" ? body.error : (labelId === ARCHIVED ? "The archived chats" : "The campaign’s chats") + " could not be loaded (HTTP " + response.status + ").");
      signal.throwIfAborted();
      take({chats:body.chats ?? [],recent:body.recent,phones:body.phones});
      return body;
    }
    // A page's members after those already listed, each once.
    const merge = (listed,members) => { const seen = new Set(listed); return [...listed,...members.filter(key => typeof key === "string" && !seen.has(key))]; };
    function schedule(body) {
      clearTimeout(timer);
      const hurry = body?.activityPending && soon < SOON_MAX;
      soon = hurry ? soon + 1 : 0;
      timer = setTimeout(() => { if (document.visibilityState === "visible") first(true); else schedule(null); }, hurry ? SOON : REFRESH);
    }
    async function first(again = false) {
      let body = null;
      try {
        body = await read(0);
        setState(previous => {
          const keep = again && previous.loaded && !previous.guessed;
          return {...previous,labelId,loaded:true,error:"",total:body.total ?? null,count:body.count ?? previous.count,guessed:!!body.activityPending,
            members:keep ? merge(previous.members,body.members) : merge([],body.members),
            next:keep ? previous.next : body.next ?? null};
        });
      } catch (error) {
        if (signal.aborted) return;
        setState(previous => ({...previous,labelId,loaded:previous.loaded,error:error.message}));
      }
      if (!signal.aborted) schedule(body);
    }
    pager.current = {read,merge,signal};
    first();
    return () => { controller.abort(); clearTimeout(timer); pager.current = null; };
  }, [labelId,take,revision]);
  // The next page. One at a time; an answer for a label since left is dropped.
  const busy = useRef(false);
  const more = useCallback(() => {
    const current = pager.current;
    if (!current || busy.current || state.next === null || !state.loaded) return;
    busy.current = true;
    setState(previous => ({...previous,loadingMore:true,moreError:""}));
    current.read(state.next).then(body => {
      if (current.signal.aborted) return;
      setState(previous => ({...previous,members:current.merge(previous.members,body.members),next:body.next ?? null,total:body.total ?? previous.total,count:body.count ?? previous.count,
        guessed:previous.guessed || !!body.activityPending}));
    }).catch(error => {
      if (!current.signal.aborted) setState(previous => ({...previous,moreError:error.message}));
    }).finally(() => {
      busy.current = false;
      if (!current.signal.aborted) setState(previous => ({...previous,loadingMore:false}));
    });
  }, [state.next,state.loaded]);
  const adjust = useCallback((key,carries) => setState(previous => {
    if (!previous.loaded || previous.members.includes(key) === carries) return previous;
    const shift = carries ? 1 : -1;
    return {...previous,members:carries ? [key,...previous.members] : previous.members.filter(member => member !== key),
      count:previous.count == null ? null : Math.max(0,previous.count + shift),total:previous.total == null ? null : Math.max(0,previous.total + shift)};
  }), []);
  const mine = state.labelId === labelId;
  return {...(mine ? state : {...empty,labelId}),more:mine && state.next !== null && state.loaded ? more : null,adjust};
}
