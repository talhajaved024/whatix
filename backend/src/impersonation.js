// The impersonation audit log (schema version 14, sqlite.js).
//
// The Super Admin can open any account as that user to check on their work.
// Every such session is recorded here, so there is always an accountable trail
// of who was impersonated, by whom, and when — the record that makes the feature
// defensible if anything done in an impersonation session is ever disputed.
//
// Rows are only ever inserted (open) and stamped with an end time (close); the
// app exposes no route that edits or deletes them. Account names are stored as
// text, so the trail outlives the deletion of either account.
const now=()=>new Date().toISOString();

export function impersonationLog(db){
  return {
    // Start a session's record. Returns its row id (used to close it later).
    async open({actorId,actorName,targetId,targetName,targetRealm,ip}){
      const {id}=await db.use(s=>s.run(
        'INSERT INTO impersonation_log(actor_id,actor_name,target_id,target_name,target_realm,ip,started_at) VALUES(?,?,?,?,?,?,?)',
        [actorId??null,String(actorName),targetId??null,String(targetName),Number(targetRealm)||0,ip?String(ip).slice(0,64):null,now()]));
      return id;
    },
    // Stamp the end time, once. Best-effort: a lost close just leaves ended_at null.
    close(id){
      if(!Number.isInteger(id))return Promise.resolve();
      return db.use(s=>s.run('UPDATE impersonation_log SET ended_at=? WHERE ID=? AND ended_at IS NULL',[now(),id])).then(()=>{},()=>{});
    },
    // Newest first, paged.
    list({limit=50,offset=0}={}){
      const take=Math.min(Math.max(Number(limit)||50,1),200),skip=Math.max(Number(offset)||0,0);
      return db.use(s=>s.all(
        'SELECT ID as id,actor_id as actorId,actor_name as actorName,target_id as targetId,target_name as targetName,target_realm as targetRealm,ip,started_at as startedAt,ended_at as endedAt'
        +' FROM impersonation_log ORDER BY started_at DESC,ID DESC LIMIT ? OFFSET ?',[take,skip]));
    },
    count(){return db.use(s=>s.get('SELECT COUNT(*) as n FROM impersonation_log')).then(r=>r?.n??0);}
  };
}
