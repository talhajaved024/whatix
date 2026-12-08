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
// - stale(): a label or its members were changed through Whatix; the next
//   request reads again.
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
  maxLabels=60,maxMembers=3000,maxLookups=300}){
  let copy=null,building=null,gen=0,listed=-Infinity,last=null;
  const lids=new Map(),misses=new Map();
  // customer key -> {member, labels: Map(label ID -> carries it), until}
  const recent=new Map();
  const sameMember=(a,b)=>a.phone?a.phone===b.phone:!b.phone && a.lid===b.lid;
  const order=(a,b)=>!a.phone===!b.phone?(a.phone||a.lid).localeCompare(b.phone||b.lid):a.phone?-1:1;
  // The answer with the recent changes laid over it (the copy itself is never changed).
  function overlay(built){
    if(!recent.size)return built;
    const t=now();
    for(const [key,change] of recent)if(change.until<=t)recent.delete(key);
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
      if(!change.labels.size)recent.delete(key);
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
    misses.delete(lid);lids.set(lid,String(phone));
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
    const unknown=new Set();
    for(const label of labels)for(const id of label.ids){
      const [,digits,server]=DIRECT.exec(id);
      if(server!=='lid' || phoneOf(digits))continue;
      const missed=misses.get(digits);
      if(missed===undefined || now()-missed>=LID_MISS_MS)unknown.add(digits);
    }
    if(unknown.size){
      await readKnown(started,unknown);
      for(const lid of [...unknown])if(lids.has(lid))unknown.delete(lid);
    }
    await each([...unknown].slice(0,maxLookups),async lid=>{
      let phone=null;
      try{phone=await lidPhone(lid);}catch{/* asked again on a later read */}
      if(started!==gen)return;
      if(phone)learn(lid,phone);
      else{if(misses.size>=LID_CACHE)misses.delete(misses.keys().next().value);misses.set(lid,now());}
    });
    if(started!==gen)throw Error('The WhatsApp number changed while its labels were read');
    return {account,at:now(),labels:labels.map(({ids,...label})=>{
      const phones=new Set(),linked=new Set();
      for(const id of ids){
        const [,digits,server]=DIRECT.exec(id);
        const phone=server==='lid'?phoneOf(digits):digits;
        if(phone)phones.add(String(phone));else linked.add(digits);
      }
      const members=[...[...phones].sort().map(phone=>({phone})),...[...linked].sort().map(lid=>({lid}))];
      return {...label,total:members.length,members:members.slice(0,maxMembers)};
    })};
  }
  const forget=()=>{gen++;copy=null;building=null;lids.clear();misses.clear();recent.clear();listed=-Infinity;};
  function get(account){
    // Paired to another phone since the last read: nothing learnt for the old one is kept.
    if(last!==null && last!==account)forget();
    last=account;
    if(copy && copy.account===account && now()-copy.at<ttlMs)return Promise.resolve(overlay(copy));
    if(building && building.account===account)return building.promise.then(overlay);
    const mine={account};
    mine.promise=build(account).then(built=>{
      // Not kept when it was asked to go stale, or reset, while it was read (nor trusted to settle changes).
      if(building===mine){copy=built;building=null;settle(built);}
      return built;
    },error=>{if(building===mine)building=null;throw error;});
    building=mine;
    return mine.promise.then(overlay);
  }
  return {get,
    // The linked-ID chats this board resolved to that phone: a label can sit on one
    // of them, so taking a label off a customer must look there too (business-labels.js).
    idsOf(phone){const ids=[];for(const [lid,known] of lids)if(known===String(phone))ids.push(lid+'@lid');return ids.slice(0,3);},
    stale(){copy=null;building=null;},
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
  return {...view,stamp:copy.at+'|'+version,clientActivity,
    labels:view.labels.map(label=>({...label,members:label.members.map(member=>{const when=at(member);return when?{...member,at:when}:member;})}))};
}
function plainView(copy,access){
  const labels=access?copy.labels.filter(label=>access.labels===null || access.labels===undefined || access.labels.includes(label.id)):copy.labels;
  // account (admins only): the number's own phone, which a write about its customers must name (X-Campaign-Phone).
  return {at:copy.at,...(access?{}:{account:copy.account}),labels:labels.map(label=>access
    ?{...label,members:label.members.filter(member=>member.phone && access.numbers.has(member.phone))}
    :label)};
}
