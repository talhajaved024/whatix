import {Router} from 'express';
import {randomUUID} from 'node:crypto';

// Tasks (the Tasks tab): an admin or the Super Admin gives a regular user of
// their realm a piece of work, with a priority, a due date, a checklist and a
// thread of comments.
// - Admins create, edit and delete tasks, and see those of the regular users
//   they manage (viewer.people).
// - A regular user sees only the tasks assigned to them. They move a task
//   between To do, In progress and Done, tick its checklist and comment on it.
// - A task the assignee has not looked at yet shows in their notification bell.
// Tables: tasks, task_comments (sqlite.js, version 13). A task goes with its
// assignee's account; nothing else removes it but an admin deleting it.
export const TASK_STATUSES=['todo','in_progress','done'];
export const TASK_PRIORITIES=['urgent','high','normal','low'];
const fail=(status,message)=>Object.assign(Error(message),{status});
const rowId=value=>/^[1-9]\d{0,15}$/.test(String(value))?Number(value):null;
const validDate=value=>typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value+'T00:00:00Z')) &&
  new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
const now=()=>new Date().toISOString();

const taskSelect=`SELECT t.ID AS id,t.realm,t.title,t.description,t.status,t.priority,t.due_date AS dueDate,
 t.assignee_id AS assigneeId,u.USER_NAME AS assigneeUsername,u.NAME AS assigneeName,c.USER_NAME AS createdByUsername,c.NAME AS createdByName,
 t.created_at AS createdAt,t.updated_at AS updatedAt,t.done_at AS doneAt,t.checklist,t.seen,
 (SELECT COUNT(*) FROM task_comments m WHERE m.task_id=t.ID) AS comments
 FROM tasks t JOIN users u ON u.ID=t.assignee_id LEFT JOIN users c ON c.ID=t.created_by`;
function shaped(row){
  if(!row)return row;
  let checklist=[];
  try{const parsed=JSON.parse(row.checklist);if(Array.isArray(parsed))checklist=parsed;}catch{ /* an unreadable list is shown empty */ }
  const {assigneeUsername,assigneeName,createdByUsername,createdByName,...task}=row;
  return {...task,checklist,seen:!!row.seen,assignee:{id:row.assigneeId,username:assigneeUsername,name:assigneeName||assigneeUsername},
    createdBy:createdByUsername?createdByName||createdByUsername:null};
}

export function taskStore(db){
  const marks=ids=>ids.map(()=>'?').join(',');
  return {
    list:(realm,userIds)=>db.use(async s=>!userIds.length?[]:(await s.all(taskSelect+' WHERE t.realm=? AND t.assignee_id IN ('+marks(userIds)+
      ') ORDER BY t.ID DESC',[realm,...userIds])).map(shaped)),
    get:id=>db.use(async s=>shaped(await s.get(taskSelect+' WHERE t.ID=?',[id]))),
    add:(realm,task,actor)=>db.use(async s=>{
      const at=now();
      return (await s.run(`INSERT INTO tasks(realm,title,description,status,priority,due_date,assignee_id,created_by,created_at,updated_at,done_at,checklist)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,[realm,task.title,task.description,task.status,task.priority,task.dueDate,task.assigneeId,actor,at,at,
        task.status==='done'?at:null,JSON.stringify(task.checklist)])).id;
    }),
    update:(id,task)=>db.use(s=>s.run(`UPDATE tasks SET title=?,description=?,status=?,priority=?,due_date=?,assignee_id=?,done_at=?,checklist=?,seen=?,updated_at=? WHERE ID=?`,
      [task.title,task.description,task.status,task.priority,task.dueDate,task.assigneeId,task.doneAt,JSON.stringify(task.checklist),+task.seen,now(),id])),
    remove:id=>db.use(s=>s.run('DELETE FROM tasks WHERE ID=?',[id])),
    // Not looked at yet by the person they were given to: what the bell shows.
    unseen:userId=>db.use(async s=>(await s.all(taskSelect+" WHERE t.assignee_id=? AND t.seen=0 AND t.status<>'done' ORDER BY t.ID DESC LIMIT 50",[userId])).map(shaped)),
    markSeen:(userId,id=null)=>db.use(s=>s.run('UPDATE tasks SET seen=1 WHERE assignee_id=? AND seen=0'+(id?' AND ID=?':''),id?[userId,id]:[userId])),
    comments:taskId=>db.use(s=>s.all(`SELECT m.ID AS id,m.body,m.created_at AS createdAt,m.user_id AS userId,u.USER_NAME AS username,u.NAME AS name
      FROM task_comments m LEFT JOIN users u ON u.ID=m.user_id WHERE m.task_id=? ORDER BY m.ID`,[taskId])),
    addComment:(taskId,userId,body)=>db.use(async s=>(await s.run('INSERT INTO task_comments(task_id,user_id,body,created_at) VALUES(?,?,?,?)',[taskId,userId,body,now()])).id)
  };
}

// viewer(req): the same as for crm.js: {id, admin, realm, people:[{id,name,username,isAdmin}]}.
export function taskRoutes({store,viewer}){
  const router=Router();
  const run=fn=>async(req,res)=>{
    try{await fn(req,res,await viewer(req));}
    catch(err){res.status(err.status||503).json({error:err.status?err.message:'Could not reach the tasks.'});}
  };
  const staff=me=>me.people.filter(person=>!person.isAdmin);
  const users=me=>me.admin?staff(me).map(({id,name,username})=>({id,name:name||username,username})):undefined;
  const adminOnly=me=>{if(!me.admin)throw fail(403,'Only an admin can do that.');};
  const publicTask=({realm,...task})=>task;
  // The task, when this person may see it.
  async function mine(req,me){
    const id=rowId(req.params.id),task=id && await store.get(id);
    const allowed=task && (me.admin?task.realm===me.realm && staff(me).some(person=>person.id===task.assigneeId):task.assigneeId===me.id);
    if(!allowed)throw fail(404,'This task no longer exists.');
    return task;
  }
  const cleanText=(value,max,label,required=false)=>{
    if(typeof value!=='string' || value.trim().length>max)throw fail(400,label+' can be up to '+max+' characters.');
    if(required && !value.trim())throw fail(400,label+' is required.');
    return value.trim();
  };
  // A checklist as an admin sends it: [{id?, text, done?}], at most 30 lines.
  function cleanChecklist(value){
    if(!Array.isArray(value) || value.length>30)throw fail(400,'A checklist can have up to 30 items.');
    return value.map(item=>{
      if(!item || typeof item!=='object' || typeof item.text!=='string' || !item.text.trim() || item.text.trim().length>200)throw fail(400,'Each checklist item needs a text of up to 200 characters.');
      return {id:typeof item.id==='string' && /^[\w-]{1,40}$/.test(item.id)?item.id:randomUUID(),text:item.text.trim(),done:item.done===true};
    });
  }
  // The fields an admin may set; previous: the saved task when editing.
  function fields(body,me,previous){
    if(!body || typeof body!=='object' || Array.isArray(body))throw fail(400,'Send the task as an object.');
    const has=key=>Object.hasOwn(body,key);
    const next={description:'',status:'todo',priority:'normal',dueDate:null,checklist:[],doneAt:null,seen:false,...previous};
    if(has('title'))next.title=cleanText(body.title,200,'The title',true);
    if(has('description'))next.description=cleanText(body.description,4000,'The description');
    if(has('priority')){if(!TASK_PRIORITIES.includes(body.priority))throw fail(400,'Choose Urgent, High, Normal or Low.');next.priority=body.priority;}
    if(has('dueDate')){if(body.dueDate!==null && !validDate(body.dueDate))throw fail(400,'Choose a due date, or leave it empty.');next.dueDate=body.dueDate;}
    if(has('checklist'))next.checklist=cleanChecklist(body.checklist);
    if(has('assigneeId')){
      const id=rowId(body.assigneeId);
      if(!id || !staff(me).some(person=>person.id===id))throw fail(422,'Choose a regular user from the list.');
      // Given to someone else: it is new to them.
      if(previous && previous.assigneeId!==id)next.seen=false;
      next.assigneeId=id;
    }
    if(!next.title)throw fail(400,'The title is required.');
    if(!next.assigneeId)throw fail(400,'Choose who the task is for.');
    return next;
  }
  function withStatus(next,status,previous){
    if(!TASK_STATUSES.includes(status))throw fail(400,'Choose To do, In progress or Done.');
    next.status=status;
    next.doneAt=status==='done'?previous?.doneAt??now():null;
    return next;
  }

  // ?user=ID narrows an admin's list to one person; everyone else always sees their own.
  router.get('/',run(async(req,res,me)=>{
    let ids=[me.id];
    if(me.admin){
      ids=staff(me).map(person=>person.id);
      if(req.query.user!==undefined && req.query.user!==''){
        const id=rowId(req.query.user);
        if(!id || !ids.includes(id))throw fail(400,'Choose a user from the list.');
        ids=[id];
      }
    }
    res.json({tasks:(await store.list(me.realm,ids)).map(publicTask),users:users(me)});
  }));
  router.get('/unseen',run(async(req,res,me)=>{
    res.json({tasks:me.admin?[]:(await store.unseen(me.id)).map(publicTask)});
  }));
  // Body {id}: that task was looked at; without it, all of this user's.
  router.post('/seen',run(async(req,res,me)=>{
    const id=req.body?.id===undefined?null:rowId(req.body.id);
    if(req.body?.id!==undefined && !id)throw fail(400,'Invalid task');
    await store.markSeen(me.id,id);
    res.sendStatus(204);
  }));
  router.post('/',run(async(req,res,me)=>{
    adminOnly(me);
    const task=fields(req.body,me);
    if(Object.hasOwn(req.body,'status'))withStatus(task,req.body.status);
    res.status(201).json(publicTask(await store.get(await store.add(me.realm,task,me.id))));
  }));
  router.get('/:id',run(async(req,res,me)=>{
    const task=await mine(req,me);
    const comments=(await store.comments(task.id)).map(({userId,username,name,...comment})=>({...comment,author:name||username||'Deleted user',mine:userId===me.id}));
    res.json({...publicTask(task),thread:comments});
  }));
  // An admin changes any field. The assignee changes the status and ticks
  // checklist items: {status} and/or {check:{id, done}}.
  router.patch('/:id',run(async(req,res,me)=>{
    const task=await mine(req,me),body=req.body??{};
    const own=['status','check'];
    if(!me.admin && Object.keys(body).some(key=>!own.includes(key)))throw fail(403,'Only an admin can change that.');
    const next=me.admin?fields(body,me,task):{...task};
    if(Object.hasOwn(body,'status'))withStatus(next,body.status,task);
    if(Object.hasOwn(body,'check')){
      const {id,done}=body.check??{};
      if(typeof done!=='boolean' || !next.checklist.some(item=>item.id===id))throw fail(400,'That checklist item no longer exists.');
      next.checklist=next.checklist.map(item=>item.id===id?{...item,done}:item);
    }
    if(!Object.keys(body).length)throw fail(400,'Nothing to change.');
    await store.update(task.id,next);
    res.json(publicTask(await store.get(task.id)));
  }));
  router.delete('/:id',run(async(req,res,me)=>{
    adminOnly(me);
    await store.remove((await mine(req,me)).id);
    res.sendStatus(204);
  }));
  router.post('/:id/comments',run(async(req,res,me)=>{
    const task=await mine(req,me);
    const body=cleanText(req.body?.body,2000,'A comment',true);
    const id=await store.addComment(task.id,me.id,body);
    const made=(await store.comments(task.id)).find(comment=>comment.id===id);
    res.status(201).json({id,body:made.body,createdAt:made.createdAt,author:made.name||made.username,mine:true});
  }));
  return router;
}
