import {Router} from 'express';

// Client progress and reminders: the Dashboard, Kanban and Calendar tabs.
// - A client is an assigned customer (a campaign_contacts row). Its stage is
//   where the user has got with it: new, interested, closed or waste.
// - A reminder is a user's own sticky note for a date (call or message a
//   client). On that date it shows in the user's notification bell.
// Regular users work with their own clients and reminders. Admins see those of
// the people in their realm (viewer.people), on the numbers they may open.
// - A campaign code is a label admins add for their realm (the Add Campaign
//   tab). A client can be filed under one code, and the dashboard filtered by it.
// - Progress outlives the assignment: when a client is unassigned or the user
//   loses the number, its stage and code are kept (crm_progress) and return
//   when that client is assigned on that number again. Reminders stay too.
//   Everything goes only when the number itself leaves Whatix.
// Tables: campaign_contacts.stage/stage_at/crm_campaign_id, reminders,
// crm_campaigns, crm_progress (sqlite.js, versions 10 to 12).
export const STAGES=['new','interested','closed','waste'];
const ACTIONS=['call','message','other'];
const fail=(status,message)=>Object.assign(Error(message),{status});
const validPhone=value=>Number.isSafeInteger(value) && value>0 && value<=999999999999999;
const validDate=value=>typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value+'T00:00:00Z')) &&
  new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
const validTime=value=>typeof value==='string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
const text=(value,max)=>typeof value==='string' && value.length<=max;
const rowId=value=>/^[1-9]\d{0,15}$/.test(String(value))?Number(value):null;

const clientSelect=`SELECT c.ID AS id,c.phone_number AS phoneNumber,c.stage,c.stage_at AS stageAt,c.assigned_at AS assignedAt,
 g.session,g.campaign_phone AS campaignPhone,u.ID AS userId,u.USER_NAME AS username,u.NAME AS name,u.REALM AS realm,
 k.ID AS campaignId,k.code AS campaignCode
 FROM campaign_contacts c JOIN campaign_grants g ON g.ID=c.grant_id JOIN users u ON u.ID=g.user_id
 LEFT JOIN crm_campaigns k ON k.ID=c.crm_campaign_id AND k.realm=u.REALM`;
const cleanCode=value=>typeof value==='string'?value.replace(/\s+/g,' ').trim():null;
const reminderSelect=`SELECT r.ID AS id,r.user_id AS userId,u.USER_NAME AS username,u.NAME AS name,r.session,r.phone_number AS phoneNumber,
 r.client_details AS clientDetails,r.action,r.note,r.due_date AS dueDate,r.due_time AS dueTime,r.done,r.seen,r.created_at AS createdAt
 FROM reminders r JOIN users u ON u.ID=r.user_id`;
const reminder=row=>row && {...row,done:!!row.done,seen:!!row.seen};

export function crmStore(db){
  const marks=ids=>ids.map(()=>'?').join(',');
  return {
    // The clients of the given users (every one of a realm when userIds is null).
    clients:(realm,userIds=null)=>db.use(s=>userIds && !userIds.length?[]:s.all(clientSelect+' WHERE u.REALM=?'+
      (userIds?' AND u.ID IN ('+marks(userIds)+')':'')+' ORDER BY COALESCE(c.stage_at,c.assigned_at) DESC,c.ID DESC',[realm,...(userIds??[])])),
    client:id=>db.use(s=>s.get(clientSelect+' WHERE c.ID=?',[id])),
    setStage:(id,stage)=>db.use(async s=>{
      const at=new Date().toISOString();
      await s.run('UPDATE campaign_contacts SET stage=?,stage_at=? WHERE ID=?',[stage,at,id]);
      return at;
    }),
    // Campaign codes of one realm, with how many clients are filed under each.
    campaigns:realm=>db.use(s=>s.all(`SELECT k.ID AS id,k.code,k.description,k.created_at AS createdAt,a.USER_NAME AS createdBy,
      (SELECT COUNT(*) FROM campaign_contacts c WHERE c.crm_campaign_id=k.ID) AS clients
      FROM crm_campaigns k LEFT JOIN users a ON a.ID=k.created_by WHERE k.realm=? ORDER BY k.code`,[realm])),
    campaign:(realm,id)=>db.use(s=>s.get('SELECT ID AS id,code FROM crm_campaigns WHERE realm=? AND ID=?',[realm,id])),
    addCampaign:(realm,code,description,actor)=>db.use(async s=>{
      try{return (await s.run('INSERT INTO crm_campaigns(realm,code,description,created_by,created_at) VALUES(?,?,?,?,?)',[realm,code,description,actor,new Date().toISOString()])).id;}
      catch(error){if(/UNIQUE constraint failed/.test(error?.message))throw fail(409,'That campaign code already exists.');throw error;}
    }),
    removeCampaign:(realm,id)=>db.use(async s=>(await s.run('DELETE FROM crm_campaigns WHERE realm=? AND ID=?',[realm,id])).changes),
    setCampaign:(id,campaignId)=>db.use(s=>s.run('UPDATE campaign_contacts SET crm_campaign_id=? WHERE ID=?',[campaignId,id])),
    // An Outsider was deleted: their realm's campaign codes go with them.
    removeRealm:realm=>db.use(s=>s.run('DELETE FROM crm_campaigns WHERE realm=?',[realm])),
    reminders:(userIds,from,to)=>db.use(async s=>!userIds.length?[]:(await s.all(reminderSelect+' WHERE r.user_id IN ('+marks(userIds)+
      ') AND r.due_date BETWEEN ? AND ? ORDER BY r.due_date,COALESCE(r.due_time,\'99:99\'),r.ID',[...userIds,from,to])).map(reminder)),
    reminder:id=>db.use(async s=>reminder(await s.get(reminderSelect+' WHERE r.ID=?',[id]))),
    // Due and not yet looked at: what the bell shows. date/time: the user's own clock.
    due:(userId,date,time)=>db.use(async s=>(await s.all(reminderSelect+` WHERE r.user_id=? AND r.done=0 AND r.seen=0
      AND (r.due_date<? OR (r.due_date=? AND (r.due_time IS NULL OR r.due_time<=?))) ORDER BY r.due_date DESC,r.due_time DESC,r.ID DESC LIMIT 50`,
      [userId,date,date,time])).map(reminder)),
    addReminder:(userId,r)=>db.use(async s=>(await s.run(`INSERT INTO reminders(user_id,session,phone_number,client_details,action,note,due_date,due_time,created_at)
      VALUES(?,?,?,?,?,?,?,?,?)`,[userId,r.session,r.phoneNumber,r.clientDetails,r.action,r.note,r.dueDate,r.dueTime,new Date().toISOString()])).id),
    updateReminder:(id,r)=>db.use(s=>s.run(`UPDATE reminders SET session=?,phone_number=?,client_details=?,action=?,note=?,due_date=?,due_time=?,done=?,seen=? WHERE ID=?`,
      [r.session,r.phoneNumber,r.clientDetails,r.action,r.note,r.dueDate,r.dueTime,+r.done,+r.seen,id])),
    removeReminder:id=>db.use(s=>s.run('DELETE FROM reminders WHERE ID=?',[id])),
    // A WhatsApp number left Whatix: the reminders written about its clients go with it.
    forgetNumber:session=>db.use(async s=>{
      await s.run('DELETE FROM reminders WHERE session=?',[session]);
      await s.run('DELETE FROM crm_progress WHERE session=?',[session]);
    })
  };
}

// viewer(req) -> {id, admin, realm, people:[{id,name,username,isAdmin}], opens(session)}
// people: for an admin, the accounts whose data they may see (themselves included).
export function crmRoutes({store,viewer}){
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
  async function clientsFor(req,me){
    const staff=me.people.filter(person=>!person.isAdmin);
    let rows=await store.clients(me.realm,chosen(req,me,staff));
    if(me.admin)rows=rows.filter(row=>me.opens(row.session));
    // ?campaign=ID keeps the clients filed under that code; ?campaign=none those under no code.
    const campaign=req.query.campaign;
    if(campaign!==undefined && campaign!==''){
      if(campaign!=='none' && !rowId(campaign))throw fail(400,'Choose a campaign from the list.');
      rows=rows.filter(row=>campaign==='none'?row.campaignId===null:row.campaignId===Number(campaign));
    }
    return rows;
  }
  const publicClient=({realm,...row})=>row;
  const users=me=>me.admin?me.people.filter(person=>!person.isAdmin).map(({id,name,username})=>({id,name:name||username,username})):undefined;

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
  router.patch('/clients/:id',run(async(req,res,me)=>{
    // Body: stage and/or campaignId (a campaign code of this realm, or null for none).
    const id=rowId(req.params.id),body=req.body??{},stage=body.stage??undefined,has=Object.hasOwn(body,'campaignId');
    if(!id)throw fail(400,'Invalid client');
    if(stage===undefined && !has)throw fail(400,'Send a stage or a campaign.');
    if(stage!==undefined && !STAGES.includes(stage))throw fail(400,'Choose New, Interested, Closed or Waste.');
    if(has && body.campaignId!==null && !rowId(body.campaignId))throw fail(400,'Choose a campaign from the list.');
    const row=await store.client(id);
    const allowed=row && (me.admin?row.realm===me.realm && me.opens(row.session) && me.people.some(person=>person.id===row.userId):row.userId===me.id);
    if(!allowed)throw fail(404,'This client is no longer assigned.');
    let campaign=has?null:{id:row.campaignId,code:row.campaignCode};
    if(has && body.campaignId!==null){
      campaign=await store.campaign(me.realm,Number(body.campaignId));
      if(!campaign)throw fail(422,'That campaign no longer exists.');
    }
    if(has)await store.setCampaign(id,campaign?.id??null);
    const stageAt=stage===undefined || row.stage===stage?row.stageAt:await store.setStage(id,stage);
    res.json({id,stage:stage??row.stage,stageAt,campaignId:campaign?.id??null,campaignCode:campaign?.code??null});
  }));

  // Campaign codes: everyone in the realm reads them (the board's list); admins add and remove them.
  const adminOnly=me=>{if(!me.admin)throw fail(403,'Admin access required');};
  router.get('/campaigns',run(async(req,res,me)=>{
    res.json({campaigns:await store.campaigns(me.realm)});
  }));
  router.post('/campaigns',run(async(req,res,me)=>{
    adminOnly(me);
    const code=cleanCode(req.body?.code),description=req.body?.description===undefined?'':cleanCode(req.body.description);
    if(!code || code.length>40 || !/^[\p{L}\p{N}][\p{L}\p{N} ._\/#-]*$/u.test(code))throw fail(400,'Enter a campaign code of up to 40 letters, digits, spaces or . _ - / #.');
    if(description===null || description.length>200)throw fail(400,'The description can be up to 200 characters.');
    const id=await store.addCampaign(me.realm,code,description,me.id);
    res.status(201).json((await store.campaigns(me.realm)).find(campaign=>campaign.id===id));
  }));
  // The clients filed under it stay; they are simply under no campaign again.
  router.delete('/campaigns/:id',run(async(req,res,me)=>{
    adminOnly(me);
    const id=rowId(req.params.id);
    if(!id || !await store.removeCampaign(me.realm,id))throw fail(404,'That campaign no longer exists.');
    res.sendStatus(204);
  }));

  const shaped=(row,me)=>({...row,mine:row.userId===me.id});
  router.get('/reminders',run(async(req,res,me)=>{
    const {from,to}=req.query;
    if(!validDate(from) || !validDate(to) || from>to || Date.parse(to)-Date.parse(from)>100*86400000)throw fail(400,'Send from and to as dates at most 100 days apart.');
    const rows=await store.reminders(chosen(req,me,me.people),from,to);
    res.json({reminders:rows.map(row=>shaped(row,me)),
      users:me.admin?me.people.map(({id,name,username})=>({id,name:name||username,username})):undefined});
  }));
  // ?at=YYYY-MM-DDTHH:MM, the user's own clock (within a day of the server's).
  router.get('/reminders/due',run(async(req,res,me)=>{
    const [date,time]=String(req.query.at??'').split('T');
    if(!validDate(date) || !validTime(time) || Math.abs(Date.parse(date+'T'+time+':00Z')-Date.now())>36*3600000)throw fail(400,'Send at as your local date and time.');
    res.json({reminders:(await store.due(me.id,date,time)).map(row=>shaped(row,me))});
  }));
  // The fields of a reminder, checked; previous: the saved one when editing.
  async function fields(body,me,previous){
    if(!body || typeof body!=='object' || Array.isArray(body))throw fail(400,'Send the reminder as an object.');
    const next={session:null,phoneNumber:null,clientDetails:'',action:'call',note:'',dueTime:null,done:false,seen:false,...previous};
    const has=key=>Object.hasOwn(body,key);
    if(has('phoneNumber')){
      if(body.phoneNumber!==null && !validPhone(body.phoneNumber))throw fail(400,'Enter the client number with its country code, digits only.');
      next.phoneNumber=body.phoneNumber;
      // Tied to the WhatsApp number that client is assigned on, when it is one of this user's clients.
      next.session=null;
      if(body.phoneNumber!==null){
        const mine=(await store.clients(me.realm,[me.id])).find(row=>row.phoneNumber===body.phoneNumber);
        next.session=mine?.session??null;
      }
    }
    if(has('clientDetails')){if(!text(body.clientDetails,500))throw fail(400,'Client details can be up to 500 characters.');next.clientDetails=body.clientDetails.trim();}
    if(has('note')){if(!text(body.note,1000))throw fail(400,'The note can be up to 1000 characters.');next.note=body.note.trim();}
    if(has('action')){if(!ACTIONS.includes(body.action))throw fail(400,'Choose Call, Message or Other.');next.action=body.action;}
    if(has('dueDate')){if(!validDate(body.dueDate))throw fail(400,'Choose the date of the reminder.');next.dueDate=body.dueDate;}
    if(has('dueTime')){if(body.dueTime!==null && !validTime(body.dueTime))throw fail(400,'Enter the time as HH:MM, or leave it empty.');next.dueTime=body.dueTime;}
    if(has('done')){if(typeof body.done!=='boolean')throw fail(400,'done must be true or false.');next.done=body.done;}
    if(!next.dueDate)throw fail(400,'Choose the date of the reminder.');
    if(next.phoneNumber===null && !next.clientDetails && !next.note)throw fail(400,'Add a client number, client details or a note.');
    // Moved to another day or time: it is announced again when that comes.
    if(previous && (next.dueDate!==previous.dueDate || next.dueTime!==previous.dueTime || (previous.done && !next.done)))next.seen=false;
    return next;
  }
  async function own(req,me){
    const id=rowId(req.params.id),row=id && await store.reminder(id);
    if(!row || row.userId!==me.id)throw fail(404,'This reminder no longer exists.');
    return row;
  }
  router.post('/reminders',run(async(req,res,me)=>{
    const id=await store.addReminder(me.id,await fields(req.body,me));
    res.status(201).json(shaped(await store.reminder(id),me));
  }));
  router.patch('/reminders/:id',run(async(req,res,me)=>{
    const row=await own(req,me);
    await store.updateReminder(row.id,await fields(req.body,me,row));
    res.json(shaped(await store.reminder(row.id),me));
  }));
  // Looked at in the bell: it stops being announced, and stays on the calendar.
  router.post('/reminders/:id/seen',run(async(req,res,me)=>{
    const row=await own(req,me);
    await store.updateReminder(row.id,{...row,seen:true});
    res.sendStatus(204);
  }));
  router.delete('/reminders/:id',run(async(req,res,me)=>{
    await store.removeReminder((await own(req,me)).id);
    res.sendStatus(204);
  }));
  return router;
}
