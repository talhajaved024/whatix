import {isBusinessLabel} from './business-labels.js';

// The CRM board's "Labels" view: every WhatsApp Business label of one number with
// the customers that carry it, as one answer.
// - One copy per number, shared by everyone who opens the board, kept for `ttlMs`
//   (30 s); people asking at the same moment share one read. WAHA is asked once
//   for the labels and once per label, a few at a time, whoever is looking and
//   however many boards are open.
// - A member is a direct chat: {phone} when its phone is known, else {lid} (a
//   WhatsApp linked ID nobody has resolved yet). The same customer listed under
//   both IDs is one member. Linked IDs are answered from what the chat list
//   already knows (`knownPhone`, no request); the rest are looked up here, at most
//   `maxLookups` per read, and remembered: a linked ID's phone never changes. One
//   WAHA cannot resolve is not asked again for 10 minutes. Before asking one by
//   one, WAHA's whole list of known linked IDs is read (`/lids`, pages of
//   `LID_PAGE`, at most once a minute), so a label of thousands is resolved in a
//   few requests instead of thousands.
// - What is known about linked IDs survives stale() and WAHA's status events (they
//   come often, and once wiped every card fell back to "WhatsApp ID"). It is
//   forgotten only when the session is paired to another phone, or on reset().
// - Bounded: `maxLabels` labels, `maxMembers` members of each; `total` is how
//   many direct chats carry the label in all.
// - Never shared across phones: the copy belongs to the phone the session was
//   paired to when it was read (`account`), and reset() forgets everything,
//   linked IDs included (the number was re-paired or removed).
// - Never waited for after the first read (8 December 2026): an old copy (ttlMs) or
//   one marked stale() is answered at once and read again in the background. Linked
//   IDs get lookupBudgetMs (1.5 s) inside a read; the rest are resolved after it is
//   answered. While either is under way the answer says `settling`, and the browser
//   asks again within seconds (frontend label-board.js), so it fills in by itself.
// - stale(): a label or its members were changed through Whatix, or WhatsApp's
//   session status changed; the next request reads again (in the background).
// - applied(contactId, add, remove): a customer's labels were changed through Whatix
//   and WhatsApp confirmed it (business-labels.js). WhatsApp's list of a label's chats
//   (what the board reads) can still show the old labels for a while, and the card
//   jumped back to its old column on the next read. So the change is laid over every
//   answer until WhatsApp's own lists agree, or for RECENT_MS at most (then WhatsApp's
//   word stands). A later change to the same customer replaces it. Kept per customer,
//   at most RECENT_MAX, and forgotten with everything else on reset().
const DIRECT=/^(\d{1,20})@(c\.us|s\.whatsapp\.net|lid)$/;
const RECENT_MS=2*60000,RECENT_MAX=500;
const LID_CACHE=20000,LID_MISS_MS=10*60*1000,LID_PAGE=1000,LID_PAGES=10,LID_LIST_MS=60000;
const phoneDigits=value=>/^([1-9]\d{5,14})(?::\d+)?@(?:c\.us|s\.whatsapp\.net)$/.exec(typeof value==='string'?value:'')?.[1];
const lidDigits=value=>/^(\d{1,20})(?::\d+)?@lid$/.exec(typeof value==='string'?value:'')?.[1];
const jidOf=row=>{
  const id=typeof row==='string'?row:row?.id??row?.jid??row?.JID;
  return typeof id==='string'?id:id?._serialized??(id?.user && id.server?id.user+'@'+id.server:null);
};

export function labelBoard({read,knownPhone=()=>null,lidPhone=async()=>null,onLearn=()=>{},ttlMs=30000,now=Date.now,workers=4,
  maxLabels=60,maxMembers=3000,maxLookups=300,lookupBudgetMs=1500,retryMs=5000}){
  // copy: the last read ({account, at, labels with their raw chat IDs}); building: the read under way.
  let copy=null,building=null,dirty=false,failedAt=-Infinity,gen=0,listed=-Infinity,last=null;
  // learned / changes: bumped whenever a linked ID is resolved or a recent change comes or goes,
  // so the answer's `rev` (and the browser's stamp) changes with what is shown.
  let learned=0,changes=0,resolving=0,shaped=null;
  const lids=new Map(),misses=new Map(),asking=new Set();
  // customer key -> {member, labels: Map(label ID -> carries it), until}
  const recent=new Map();
  const sameMember=(a,b)=>a.phone?a.phone===b.phone:!b.phone && a.lid===b.lid;
  const order=(a,b)=>!a.phone===!b.phone?(a.phone||a.lid).localeCompare(b.phone||b.lid):a.phone?-1:1;
  // The answer with the recent changes laid over it (the copy itself is never changed).
  function overlay(built){
    if(!recent.size)return built;
    const t=now();
    for(const [key,change] of recent)if(change.until<=t){recent.delete(key);changes++;}
    if(!recent.size)return built;
    return {...built,labels:built.labels.map(label=>{
      let members=label.members,total=label.total;
      for(const change of recent.values()){
        const wanted=change.labels.get(label.id);
        if(wanted===undefined)continue;
        const has=members.some(member=>sameMember(member,change.member));
        if(wanted && !has){members=[...members,change.member].sort(order);total++;}
        else if(!wanted && has){members=members.filter(member=>!sameMember(member,change.member));total=Math.max(0,total-1);}
      }
      return members===label.members?label:{...label,members,total};
    })};
  }
  // A fresh read from WhatsApp: the changes it already shows need no laying over any more.
  function settle(built){
    for(const [key,change] of recent){
      for(const [id,wanted] of change.labels){
        const label=built.labels.find(item=>item.id===id);
        if(label && !label.failed && label.members.some(member=>sameMember(member,change.member))===wanted)change.labels.delete(id);
      }
      if(!change.labels.size){recent.delete(key);changes++;}
    }
  }
  async function each(items,work){
    const queue=[...items];
    await Promise.all(Array.from({length:Math.min(workers,queue.length)},async()=>{
      while(queue.length)await work(queue.shift());
    }));
  }
  const phoneOf=lid=>lids.get(lid) || knownPhone(lid) || null;
  const learn=(lid,phone)=>{
    if(lids.size>=LID_CACHE && !lids.has(lid))lids.delete(lids.keys().next().value);
    misses.delete(lid);lids.set(lid,String(phone));learned++;
  };
  // From WAHA's list (not through lidPhone): told to whoever keeps linked IDs for good.
  const listed_=(lid,phone)=>{learn(lid,phone);try{onLearn(lid,phone);}catch{/* keeping it is optional */}};
  // Every linked ID WAHA already knows the phone of. A WAHA without this list,
  // or a failed page, just leaves the rest to the one-by-one lookups.
  async function readKnown(started,wanted){
    if(now()-listed<LID_LIST_MS)return;
    listed=now();
    try{
      for(let page=0;page<LID_PAGES;page++){
        const rows=await read('/lids?limit='+LID_PAGE+'&offset='+page*LID_PAGE);
        if(started!==gen || !Array.isArray(rows))return;
        for(const row of rows){
          const lid=lidDigits(row?.lid),phone=phoneDigits(row?.pn);
          if(lid && phone && wanted.has(lid))listed_(lid,phone);
        }
        if(rows.length<LID_PAGE)return;
      }
    }catch{/* one by one below */}
  }
  // The phones behind unknown linked IDs: WAHA's whole list first, then one by one.
  // Runs on after the read is answered when it takes longer than lookupBudgetMs.
  async function resolve(started,unknown){
    resolving++;
    let rest=[];
    try{
      await readKnown(started,unknown);
      rest=[...unknown].filter(lid=>!lids.has(lid) && !asking.has(lid)).slice(0,maxLookups);
      for(const lid of rest)asking.add(lid);
      await each(rest,async lid=>{
        if(started!==gen)return;
        let phone=null;
        try{phone=await lidPhone(lid);}catch{/* asked again on a later read */}
        if(started!==gen)return;
        if(phone)learn(lid,phone);
        else{if(misses.size>=LID_CACHE)misses.delete(misses.keys().next().value);misses.set(lid,now());}
      });
    }finally{for(const lid of rest)asking.delete(lid);resolving--;}
  }
  async function build(account){
    const started=gen;
    const rows=await read('/labels');
    if(!Array.isArray(rows))throw Error('Invalid label list');
    const labels=rows.filter(row=>isBusinessLabel(row) && row.name).slice(0,maxLabels).map(row=>({
      id:String(row.id),name:String(row.name).slice(0,120),color:Number.isInteger(Number(row.color))?Number(row.color):0,
      colorHex:/^#[0-9a-f]{6}$/i.test(row.colorHex)?row.colorHex:null,ids:[],failed:false}));
    await each(labels,async label=>{
      try{
        const chats=await read('/labels/'+encodeURIComponent(label.id)+'/chats');
        if(!Array.isArray(chats))throw Error('Invalid label chats');
        label.ids=chats.map(jidOf).filter(id=>typeof id==='string' && DIRECT.test(id));
      }catch{label.failed=true;}   // this column says so; the others still show
    });
    if(started!==gen)throw Error('The WhatsApp number changed while its labels were read');
    const unknown=new Set();
    for(const label of labels)for(const id of label.ids){
      const [,digits,server]=DIRECT.exec(id);
      if(server!=='lid' || phoneOf(digits) || asking.has(digits))continue;
      const missed=misses.get(digits);
      if(missed===undefined || now()-missed>=LID_MISS_MS)unknown.add(digits);
    }
    // Linked IDs still unresolved after the budget show as such for now; the
    // answers after it carry their phones (`settling` meanwhile).
    if(unknown.size)await Promise.race([resolve(started,unknown),new Promise(done=>setTimeout(done,lookupBudgetMs).unref?.())]);
    if(started!==gen)throw Error('The WhatsApp number changed while its labels were read');
    return {account,at:now(),labels};
  }
  // The members of each label as phones (or linked IDs), worked out again only when
  // a new read came or a linked ID was resolved since.
  function shape(raw){
    if(shaped && shaped.raw===raw && shaped.learned===learned)return shaped.value;
    const value={account:raw.account,at:raw.at,labels:raw.labels.map(({ids,...label})=>{
      const phones=new Set(),linked=new Set();
      for(const id of ids){
        const [,digits,server]=DIRECT.exec(id);
        const phone=server==='lid'?phoneOf(digits):digits;
        if(phone)phones.add(String(phone));else linked.add(digits);
      }
      const members=[...[...phones].sort().map(phone=>({phone})),...[...linked].sort().map(lid=>({lid}))];
      return {...label,total:members.length,members:members.slice(0,maxMembers)};
    })};
    shaped={raw,learned,value};
    return value;
  }
  // settling: a newer read or linked-ID lookups are under way, so the browser asks again soon.
  const answer=raw=>({...overlay(shape(raw)),rev:learned+'.'+changes,settling:!!building || resolving>0});
  function refresh(account){
    dirty=false;
    const mine={account};
    mine.promise=build(account).then(built=>{
      // Not kept when the number was reset or re-paired while it was read.
      if(building===mine){building=null;copy=built;failedAt=-Infinity;settle(shape(built));}
      return built;
    },error=>{if(building===mine){building=null;failedAt=now();}throw error;});
    mine.promise.catch(()=>{});   // a background read that fails leaves the last copy shown
    building=mine;
    return mine;
  }
  const forget=()=>{gen++;copy=null;building=null;shaped=null;dirty=false;failedAt=-Infinity;lids.clear();misses.clear();recent.clear();listed=-Infinity;};
  // Answered at once from the last copy of this phone whenever there is one: an old
  // or stale() copy is read again in the background (stale-while-revalidate), so
  // nobody waits for WhatsApp after the first read. Only the very first read waits.
  function get(account){
    // Paired to another phone since the last read: nothing learnt for the old one is kept.
    if(last!==null && last!==account)forget();
    last=account;
    if(copy && copy.account===account){
      if(!building && (dirty || now()-copy.at>=ttlMs) && now()-failedAt>=retryMs)refresh(account);
      return Promise.resolve(answer(copy));
    }
    const mine=building && building.account===account?building:refresh(account);
    return mine.promise.then(answer);
  }
  return {get,
    // The linked-ID chats this board resolved to that phone: a label can sit on one
    // of them, so taking a label off a customer must look there too (business-labels.js).
    // The phone this board resolved a linked ID to, or null (memory only).
    phoneOf(lid){return lids.get(String(lid)) || null;},
    idsOf(phone){const ids=[];for(const [lid,known] of lids)if(known===String(phone))ids.push(lid+'@lid');return ids.slice(0,3);},
    // Something changed on WhatsApp (a label written through Whatix, a status event):
    // the next request reads again, in the background.
    stale(){dirty=true;},
    // Resolves once no read and no linked-ID lookup is under way (tests, shutdown).
    async idle(){while(building || resolving)await new Promise(done=>setTimeout(done,5));},
    applied(contact,add,remove){
      const [,digits,server]=DIRECT.exec(typeof contact==='string'?contact:'')??[];
      if(!digits)return;
      const phone=server==='lid'?phoneOf(digits):digits;
      const member=phone?{phone:String(phone)}:{lid:digits};
      const key=phone?'p:'+phone:'l:'+digits;
      const change=recent.get(key)??{member,labels:new Map()};
      for(const id of add)change.labels.set(String(id),true);
      for(const id of remove)change.labels.set(String(id),false);
      change.until=now()+RECENT_MS;
      recent.delete(key);recent.set(key,change);
      while(recent.size>RECENT_MAX)recent.delete(recent.keys().next().value);
      changes++;
    },
    reset(){forget();last=null;}};
}

// What one person may see of the copy. `access` is a regular user's campaign
// access ({labels: null | [ids], numbers: Set of phone digits}); admins pass none
// and see everything. A regular user gets only the labels given to them and, in
// each, only their own customers; `total` stays the label's whole size (a count,
// never who), so an empty column can be explained.
// seen: {phone(phone), chat(chatId)} -> when that customer's chat was last active
// (seconds, or null), read now from the chat list, so the board's 30 s copy never
// shows an old time. Each member gets it as `at`; `clients` (phones assigned on
// this number) get theirs in `clientActivity`, for clients that carry no label.
// stamp changes whenever the labels or the chat list did.
export function boardView(copy,access,{seen=null,clients=[],version=0}={}){
  const view=plainView(copy,access);
  if(!seen)return view;
  const at=member=>member.phone?seen.phone(member.phone):seen.chat(member.lid+'@lid');
  const clientActivity={};
  for(const phone of clients){const when=seen.phone(String(phone));if(when)clientActivity[phone]=when;}
  return {...view,stamp:copy.at+'|'+(copy.rev??'')+'|'+version,clientActivity,
    labels:view.labels.map(label=>({...label,members:label.members.map(member=>{const when=at(member);return when?{...member,at:when}:member;})}))};
}
function plainView(copy,access){
  const labels=access?copy.labels.filter(label=>access.labels===null || access.labels===undefined || access.labels.includes(label.id)):copy.labels;
  // account (admins only): the number's own phone, which a write about its customers must name (X-Campaign-Phone).
  return {at:copy.at,...(copy.settling?{settling:true}:{}),...(access?{}:{account:copy.account}),labels:labels.map(label=>access
    ?{...label,members:label.members.filter(member=>member.phone && access.numbers.has(member.phone))}
    :label)};
}
