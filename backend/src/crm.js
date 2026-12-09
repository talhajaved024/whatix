import {Router} from 'express';

// Client progress and reminders: the Dashboard, Kanban and Calendar tabs.
// - A client is an assigned customer (a campaign_contacts row). Its stage is
//   where the user has got with it: new, interested, closed or waste.
// - A reminder is a user's own sticky note for a date (call or message a
//   client). On that date it shows in the user's notification bell. It can be
//   tagged with a project and a campaign.
// Regular users work with their own clients and reminders. Admins see those of
// the people in their realm (viewer.people), on the numbers they may open.
// - Campaign codes and projects are lists admins keep for their realm (the Add
//   Campaign and Add Project tabs). A client can be filed under one of each, and
//   the dashboard, board and calendar filtered by them. An admin assigns each
//   to one or more regular users: those users see only theirs (filters) and may
//   file their own clients under them, or under none (crm_*_users, version 17).
// - Progress outlives the assignment: when a client is unassigned or the user
//   loses the number, its stage, campaign and project are kept (crm_progress)
//   and return when that client is assigned on that number again. Reminders stay too.
//   Everything goes only when the number itself leaves Whatix.
// - A reminder an admin writes about a client is shared with the regular users
//   that client is assigned to: they see it on their calendar (read-only), get
//   it in their bell when it comes due (each marks it seen for themselves,
//   reminder_seen), and are told at once when the admin adds, changes, completes
//   or deletes it (onReminder, the "assigned to you" notices). A regular user's
//   own reminders stay private.
// - A follow-up is one contact made with a client (a call, a message, a
//   meeting), logged with a note saying what happened (required). They are counted per client: per customer on
//   one of our WhatsApp numbers, whoever holds it.
// - Everything can be narrowed to one of our WhatsApp numbers (?session=, the
//   number lookup), only among the numbers the person may open (number, onNumber).
// Tables: campaign_contacts.stage/stage_at/crm_campaign_id/crm_project_id,
// reminders, crm_campaigns, crm_projects, crm_progress, crm_followups
// (sqlite.js, versions 10 to 12 and 15).
export const STAGES=['new','interested','closed','waste'];
const ACTIONS=['call','message','other'];
export const FOLLOW_UPS=['call','message','meeting','other'];
const fail=(status,message)=>Object.assign(Error(message),{status});
const validPhone=value=>Number.isSafeInteger(value) && value>0 && value<=999999999999999;
const validDate=value=>typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value+'T00:00:00Z')) &&
  new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
const validTime=value=>typeof value==='string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
const text=(value,max)=>typeof value==='string' && value.length<=max;
const rowId=value=>/^[1-9]\d{0,15}$/.test(String(value))?Number(value):null;
const cleanText=value=>typeof value==='string'?value.replace(/\s+/g,' ').trim():null;

// The two lists admins keep for their realm. `column` is the item's own name
// ("code" for a campaign, "name" for a project); `contact` and `reminder` are the
// columns that file a client or a reminder under it.
export const LISTS={
  campaigns:{table:'crm_campaigns',column:'code',contact:'crm_campaign_id',reminder:'campaign_id',members:'crm_campaign_users',noun:'campaign',
    max:40,pattern:/^[\p{L}\p{N}][\p{L}\p{N} ._\/#-]*$/u,rule:'a campaign code of up to 40 letters, digits, spaces or . _ - / #',
    taken:'That campaign code already exists.'},
  projects:{table:'crm_projects',column:'name',contact:'crm_project_id',reminder:'project_id',members:'crm_project_users',noun:'project',
    max:60,pattern:/^[\p{L}\p{N}][\p{L}\p{N} ._\/#&()+,'-]*$/u,rule:'a project name of up to 60 letters, digits, spaces or . _ - / # & ( ) + , \'',
    taken:'A project with that name already exists.'}
};

const clientSelect=`SELECT c.ID AS id,c.phone_number AS phoneNumber,c.stage,c.stage_at AS stageAt,c.assigned_at AS assignedAt,
 g.session,g.campaign_phone AS campaignPhone,u.ID AS userId,u.USER_NAME AS username,u.NAME AS name,u.REALM AS realm,
 k.ID AS campaignId,k.code AS campaignCode,q.ID AS projectId,q.name AS projectName,
 (SELECT COUNT(*) FROM crm_followups f WHERE f.session=g.session AND f.campaign_phone=g.campaign_phone
   AND f.phone_number=c.phone_number AND f.realm=u.REALM) AS followUps
 FROM campaign_contacts c JOIN campaign_grants g ON g.ID=c.grant_id JOIN users u ON u.ID=g.user_id
 LEFT JOIN crm_campaigns k ON k.ID=c.crm_campaign_id AND k.realm=u.REALM
 LEFT JOIN crm_projects q ON q.ID=c.crm_project_id AND q.realm=u.REALM`;
// A reminder's project and campaign. An admin chooses them (reminders.project_id
// and campaign_id). A regular user's reminder has its client's, worked out on
// every read, so it always shows what the client is filed under now, and
// follows when an admin changes that; with no client of theirs, it has none.
// (r: the reminder, u: its writer.) Used by the lists of items too.
const clientTag=column=>`(SELECT c.${column} FROM campaign_contacts c JOIN campaign_grants g ON g.ID=c.grant_id
  WHERE g.session=r.session AND g.user_id=r.user_id AND c.phone_number=r.phone_number ORDER BY c.ID LIMIT 1)`;
const reminderTag=kind=>`(CASE WHEN u.IS_ADMIN=1 THEN r.${LISTS[kind].reminder} ELSE ${clientTag(LISTS[kind].contact)} END)`;
const reminderSelect=`SELECT r.ID AS id,r.user_id AS userId,u.USER_NAME AS username,u.NAME AS name,r.session,r.phone_number AS phoneNumber,
 r.client_details AS clientDetails,r.action,r.note,r.due_date AS dueDate,r.due_time AS dueTime,r.done,r.seen,r.created_at AS createdAt,
 (SELECT q.ID FROM crm_projects q WHERE q.ID=${reminderTag('projects')} AND q.realm=u.REALM) AS projectId,
 (SELECT q.name FROM crm_projects q WHERE q.ID=${reminderTag('projects')} AND q.realm=u.REALM) AS projectName,
 (SELECT k.ID FROM crm_campaigns k WHERE k.ID=${reminderTag('campaigns')} AND k.realm=u.REALM) AS campaignId,
 (SELECT k.code FROM crm_campaigns k WHERE k.ID=${reminderTag('campaigns')} AND k.realm=u.REALM) AS campaignCode
 FROM reminders r JOIN users u ON u.ID=r.user_id`;
const reminder=row=>row && {...row,done:!!row.done,seen:!!row.seen};
// The same rows seen by a user they are shared with: `seen` is that user's own.
// Shared: written by an admin of the user's realm (not the user) about one of the user's clients.
const sharedSelect=reminderSelect.replace('r.done,r.seen,','r.done,(v.user_id IS NOT NULL) AS seen,')
  +' LEFT JOIN reminder_seen v ON v.reminder_id=r.ID AND v.user_id=?';
const sharedWhere=phones=>' WHERE u.IS_ADMIN=1 AND u.REALM=? AND r.user_id<>? AND r.phone_number IN ('+phones.map(()=>'?').join(',')+')';
const dueWhere=` AND r.done=0 AND (r.due_date<? OR (r.due_date=? AND (r.due_time IS NULL OR r.due_time<=?)))`;
const followUpSelect=`SELECT f.ID AS id,f.session,f.phone_number AS phoneNumber,f.action,f.note,f.created_at AS at,
 f.user_id AS userId,u.USER_NAME AS username,u.NAME AS name FROM crm_followups f LEFT JOIN users u ON u.ID=f.user_id`;

// assignmentVersion(): changes whenever customers are assigned or accounts change
// (server.js passes the campaign and account stores' versions); without it the
// assignment lookups below are not cached.
export function crmStore(db,{assignmentVersion=null,now=()=>Date.now()}={}){
  const marks=ids=>ids.map(()=>'?').join(',');
  const list=kind=>LISTS[kind];
  // One person's assigned customers (number, line and phone only), kept until an
  // assignment changes, and at most a minute. Reminders, the bell and follow-ups
  // ask for them on every request; with a thousand people online that was most
  // of the database's work (load test, load/run.mjs). Read-only for callers.
  const assignedCache=new Map(),ASSIGNED_MS=60000;
  async function assignments(realm,userId){
    const key=realm+'|'+userId,stamp=assignmentVersion?.(),hit=assignedCache.get(key);
    if(stamp!==undefined && hit && hit.stamp===stamp && now()-hit.at<ASSIGNED_MS)return hit.rows;
    const rows=await db.use(s=>s.all(`SELECT c.phone_number AS phoneNumber,g.session,g.campaign_phone AS campaignPhone,u.ID AS userId,u.REALM AS realm
      FROM campaign_contacts c JOIN campaign_grants g ON g.ID=c.grant_id JOIN users u ON u.ID=g.user_id
      WHERE u.REALM=? AND u.ID=? ORDER BY c.ID DESC`,[realm,userId]));
    if(stamp!==undefined && stamp===assignmentVersion()){
      assignedCache.delete(key);assignedCache.set(key,{stamp,rows,at:now()});
      while(assignedCache.size>20000)assignedCache.delete(assignedCache.keys().next().value);
    }
    return rows;
  }
  return {
    assignments,
    // Which WhatsApp number each client of these users is on (number and phone
    // only): what the number lookup files reminders under. A light query.
    clientNumbers:(realm,userIds)=>db.use(s=>!userIds.length?[]:s.all(`SELECT c.phone_number AS phoneNumber,g.session
      FROM campaign_contacts c JOIN campaign_grants g ON g.ID=c.grant_id JOIN users u ON u.ID=g.user_id
      WHERE u.REALM=? AND u.ID IN (${marks(userIds)})`,[realm,...userIds])),
    // The clients of the given users (every one of a realm when userIds is null).
    clients:(realm,userIds=null)=>db.use(s=>userIds && !userIds.length?[]:s.all(clientSelect+' WHERE u.REALM=?'+
      (userIds?' AND u.ID IN ('+marks(userIds)+')':'')+' ORDER BY COALESCE(c.stage_at,c.assigned_at) DESC,c.ID DESC',[realm,...(userIds??[])])),
    client:id=>db.use(s=>s.get(clientSelect+' WHERE c.ID=?',[id])),
    setStage:(id,stage)=>db.use(async s=>{
      const at=new Date().toISOString();
      await s.run('UPDATE campaign_contacts SET stage=?,stage_at=? WHERE ID=?',[stage,at,id]);
      return at;
    }),
    // A realm's campaign codes or projects, each with how many clients and reminders are filed under it.
    // userId: only those assigned to that regular user.
    items:(kind,realm,userId=null)=>{
      const {table,column,contact,members}=list(kind);
      const mine=userId===null?'':` AND k.ID IN (SELECT item_id FROM ${members} WHERE user_id=?)`;
      return db.use(s=>s.all(`SELECT k.ID AS id,k.${column} AS ${column},k.description,k.created_at AS createdAt,a.USER_NAME AS createdBy,
        (SELECT COUNT(*) FROM campaign_contacts c WHERE c.${contact}=k.ID) AS clients,
        (SELECT COUNT(*) FROM reminders r JOIN users u ON u.ID=r.user_id WHERE u.REALM=k.realm AND ${reminderTag(kind)}=k.ID) AS reminders
        FROM ${table} k LEFT JOIN users a ON a.ID=k.created_by WHERE k.realm=?${mine} ORDER BY k.${column}`,userId===null?[realm]:[realm,userId]));
    },
    // The regular users each item of a realm is assigned to: {itemId: [{id,username,name}]}.
    members:(kind,realm)=>{
      const {table,members}=list(kind);
      return db.use(async s=>{
        const byItem={};
        for(const row of await s.all(`SELECT m.item_id AS itemId,u.ID AS id,u.USER_NAME AS username,u.NAME AS name FROM ${members} m
          JOIN ${table} k ON k.ID=m.item_id JOIN users u ON u.ID=m.user_id WHERE k.realm=? ORDER BY u.NAME,u.USER_NAME`,[realm]))
          (byItem[row.itemId]??=[]).push({id:row.id,username:row.username,name:row.name||row.username});
        return byItem;
      });
    },
    // The item IDs assigned to one user.
    assignedTo:(kind,userId)=>db.use(async s=>new Set((await s.all(`SELECT item_id FROM ${list(kind).members} WHERE user_id=?`,[userId])).map(r=>r.item_id))),
    // Replace who an item is assigned to.
    setMembers:(kind,itemId,userIds,actor)=>db.transaction(async s=>{
      const {members}=list(kind),at=new Date().toISOString();
      await s.run(`DELETE FROM ${members} WHERE item_id=?${userIds.length?' AND user_id NOT IN ('+marks(userIds)+')':''}`,[itemId,...userIds]);
      for(const userId of userIds)
        await s.run(`INSERT OR IGNORE INTO ${members}(item_id,user_id,assigned_by,assigned_at) VALUES(?,?,?,?)`,[itemId,userId,actor,at]);
    }),
    item:(kind,realm,id)=>{
      const {table,column}=list(kind);
      return db.use(s=>s.get(`SELECT ID AS id,${column} AS label FROM ${table} WHERE realm=? AND ID=?`,[realm,id]));
    },
    addItem:(kind,realm,name,description,actor)=>{
      const {table,column,taken}=list(kind);
      return db.use(async s=>{
        try{return (await s.run(`INSERT INTO ${table}(realm,${column},description,created_by,created_at) VALUES(?,?,?,?,?)`,[realm,name,description,actor,new Date().toISOString()])).id;}
        catch(error){if(/UNIQUE constraint failed/.test(error?.message))throw fail(409,taken);throw error;}
      });
    },
    // Rename an item, or change its description (undefined: unchanged). Resolves to
    // the number of rows changed: 0 when it is not this realm's.
    renameItem:(kind,realm,id,name,description)=>{
      const {table,column,taken}=list(kind);
      const sets=[...(name!==undefined?[column+'=?']:[]),...(description!==undefined?['description=?']:[])];
      const values=[...(name!==undefined?[name]:[]),...(description!==undefined?[description]:[])];
      return db.use(async s=>{
        try{return (await s.run(`UPDATE ${table} SET ${sets.join(',')} WHERE realm=? AND ID=?`,[...values,realm,id])).changes;}
        catch(error){if(/UNIQUE constraint failed/.test(error?.message))throw fail(409,taken);throw error;}
      });
    },
    removeItem:(kind,realm,id)=>db.use(async s=>(await s.run(`DELETE FROM ${list(kind).table} WHERE realm=? AND ID=?`,[realm,id])).changes),
    // File a client under a campaign code or project (null for none).
    fileClient:(kind,id,itemId)=>db.use(s=>s.run(`UPDATE campaign_contacts SET ${list(kind).contact}=? WHERE ID=?`,[itemId,id])),
    // An Outsider was deleted: their realm's campaign codes, projects and follow-ups go with them.
    removeRealm:realm=>db.use(async s=>{
      await s.run('DELETE FROM crm_campaigns WHERE realm=?',[realm]);
      await s.run('DELETE FROM crm_projects WHERE realm=?',[realm]);
      await s.run('DELETE FROM crm_followups WHERE realm=?',[realm]);
    }),
    reminders:(userIds,from,to)=>db.use(async s=>!userIds.length?[]:(await s.all(reminderSelect+' WHERE r.user_id IN ('+marks(userIds)+
      ') AND r.due_date BETWEEN ? AND ? ORDER BY r.due_date,COALESCE(r.due_time,\'99:99\'),r.ID',[...userIds,from,to])).map(reminder)),
    reminder:id=>db.use(async s=>reminder(await s.get(reminderSelect+' WHERE r.ID=?',[id]))),
    // One user's reminders about one client: open ones first, soonest first.
    clientReminders:(userId,phone)=>db.use(async s=>(await s.all(reminderSelect+` WHERE r.user_id=? AND r.phone_number=?
      ORDER BY r.done,r.due_date,COALESCE(r.due_time,'99:99'),r.ID LIMIT 20`,[userId,phone])).map(reminder)),
    // Due and not yet looked at: what the bell shows. date/time: the user's own clock.
    due:(userId,date,time)=>db.use(async s=>(await s.all(reminderSelect+` WHERE r.user_id=? AND r.done=0 AND r.seen=0
      AND (r.due_date<? OR (r.due_date=? AND (r.due_time IS NULL OR r.due_time<=?))) ORDER BY r.due_date DESC,r.due_time DESC,r.ID DESC LIMIT 50`,
      [userId,date,date,time])).map(reminder)),
    addReminder:(userId,r)=>db.use(async s=>(await s.run(`INSERT INTO reminders(user_id,session,phone_number,client_details,action,note,due_date,due_time,project_id,campaign_id,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`,[userId,r.session,r.phoneNumber,r.clientDetails,r.action,r.note,r.dueDate,r.dueTime,r.projectId,r.campaignId,new Date().toISOString()])).id),
    updateReminder:(id,r)=>db.use(s=>s.run(`UPDATE reminders SET session=?,phone_number=?,client_details=?,action=?,note=?,due_date=?,due_time=?,
      project_id=?,campaign_id=?,done=?,seen=? WHERE ID=?`,
      [r.session,r.phoneNumber,r.clientDetails,r.action,r.note,r.dueDate,r.dueTime,r.projectId,r.campaignId,+r.done,+r.seen,id])),
    removeReminder:id=>db.use(s=>s.run('DELETE FROM reminders WHERE ID=?',[id])),
    // Reminders shared with a user (see the top of this file). phones: the user's clients' numbers.
    sharedReminders:(realm,userId,phones,from,to)=>db.use(async s=>!phones.length?[]:(await s.all(sharedSelect+sharedWhere(phones)+
      ' AND r.due_date BETWEEN ? AND ?',[userId,realm,userId,...phones,from,to])).map(reminder)),
    sharedReminder:(realm,userId,phones,id)=>db.use(async s=>!phones.length?null:reminder(await s.get(sharedSelect+sharedWhere(phones)+' AND r.ID=?',
      [userId,realm,userId,...phones,id]))),
    sharedDue:(realm,userId,phones,date,time)=>db.use(async s=>!phones.length?[]:(await s.all(sharedSelect+sharedWhere(phones)+dueWhere+
      ' AND v.user_id IS NULL ORDER BY r.due_date DESC,r.due_time DESC,r.ID DESC LIMIT 50',[userId,realm,userId,...phones,date,date,time])).map(reminder)),
    markSeenBy:(id,userId)=>db.use(s=>s.run('INSERT OR IGNORE INTO reminder_seen(reminder_id,user_id) VALUES(?,?)',[id,userId])),
    // Moved or reopened: everyone it is shared with is told again when it comes due.
    forgetSeen:id=>db.use(s=>s.run('DELETE FROM reminder_seen WHERE reminder_id=?',[id])),
    // Follow-ups with one client (a customer on one of our numbers), newest first.
    followUps:(realm,session,campaignPhone,phone)=>db.use(s=>s.all(followUpSelect+
      ' WHERE f.realm=? AND f.session=? AND f.campaign_phone=? AND f.phone_number=? ORDER BY f.created_at DESC,f.ID DESC LIMIT 200',
      [realm,session,campaignPhone,phone])),
    followUpCount:(realm,session,campaignPhone,phone)=>db.use(async s=>(await s.get(
      'SELECT COUNT(*) AS n FROM crm_followups WHERE realm=? AND session=? AND campaign_phone=? AND phone_number=?',[realm,session,campaignPhone,phone])).n),
    followUp:id=>db.use(s=>s.get(followUpSelect.replace('f.created_at AS at','f.created_at AS at,f.realm,f.campaign_phone AS campaignPhone')+' WHERE f.ID=?',[id])),
    addFollowUp:(f)=>db.use(async s=>(await s.run(`INSERT INTO crm_followups(realm,session,campaign_phone,phone_number,user_id,action,note,created_at)
      VALUES(?,?,?,?,?,?,?,?)`,[f.realm,f.session,f.campaignPhone,f.phoneNumber,f.userId,f.action,f.note,new Date().toISOString()])).id),
    removeFollowUp:id=>db.use(s=>s.run('DELETE FROM crm_followups WHERE ID=?',[id])),
    // A WhatsApp number left Whatix: the reminders written about its clients go with it,
    // and so do the progress and follow-ups kept for it.
    forgetNumber:session=>db.use(async s=>{
      await s.run('DELETE FROM reminders WHERE session=?',[session]);
      await s.run('DELETE FROM crm_progress WHERE session=?',[session]);
      await s.run('DELETE FROM crm_followups WHERE session=?',[session]);
    })
  };
}

// viewer(req) -> {id, admin, realm, people:[{id,name,username,isAdmin}], opens(session)}
// people: for an admin, the accounts whose data they may see (themselves included).
// onReminder({req, change, reminder, users}): an admin added, updated, completed,
// reopened or removed a reminder about a client; users ([{userId, username,
// session, campaignPhone}]) are the regular users that client is assigned to.
// change: 'added' | 'updated' | 'done' | 'reopened' | 'removed'.
export function crmRoutes({store,viewer,onReminder}){
  const router=Router();
  const run=fn=>async(req,res)=>{
    try{await fn(req,res,await viewer(req));}
    catch(err){res.status(err.status||503).json({error:err.status?err.message:'Could not reach the client records.'});}
  };
  // ?user=ID narrows an admin's view to one person; everyone else always sees their own.
  function chosen(req,me,pool){
    if(!me.admin)return [me.id];
    if(req.query.user===undefined || req.query.user==='')return pool.map(person=>person.id);
    const id=rowId(req.query.user);
    if(!id || !pool.some(person=>person.id===id))throw fail(400,'Choose a user from the list.');
    return [id];
  }
  // ?campaign= and ?project=: an item's ID keeps the rows filed under it, `none`
  // those under none. Used for clients and reminders alike.
  function tagged(rows,query){
    for(const [param,key,noun] of [['campaign','campaignId','campaign'],['project','projectId','project']]){
      const value=query[param];
      if(value===undefined || value==='')continue;
      if(value!=='none' && !rowId(value))throw fail(400,'Choose a '+noun+' from the list.');
      rows=rows.filter(row=>value==='none'?row[key]===null:row[key]===Number(value));
    }
    return rows;
  }
  // ?session=NAME narrows to one of our WhatsApp numbers (the number lookup on the
  // Dashboard, Board and Calendar). It must be a number this person may open: one
  // of their own realm, so another realm's number is refused rather than shown
  // empty. Everything it narrows was already limited to what they may see.
  function number(req,me){
    const value=req.query.session;
    if(value===undefined || value==='')return null;
    if(typeof value!=='string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(value) || !me.opens(value))throw fail(400,'Choose a WhatsApp number from the list.');
    return value;
  }
  // The clients this person may see: their own, or for an admin the regular users' of their realm.
  async function visible(me,userIds){
    let rows=await store.clients(me.realm,userIds);
    if(me.admin)rows=rows.filter(row=>me.opens(row.session));
    return rows;
  }
  const staff=me=>me.people.filter(person=>!person.isAdmin);
  // ?phone=digits narrows to one customer (the chat's Campaign and Project pickers).
  // Like ?session=, it only narrows what this person could already see.
  function customer(req){
    const value=req.query.phone;
    if(value===undefined || value==='')return null;
    if(typeof value!=='string' || !/^[1-9]\d{6,14}$/.test(value))throw fail(400,'Invalid phone number.');
    return Number(value);
  }
  const clientsFor=async(req,me)=>{
    const session=number(req,me),phone=customer(req);
    // An admin's or manager's own clients (taken themselves) are among their realm's.
    const rows=tagged(await visible(me,chosen(req,me,me.people)),req.query);
    return rows.filter(row=>(!session || row.session===session) && (!phone || row.phoneNumber===phone));
  };
  // phone -> Set of the WhatsApp numbers it is a client on, among the clients this
  // person may see (an admin: their realm's on numbers they open; a user: their own).
  async function clientNumbers(me){
    const rows=me.admin?(await store.clientNumbers(me.realm,me.people.map(person=>person.id))).filter(row=>me.opens(row.session))
      :await store.assignments(me.realm,me.id);
    const map=new Map();
    for(const row of rows){if(!map.has(row.phoneNumber))map.set(row.phoneNumber,new Set());map.get(row.phoneNumber).add(row.session);}
    return map;
  }
  // A reminder belongs to a WhatsApp number when it is tied to it (a user's
  // reminder about their own client), or, when it is tied to none (an admin's,
  // or one shared with a user), when its client is on that number. A note about
  // no client, or about a phone that is nobody's client, belongs to no number
  // and shows under every one, so it never seems lost.
  async function onNumber(rows,me,session){
    if(!session)return rows;
    const links=await clientNumbers(me);
    return rows.filter(row=>row.session?row.session===session
      :!row.phoneNumber || !links.has(row.phoneNumber) || links.get(row.phoneNumber).has(session));
  }
  const publicClient=({realm,...row})=>row;
  // The user filter, in the order of the hierarchy: the admin themselves (clients they
  // took, campaigns.js selfAssign); for the head of a realm (the Super Admin at home, an
  // Outsider in theirs) the admins under them, who take clients the same way; then the
  // regular users. An admin who is not the head is not offered the other admins.
  const users=me=>me.admin?[...me.people.filter(person=>person.id===me.id),...(me.owner?me.people.filter(person=>person.isAdmin && person.id!==me.id):[]),...staff(me)]
    .map(({id,name,username,isAdmin})=>({id,name:(name||username)+(id===me.id?' (me)':''),username,...(isAdmin && id!==me.id?{isAdmin:true}:{})})):undefined;
  const mayChange=(row,me)=>row && (me.admin?row.realm===me.realm && me.opens(row.session) && me.people.some(person=>person.id===row.userId):row.userId===me.id);

  router.get('/clients',run(async(req,res,me)=>{
    res.json({clients:(await clientsFor(req,me)).map(publicClient),users:users(me)});
  }));
  // Counts for the dashboard: in total, per user and per WhatsApp number.
  router.get('/summary',run(async(req,res,me)=>{
    const rows=await clientsFor(req,me);
    const blank=()=>({total:0,new:0,interested:0,closed:0,waste:0});
    const add=(counts,row)=>{counts.total++;counts[row.stage]++;return counts;};
    const totals=blank(),byUser=new Map(),byNumber=new Map();
    for(const row of rows){
      add(totals,row);
      if(!byUser.has(row.userId))byUser.set(row.userId,{userId:row.userId,username:row.username,name:row.name||row.username,...blank()});
      add(byUser.get(row.userId),row);
      if(!byNumber.has(row.session))byNumber.set(row.session,{session:row.session,phone:row.campaignPhone,...blank()});
      add(byNumber.get(row.session),row);
    }
    const sorted=map=>[...map.values()].sort((a,b)=>b.total-a.total);
    res.json({totals,byUser:sorted(byUser),byNumber:sorted(byNumber),users:users(me)});
  }));
  // An item ID sent in a body: null for none, else one of this realm's (422 when it is gone).
  async function pick(kind,value,me){
    if(value===null)return null;
    if(!rowId(value))throw fail(400,'Choose a '+LISTS[kind].noun+' from the list.');
    const item=await store.item(kind,me.realm,Number(value));
    if(!item)throw fail(422,'That '+LISTS[kind].noun+' no longer exists.');
    return item;
  }
  router.patch('/clients/:id',run(async(req,res,me)=>{
    // Body: stage, campaignId and/or projectId (an item of this realm, or null for none).
    // Regular users: their own clients, and campaigns/projects only among those assigned to them (below).
    const id=rowId(req.params.id),body=req.body??{},stage=body.stage??undefined;
    const hasCampaign=Object.hasOwn(body,'campaignId'),hasProject=Object.hasOwn(body,'projectId');
    if(!id)throw fail(400,'Invalid client');
    if(stage===undefined && !hasCampaign && !hasProject)throw fail(400,'Send a stage, a campaign or a project.');
    if(stage!==undefined && !STAGES.includes(stage))throw fail(400,'Choose New, Interested, Closed or Waste.');
    const row=await store.client(id);
    if(!mayChange(row,me))throw fail(404,'This client is no longer assigned.');
    // Which campaign and project a client is filed under is an admin's choice. A
    // regular user may refile their own client only among the items assigned to
    // them (or none), and not move it out of one that is not theirs.
    if(!me.admin)for(const [kind,has,key,current] of [['campaigns',hasCampaign,'campaignId',row.campaignId],['projects',hasProject,'projectId',row.projectId]]){
      if(!has)continue;
      const mine=await store.assignedTo(kind,me.id),next=body[key]===null?null:rowId(body[key]);
      if((current!==null && !mine.has(current)) || (next!==null && !mine.has(next)))
        throw fail(403,'You can file a client only under a '+LISTS[kind].noun+' assigned to you. An admin can change the rest.');
    }
    const campaign=hasCampaign?await pick('campaigns',body.campaignId,me):row.campaignId?{id:row.campaignId,label:row.campaignCode}:null;
    const project=hasProject?await pick('projects',body.projectId,me):row.projectId?{id:row.projectId,label:row.projectName}:null;
    if(hasCampaign)await store.fileClient('campaigns',id,campaign?.id??null);
    if(hasProject)await store.fileClient('projects',id,project?.id??null);
    const stageAt=stage===undefined || row.stage===stage?row.stageAt:await store.setStage(id,stage);
    res.json({id,stage:stage??row.stage,stageAt,campaignId:campaign?.id??null,campaignCode:campaign?.label??null,
      projectId:project?.id??null,projectName:project?.label??null});
  }));

  // Campaign codes and projects: everyone in the realm reads them (the board's
  // lists, the filters); admins add and remove them.
  const adminOnly=me=>{if(!me.admin)throw fail(403,'Admin access required');};
  for(const kind of Object.keys(LISTS)){
    const {column,max,pattern,rule}=LISTS[kind];
    // Admins: every item of the realm, each with the users it is assigned to.
    // Regular users: only the items assigned to them.
    router.get('/'+kind,run(async(req,res,me)=>{
      if(!me.admin)return res.json({[kind]:await store.items(kind,me.realm,me.id)});
      const [items,members]=await Promise.all([store.items(kind,me.realm),store.members(kind,me.realm)]);
      res.json({[kind]:items.map(item=>({...item,users:members[item.id]??[]}))});
    }));
    // Admins: assign an item to the regular users of the realm they may see. Body {userIds:[...]}, the full list.
    router.put('/'+kind+'/:id/users',run(async(req,res,me)=>{
      adminOnly(me);
      const id=rowId(req.params.id),ids=req.body?.userIds;
      if(!Array.isArray(ids) || ids.length>500 || !ids.every(value=>rowId(value)))throw fail(400,'Send userIds as a list of users.');
      const allowed=new Set(staff(me).map(person=>person.id)),userIds=[...new Set(ids.map(Number))];
      if(userIds.some(userId=>!allowed.has(userId)))throw fail(400,'Choose regular users from the list.');
      if(!id || !await store.item(kind,me.realm,id))throw fail(404,'That '+LISTS[kind].noun+' no longer exists.');
      await store.setMembers(kind,id,userIds,me.id);
      const members=await store.members(kind,me.realm);
      res.json({...(await store.items(kind,me.realm)).find(item=>item.id===id),users:members[id]??[]});
    }));
    router.post('/'+kind,run(async(req,res,me)=>{
      adminOnly(me);
      const name=cleanText(req.body?.[column]),description=req.body?.description===undefined?'':cleanText(req.body.description);
      if(!name || name.length>max || !pattern.test(name))throw fail(400,'Enter '+rule+'.');
      if(description===null || description.length>200)throw fail(400,'The description can be up to 200 characters.');
      const id=await store.addItem(kind,me.realm,name,description,me.id);
      res.status(201).json((await store.items(kind,me.realm)).find(item=>item.id===id));
    }));
    // Admins: rename it, or change its description. Body {code|name?, description?}.
    // Clients and reminders filed under it stay filed: they point at the item, not its name.
    router.patch('/'+kind+'/:id',run(async(req,res,me)=>{
      adminOnly(me);
      const id=rowId(req.params.id),body=req.body;
      if(!body || typeof body!=='object' || Array.isArray(body))throw fail(400,'Send the '+LISTS[kind].noun+' as an object.');
      const name=Object.hasOwn(body,column)?cleanText(body[column]):undefined;
      const description=Object.hasOwn(body,'description')?cleanText(body.description??''):undefined;
      if(name===undefined && description===undefined)throw fail(400,'Send a new '+(kind==='campaigns'?'code':'name')+' or description.');
      if(name!==undefined && (!name || name.length>max || !pattern.test(name)))throw fail(400,'Enter '+rule+'.');
      if(description!==undefined && (description===null || description.length>200))throw fail(400,'The description can be up to 200 characters.');
      if(!id || !await store.renameItem(kind,me.realm,id,name,description))throw fail(404,'That '+LISTS[kind].noun+' no longer exists.');
      const members=await store.members(kind,me.realm);
      res.json({...(await store.items(kind,me.realm)).find(item=>item.id===id),users:members[id]??[]});
    }));
    // The clients and reminders filed under it stay; they are simply under none again.
    router.delete('/'+kind+'/:id',run(async(req,res,me)=>{
      adminOnly(me);
      const id=rowId(req.params.id);
      if(!id || !await store.removeItem(kind,me.realm,id))throw fail(404,'That '+LISTS[kind].noun+' no longer exists.');
      res.sendStatus(204);
    }));
  }

  // editable: someone else's reminder the head of the realm may change (theirs to edit, any time).
  const shaped=(row,me)=>({...row,mine:row.userId===me.id,...(row.userId!==me.id && me.owner && me.people.some(person=>person.id===row.userId)?{editable:true}:{})});
  const sharedRow=row=>({...row,mine:false,shared:true});
  // A regular user's clients' numbers: what admins' reminders are shared with them by.
  const myPhones=async me=>me.admin?[]:[...new Set((await store.assignments(me.realm,me.id)).map(c=>c.phoneNumber))];
  const byDue=(a,b)=>a.dueDate.localeCompare(b.dueDate)||(a.dueTime??'99:99').localeCompare(b.dueTime??'99:99')||a.id-b.id;
  router.get('/reminders',run(async(req,res,me)=>{
    const {from,to}=req.query;
    if(!validDate(from) || !validDate(to) || from>to || Date.parse(to)-Date.parse(from)>100*86400000)throw fail(400,'Send from and to as dates at most 100 days apart.');
    const session=number(req,me);
    // Someone else's reminder about a client on a WhatsApp number this admin may
    // not open stays hidden, like that client (their own, and notes tied to no
    // number, always show).
    const own=(await store.reminders(chosen(req,me,me.people),from,to))
      .filter(row=>row.userId===me.id || !row.session || me.opens(row.session)).map(row=>shaped(row,me));
    const shared=(await store.sharedReminders(me.realm,me.id,await myPhones(me),from,to)).map(sharedRow);
    res.json({reminders:tagged(await onNumber([...own,...shared].sort(byDue),me,session),req.query),
      users:me.admin?me.people.map(({id,name,username})=>({id,name:name||username,username})):undefined});
  }));
  // ?at=YYYY-MM-DDTHH:MM, the user's own clock (within a day of the server's).
  // The user's own reminders that came due, and those shared with them.
  router.get('/reminders/due',run(async(req,res,me)=>{
    const [date,time]=String(req.query.at??'').split('T');
    if(!validDate(date) || !validTime(time) || Math.abs(Date.parse(date+'T'+time+':00Z')-Date.now())>36*3600000)throw fail(400,'Send at as your local date and time.');
    const own=(await store.due(me.id,date,time)).map(row=>shaped(row,me));
    const shared=(await store.sharedDue(me.realm,me.id,await myPhones(me),date,time)).map(sharedRow);
    res.json({reminders:[...own,...shared].sort((a,b)=>byDue(b,a)).slice(0,50)});
  }));
  // ?phone=digits: the caller's own reminders about one client, whatever their date
  // (the reminder window opened from a board card lists them).
  router.get('/reminders/client',run(async(req,res,me)=>{
    const phone=rowId(req.query.phone);
    if(!phone || !validPhone(phone))throw fail(400,'Send the client number, digits only.');
    res.json({reminders:(await store.clientReminders(me.id,phone)).map(row=>shaped(row,me))});
  }));
  // The fields of a reminder, checked; previous: the saved one when editing.
  async function fields(body,me,previous){
    if(!body || typeof body!=='object' || Array.isArray(body))throw fail(400,'Send the reminder as an object.');
    const next={session:null,phoneNumber:null,clientDetails:'',action:'call',note:'',dueTime:null,projectId:null,campaignId:null,done:false,seen:false,...previous};
    const has=key=>Object.hasOwn(body,key);
    if(has('phoneNumber')){
      if(body.phoneNumber!==null && !validPhone(body.phoneNumber))throw fail(400,'Enter the client number with its country code, digits only.');
      next.phoneNumber=body.phoneNumber;
      // Tied to the WhatsApp number that client is assigned on, when it is one of this user's clients.
      next.session=null;
      if(body.phoneNumber!==null){
        const mine=(await store.assignments(me.realm,me.id)).find(row=>row.phoneNumber===body.phoneNumber);
        next.session=mine?.session??null;
      }
    }
    if(has('clientDetails')){if(!text(body.clientDetails,500))throw fail(400,'Client details can be up to 500 characters.');next.clientDetails=body.clientDetails.trim();}
    if(has('note')){if(!text(body.note,1000))throw fail(400,'The note can be up to 1000 characters.');next.note=body.note.trim();}
    if(has('action')){if(!ACTIONS.includes(body.action))throw fail(400,'Choose Call, Message or Other.');next.action=body.action;}
    if(has('dueDate')){if(!validDate(body.dueDate))throw fail(400,'Choose the date of the reminder.');next.dueDate=body.dueDate;}
    if(has('dueTime')){if(body.dueTime!==null && !validTime(body.dueTime))throw fail(400,'Enter the time as HH:MM, or leave it empty.');next.dueTime=body.dueTime;}
    if(has('done')){if(typeof body.done!=='boolean')throw fail(400,'done must be true or false.');next.done=body.done;}
    // A regular user's reminder takes its client's project and campaign (see
    // reminderTag); only admins choose them.
    if(!me.admin){
      if((has('projectId') || has('campaignId')) && !me.byOwner)throw fail(403,'A reminder takes its client’s project and campaign; only an admin chooses them.');
      next.projectId=null;next.campaignId=null;
    }else{
      if(has('projectId'))next.projectId=(await pick('projects',body.projectId,me))?.id??null;
      if(has('campaignId'))next.campaignId=(await pick('campaigns',body.campaignId,me))?.id??null;
    }
    if(!next.dueDate)throw fail(400,'Choose the date of the reminder.');
    if(next.phoneNumber===null && !next.clientDetails && !next.note)throw fail(400,'Add a client number, client details or a note.');
    // Moved to another day or time: it is announced again when that comes.
    if(previous && (next.dueDate!==previous.dueDate || next.dueTime!==previous.dueTime || (previous.done && !next.done))){next.seen=false;next.reannounce=true;}
    return next;
  }
  // The reminder the caller may change, and its writer as the rules see them. The
  // writer changes it at any time, done or past; so does the head of the realm (the
  // Super Admin at home, an Outsider in theirs) for anyone in it. The reminder stays
  // the writer's: its client is looked up among the writer's clients, a regular
  // user's still takes its client's project and campaign, and an admin's is shared
  // only with the client's users on numbers that admin may open.
  async function own(req,me){
    const id=rowId(req.params.id),row=id && await store.reminder(id);
    if(row && row.userId===me.id)return {row,writer:me};
    const person=row && me.owner && me.people.find(person=>person.id===row.userId);
    if(!person)throw fail(404,'This reminder no longer exists.');
    return {row,writer:{id:person.id,realm:me.realm,admin:!!person.isAdmin,owner:false,people:me.people,
      opens:session=>me.opensAs(person.id,session),byOwner:true}};
  }
  // The regular users a client is assigned to, when an admin writes about it:
  // one entry per user (their first client row with that number).
  async function holders(me,phone){
    if(!me.admin || !phone)return [];
    const seen=new Map();
    for(const c of await visible(me,staff(me).map(person=>person.id)))
      if(c.phoneNumber===phone && c.userId!==me.id && !seen.has(c.userId))
        seen.set(c.userId,{userId:c.userId,username:c.username,session:c.session,campaignPhone:c.campaignPhone});
    return [...seen.values()];
  }
  // Telling them must never fail or undo the change itself. It is awaited, so
  // once the answer arrives the notices are saved and on their way.
  async function tell(req,change,reminder,users){
    if(!users.length || !onReminder)return;
    try{await onReminder({req,change,reminder,users});}catch{ /* the reminder is saved */ }
  }
  router.post('/reminders',run(async(req,res,me)=>{
    const id=await store.addReminder(me.id,await fields(req.body,me));
    const saved=await store.reminder(id);
    await tell(req,'added',saved,await holders(me,saved.phoneNumber));
    res.status(201).json(shaped(saved,me));
  }));
  router.patch('/reminders/:id',run(async(req,res,me)=>{
    const {row,writer}=await own(req,me);
    const next=await fields(req.body,writer,row);
    await store.updateReminder(row.id,next);
    if(next.reannounce)await store.forgetSeen(row.id);
    const saved=await store.reminder(row.id);
    const before=await holders(writer,row.phoneNumber),after=await holders(writer,saved.phoneNumber);
    // About another client now: the previous client's users are told it is gone.
    await tell(req,'removed',saved,before.filter(user=>!after.some(other=>other.userId===user.userId)));
    await tell(req,row.done!==saved.done?(saved.done?'done':'reopened'):'updated',saved,after);
    res.json(shaped(saved,me));
  }));
  // Looked at in the bell: it stops being announced, and stays on the calendar.
  // A reminder shared with this user is marked seen for them alone.
  router.post('/reminders/:id/seen',run(async(req,res,me)=>{
    const id=rowId(req.params.id),row=id && await store.reminder(id);
    if(row && row.userId===me.id){await store.updateReminder(row.id,{...row,seen:true});return res.sendStatus(204);}
    const shared=id && await store.sharedReminder(me.realm,me.id,await myPhones(me),id);
    if(!shared)throw fail(404,'This reminder no longer exists.');
    await store.markSeenBy(shared.id,me.id);
    res.sendStatus(204);
  }));
  router.delete('/reminders/:id',run(async(req,res,me)=>{
    const {row,writer}=await own(req,me);
    const users=await holders(writer,row.phoneNumber);
    await store.removeReminder(row.id);
    await tell(req,'removed',row,users);
    res.sendStatus(204);
  }));

  // Follow-ups with a client. The client is a customer on one of our numbers
  // (session + phoneNumber) that the caller can see: their own client, or for
  // an admin one of their realm's. Anyone who sees it reads and logs them;
  // each person removes only their own.
  async function clientOf(me,session,phone){
    if(typeof session!=='string' || !session || session.length>100)throw fail(400,'Send the WhatsApp number of the client.');
    if(!validPhone(phone))throw fail(400,'Send the client number, digits only.');
    // A regular user's own: from their (cached) assignments; an admin's: the clients they can see.
    const rows=me.admin?await visible(me,me.people.map(person=>person.id)):await store.assignments(me.realm,me.id);
    const row=rows.find(c=>c.session===session && c.phoneNumber===phone);
    if(!row)throw fail(404,'This client is no longer assigned.');
    return row;
  }
  const followUpOut=(row,me)=>({id:row.id,action:row.action,note:row.note,at:row.at,mine:row.userId===me.id,
    by:row.userId?{id:row.userId,username:row.username,name:row.name||row.username}:null});
  async function followUpList(me,client){
    const key=[me.realm,client.session,client.campaignPhone,client.phoneNumber];
    const [rows,count]=await Promise.all([store.followUps(...key),store.followUpCount(...key)]);
    return {count,followUps:rows.map(row=>followUpOut(row,me))};
  }
  router.get('/followups',run(async(req,res,me)=>{
    const client=await clientOf(me,req.query.session,rowId(req.query.phone));
    res.json(await followUpList(me,client));
  }));
  router.post('/followups',run(async(req,res,me)=>{
    const body=req.body??{};
    const client=await clientOf(me,body.session,body.phoneNumber);
    if(!FOLLOW_UPS.includes(body.action))throw fail(400,'Choose Call, Message, Meeting or Other.');
    // What happened is required: it is the follow-up's record, and the reminder
    // window copies it into the reminder's note (the bell shows that note).
    if(typeof body.note!=='string' || !body.note.trim())throw fail(400,'Write what happened in this follow-up.');
    const note=body.note;
    if(!text(note,500))throw fail(400,'The note can be up to 500 characters.');
    await store.addFollowUp({realm:me.realm,session:client.session,campaignPhone:client.campaignPhone,phoneNumber:client.phoneNumber,
      userId:me.id,action:body.action,note:note.trim()});
    res.status(201).json(await followUpList(me,client));
  }));
  router.delete('/followups/:id',run(async(req,res,me)=>{
    const id=rowId(req.params.id),row=id && await store.followUp(id);
    if(!row || row.userId!==me.id || row.realm!==me.realm)throw fail(404,'This follow-up no longer exists.');
    await store.removeFollowUp(row.id);
    res.sendStatus(204);
  }));
  return router;
}
