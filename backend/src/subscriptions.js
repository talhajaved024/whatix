import {Router} from 'express';

// Subscriptions: what the Super Admin sells to an Outsider (realms.js).
// - Registering an Outsider starts a demo of DEMO_DAYS days for their realm.
// - After that the realm runs on a monthly subscription. Payment is taken outside
//   Whatix; the Super Admin records it here by renewing for a number of months.
// - When the demo or the paid period is over, nobody of that realm (the Outsider,
//   their Sub-Admins and users) can sign in, and whoever is signed in is signed
//   out (server.js). Nothing is erased: access returns with the next renewal.
// - A realm can be tagged as our own (own): one the provider runs for themselves
//   under an Outsider account. It is outside the subscription: it never ends, and
//   it cannot be renewed, extended or ended while it carries the tag.
// - Only the Super Admin sees or changes any of this. The home realm has no
//   subscription.
// - People: a realm may have DEFAULT_USERS people, the Outsider included, unless the
//   Super Admin set another limit for it (subscriptions.user_limit), usually after a
//   payment for extra users. Creating one more is refused inside the transaction that
//   would add them (usersCheckIn), so two at once never pass the limit. When the owner
//   is refused, their request reaches the Super Admin's bell (requestUsers) until the
//   limit is changed or the request is dismissed. A realm of our own has no limit.
// Tables (sqlite.js, versions 19, 20 and 22): subscriptions, one row per Outsider, and
// subscription_events, the history of every change. Both go with the Outsider.
// A realm without a row is not limited (none should exist: the row is saved in
// the same transaction as the Outsider).
export const DEMO_DAYS=15;
export const WARN_DAYS=5;
// From this many days before the end, the realm's own people get a notice at every
// sign-in (server.js subscriptionNotice) and the Super Admin's bell lists the realm.
export const NOTICE_DAYS=2;
// People per realm (owner included) unless the Super Admin set another limit.
// REALM_USER_LIMIT in the environment changes the default for every realm.
export const DEFAULT_USERS=(n=>Number.isInteger(n) && n>=1 && n<=10000?n:20)(Number(process.env.REALM_USER_LIMIT));
export const MAX_USERS=10000;
const DAY=86400000,MAX_MONTHS=24,MAX_DEMO_DAYS=90;
const fail=(status,message)=>Object.assign(Error(message),{status});
const rowId=value=>/^[1-9]\d{0,15}$/.test(String(value))?Number(value):null;
const iso=ms=>new Date(ms).toISOString();
// The same day of the month `months` later (the last day when that month is shorter).
export function addMonths(ms,months){
  const from=new Date(ms),to=new Date(ms);
  to.setUTCDate(1);
  to.setUTCMonth(from.getUTCMonth()+months);
  to.setUTCDate(Math.min(from.getUTCDate(),new Date(Date.UTC(to.getUTCFullYear(),to.getUTCMonth()+1,0)).getUTCDate()));
  return to.getTime();
}
export const expired=(endsAt,now=Date.now())=>typeof endsAt==='string' && Date.parse(endsAt)<=now;
// What the Super Admin is shown: demo or monthly, running or over, and the days left.
export function state(row,now=Date.now()){
  if(!row)return {plan:null,status:'none',own:false,startedAt:null,endsAt:null,daysLeft:null,endingSoon:false,due:false,userLimit:null,usersRequest:null};
  if(row.own)return {plan:row.plan,status:'own',own:true,startedAt:row.startedAt,endsAt:null,daysLeft:null,endingSoon:false,due:false,userLimit:null,usersRequest:null};
  const left=Date.parse(row.endsAt)-now,over=left<=0;
  const daysLeft=over?0:Math.ceil(left/DAY);
  return {plan:row.plan,status:over?'expired':row.plan==='demo'?'demo':'active',own:false,startedAt:row.startedAt,endsAt:row.endsAt,daysLeft,endingSoon:!over && daysLeft<=WARN_DAYS,
    // Ends within NOTICE_DAYS: the realm is told at sign-in and the Super Admin in the bell.
    due:!over && daysLeft<=NOTICE_DAYS,
    // How many people the realm may have (owner included), and the owner's open request for more.
    userLimit:row.userLimit??DEFAULT_USERS,usersRequest:row.usersRequestedAt?{at:row.usersRequestedAt,tries:row.usersRequestTries}:null};
}
const LIMIT_REACHED='user_limit';

const SELECT='SELECT realm,plan,started_at AS startedAt,ends_at AS endsAt,own,user_limit AS userLimit,users_requested_at AS usersRequestedAt,users_request_tries AS usersRequestTries FROM subscriptions';
// The realm's limit and how many people it has now (owner included), or null: no limit
// (the home realm, a realm of our own, a realm without a subscription row).
async function usage(s,realm){
  const row=await s.get('SELECT own,user_limit AS userLimit FROM subscriptions WHERE realm=?',[realm]);
  if(!row || row.own)return null;
  const {n}=await s.get('SELECT COUNT(*) AS n FROM users WHERE REALM=?',[realm]);
  return {limit:row.userLimit??DEFAULT_USERS,used:n};
}
const OURS='This realm is marked as your own, so it has no subscription. Remove the tag first.';
export function subscriptionStore(db,{clock=Date.now}={}){
  const event=(s,realm,kind,{months=null,days=null,amount=null,note=null,endsAt,actor=null,users=null})=>
    s.run('INSERT INTO subscription_events(realm,kind,months,days,amount,note,ends_at,actor,created_at,users) VALUES(?,?,?,?,?,?,?,?,?,?)',[realm,kind,months,days,amount,note,endsAt,actor,iso(clock()),users]);
  const one=(s,realm)=>s.get(SELECT+' WHERE realm=?',[realm]);
  // Every change reads the row and writes it in one transaction, so two changes never overwrite each other.
  const change=(realm,fn)=>db.transaction(async s=>{
    if(!await s.get('SELECT 1 FROM users WHERE ID=? AND REALM=ID AND REALM>0',[realm]))throw fail(404,'Outsider not found');
    const now=clock(),row=await one(s,realm);
    const next=await fn(s,row,now);
    await s.run(`INSERT INTO subscriptions(realm,plan,started_at,ends_at,updated_at,own) VALUES(?,?,?,?,?,?)
      ON CONFLICT(realm) DO UPDATE SET plan=excluded.plan,started_at=excluded.started_at,ends_at=excluded.ends_at,updated_at=excluded.updated_at,own=excluded.own`,
      [realm,next.plan,next.startedAt,next.endsAt,iso(now),+!!(next.own??row?.own)]);
    return one(s,realm);
  });
  return {
    all:()=>db.use(s=>s.all(SELECT)),
    get:realm=>db.use(s=>one(s,realm)),
    history:(realm,limit=100)=>db.use(s=>s.all(`SELECT ID AS id,kind,months,days,amount,note,ends_at AS endsAt,actor,created_at AS createdAt,users
      FROM subscription_events WHERE realm=? ORDER BY ID DESC LIMIT ?`,[realm,limit])),
    // The demo of a new Outsider, inside the transaction that creates the account.
    async startIn(s,realm,actor){
      const now=clock(),endsAt=iso(now+DEMO_DAYS*DAY);
      await s.run('INSERT INTO subscriptions(realm,plan,started_at,ends_at,updated_at) VALUES(?,?,?,?,?)',[realm,'demo',iso(now),endsAt,iso(now)]);
      await event(s,realm,'demo_started',{days:DEMO_DAYS,endsAt,actor});
    },
    // A paid period: `months` more from the end of what is running, or from now when it is over.
    renew:(realm,{months,amount,note},actor)=>change(realm,async(s,row,now)=>{
      if(row?.own)throw fail(409,OURS);
      const running=row && Date.parse(row.endsAt)>now;
      const endsAt=iso(addMonths(running?Date.parse(row.endsAt):now,months));
      await event(s,realm,'renewed',{months,amount,note,endsAt,actor});
      return {plan:'monthly',startedAt:running && row.plan==='monthly'?row.startedAt:iso(now),endsAt};
    }),
    // More demo days, while the realm has never been on a paid subscription.
    extendDemo:(realm,{days,note},actor)=>change(realm,async(s,row,now)=>{
      if(row?.own)throw fail(409,OURS);
      if(row?.plan==='monthly')throw fail(409,'This Outsider is on a monthly subscription. Renew it instead.');
      const endsAt=iso(Math.max(now,row?Date.parse(row.endsAt):now)+days*DAY);
      await event(s,realm,row?'demo_extended':'demo_started',{days,note,endsAt,actor});
      return {plan:'demo',startedAt:row?.startedAt??iso(now),endsAt};
    }),
    // Over as of now (a refund, a mistake, a customer who left).
    // Tag the realm as our own, or take the tag off. While tagged it is outside the
    // subscription. Taking the tag off puts it back on what it had; when that period
    // ran out meanwhile, a fresh demo starts so the realm is not cut off on the spot.
    setOwn:(realm,{own,note},actor)=>change(realm,async(s,row,now)=>{
      if(!!row?.own===own)throw fail(409,own?'This realm is already marked as your own.':'This realm is not marked as your own.');
      const lapsed=!row || Date.parse(row.endsAt)<=now;
      const endsAt=!own && lapsed?iso(now+DEMO_DAYS*DAY):row?.endsAt??iso(now);
      await event(s,realm,own?'own_set':'own_cleared',{days:!own && lapsed?DEMO_DAYS:null,note,endsAt,actor});
      return {plan:!own && lapsed?'demo':row?.plan??'demo',startedAt:!own && lapsed?iso(now):row?.startedAt??iso(now),endsAt,own};
    }),
    // {limit, used} of a realm, or null when it has no limit.
    usage:realm=>db.use(s=>usage(s,realm)),
    // Inside the transaction that just added someone to `realm`: refused (409, code
    // user_limit) when that took the realm past its limit, so the account is not kept.
    async usersCheckIn(s,realm){
      const now=await usage(s,realm);
      if(now && now.used>now.limit)throw Object.assign(fail(409,'This account has reached its limit of '+now.limit+' users.'),{code:LIMIT_REACHED,limit:now.limit,used:now.used-1});
    },
    // The owner reached the limit: their request for more users, for the Super Admin's bell.
    // Asked again: the same request, counted (it keeps the time it was first made).
    requestUsers:realm=>db.use(s=>s.run(`UPDATE subscriptions SET users_requested_at=COALESCE(users_requested_at,?),users_request_tries=users_request_tries+1
      WHERE realm=? AND own=0`,[iso(clock()),realm])),
    // The Super Admin answered without changing the limit.
    dismissUsersRequest:realm=>change(realm,async(s,row)=>{
      if(!row?.usersRequestedAt)throw fail(409,'There is no open request for more users.');
      await s.run('UPDATE subscriptions SET users_requested_at=NULL,users_request_tries=0 WHERE realm=?',[realm]);
      return {plan:row.plan,startedAt:row.startedAt,endsAt:row.endsAt};
    }),
    // A new limit (usually after a payment for extra users). Answers the open request.
    setUserLimit:(realm,{limit,amount,note},actor)=>change(realm,async(s,row)=>{
      if(row?.own)throw fail(409,OURS);
      if(!row)throw fail(409,'This Outsider has no subscription yet.');
      await s.run('UPDATE subscriptions SET user_limit=?,users_requested_at=NULL,users_request_tries=0 WHERE realm=?',[limit===DEFAULT_USERS?null:limit,realm]);
      await event(s,realm,'users_limit',{amount,note,endsAt:row.endsAt,actor,users:limit});
      return {plan:row.plan,startedAt:row.startedAt,endsAt:row.endsAt};
    }),
    end:(realm,{note},actor)=>change(realm,async(s,row,now)=>{
      if(row?.own)throw fail(409,OURS);
      if(!row || Date.parse(row.endsAt)<=now)throw fail(409,'This subscription is already over.');
      await event(s,realm,'ended',{note,endsAt:iso(now),actor});
      return {plan:row.plan,startedAt:row.startedAt,endsAt:iso(now)};
    })
  };
}

// outsiders(): [{id, username, name, banLogin, dateCreated, users}] (the Outsiders, each with the
// number of people they created). actor(req): the Super Admin's username, for the history.
// changed(realm, row): the subscription was written (server.js signs the realm out when it is over).
export function subscriptionRoutes({store,outsiders,actor,changed,clock=Date.now}){
  const router=Router();
  const run=fn=>async(req,res)=>{
    try{await fn(req,res);}
    catch(err){res.status(err.status||503).json({error:err.status?err.message:'Could not reach the subscriptions.'});}
  };
  const text=(value,max,label)=>{
    if(value===undefined || value===null || value==='')return null;
    if(typeof value!=='string' || value.trim().length>max)throw fail(400,label+' can be up to '+max+' characters.');
    return value.trim() || null;
  };
  const whole=(value,max,message)=>{
    if(!Number.isInteger(value) || value<1 || value>max)throw fail(400,message);
    return value;
  };
  // users: the people the Outsider created; usedUsers: the realm's count against its limit (owner included).
  const shown=(outsider,row,now)=>({id:outsider.id,username:outsider.username,name:outsider.name,banned:!!outsider.banLogin,registeredAt:outsider.dateCreated,users:outsider.users,usedUsers:outsider.users+1,...state(row,now)});
  async function target(req){
    const id=rowId(req.params.id),outsider=id && (await outsiders()).find(item=>item.id===id);
    if(!outsider)throw fail(404,'Outsider not found');
    return outsider;
  }
  const answer=async(req,res,outsider,row)=>{
    await changed?.(outsider.id,row);
    res.json({...shown(outsider,row,clock()),history:await store.history(outsider.id)});
  };
  router.get('/',run(async(_req,res)=>{
    const now=clock(),rows=new Map((await store.all()).map(row=>[row.realm,row]));
    const list=(await outsiders()).map(outsider=>shown(outsider,rows.get(outsider.id),now));
    // The ones that need attention first: over, then the soonest to end.
    // Our own realms last: they need nothing.
    list.sort((a,b)=>a.own-b.own || String(a.endsAt??'').localeCompare(String(b.endsAt??'')) || a.id-b.id);
    const count=status=>list.filter(item=>item.status===status).length;
    res.set('Cache-Control','no-store').json({subscriptions:list,demoDays:DEMO_DAYS,warnDays:WARN_DAYS,noticeDays:NOTICE_DAYS,defaultUsers:DEFAULT_USERS,
      summary:{total:list.length,own:count('own'),demo:count('demo'),active:count('active'),expired:count('expired'),endingSoon:list.filter(item=>item.endingSoon).length,due:list.filter(item=>item.due).length,
        usersRequests:list.filter(item=>item.usersRequest).length}});
  }));
  router.get('/:id',run(async(req,res)=>{
    const outsider=await target(req);
    res.set('Cache-Control','no-store').json({...shown(outsider,await store.get(outsider.id),clock()),history:await store.history(outsider.id)});
  }));
  // Body {months, amount?, note?}: a payment was received for that many months.
  router.post('/:id/renew',run(async(req,res)=>{
    const outsider=await target(req),body=req.body??{};
    const months=whole(body.months,MAX_MONTHS,'Choose 1 to '+MAX_MONTHS+' months.');
    await answer(req,res,outsider,await store.renew(outsider.id,{months,amount:text(body.amount,40,'The amount'),note:text(body.note,300,'The note')},actor(req)));
  }));
  // Body {days, note?}: the demo runs that many days longer.
  router.post('/:id/demo',run(async(req,res)=>{
    const outsider=await target(req),body=req.body??{};
    const days=whole(body.days,MAX_DEMO_DAYS,'Choose 1 to '+MAX_DEMO_DAYS+' days.');
    await answer(req,res,outsider,await store.extendDemo(outsider.id,{days,note:text(body.note,300,'The note')},actor(req)));
  }));
  // Body {own:boolean, note?}: this realm is our own (outside the subscription), or no longer.
  router.post('/:id/own',run(async(req,res)=>{
    const outsider=await target(req),body=req.body??{};
    if(typeof body.own!=='boolean')throw fail(400,'Say whether this realm is your own.');
    await answer(req,res,outsider,await store.setOwn(outsider.id,{own:body.own,note:text(body.note,300,'The note')},actor(req)));
  }));
  // Body {limit, amount?, note?}: how many people the realm may have from now on, owner included.
  router.post('/:id/users',run(async(req,res)=>{
    const outsider=await target(req),body=req.body??{};
    const limit=whole(body.limit,MAX_USERS,'Choose a limit of 1 to '+MAX_USERS+' users.');
    await answer(req,res,outsider,await store.setUserLimit(outsider.id,{limit,amount:text(body.amount,40,'The amount'),note:text(body.note,300,'The note')},actor(req)));
  }));
  // The owner's request for more users, answered without a change.
  router.delete('/:id/users-request',run(async(req,res)=>{
    const outsider=await target(req);
    await answer(req,res,outsider,await store.dismissUsersRequest(outsider.id));
  }));
  // Body {note?}: access stops now.
  router.post('/:id/end',run(async(req,res)=>{
    const outsider=await target(req);
    await answer(req,res,outsider,await store.end(outsider.id,{note:text(req.body?.note,300,'The note')},actor(req)));
  }));
  return router;
}
