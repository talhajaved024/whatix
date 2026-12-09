// The prime manager of each realm (9 December 2026).
//
// A realm's managers are its admins under the owner: the Super Admin's admins at
// home, an Outsider's Sub-Admins ("Managers") in theirs. One of them is the prime
// manager, who is given every new customer chat on the WhatsApp numbers allotted to
// them (server.js, primeAssign). Until the owner chooses, the prime manager is the
// realm's oldest manager who is not banned, so the first manager ever created is
// prime from the start, and the next oldest when that one is gone. Only the owner
// sees who it is and moves the title (server.js routes).
//
// Moving the title moves the customers the previous prime manager holds (their own
// grants, campaigns.js adminGrant) to the new one, number by number, with each
// client's progress (stage, campaign, project), and allots the new one the
// previous one's WhatsApp numbers, so every moved customer can be opened. One
// transaction: nothing is left half moved.
const fail=(status,message)=>Object.assign(Error(message),{status});

// superUser: the Super Admin's username, who is the owner at home and never a manager.
// version(): changes whenever accounts change (accounts.js version), so a deleted,
// banned or demoted manager is never used from the cache.
export function primeManagers(db,{superUser,version=()=>0,now=()=>new Date().toISOString(),onChanged}={}){
  // The managers of a realm who may be prime, oldest first.
  const managers=(s,realm)=>s.all(`SELECT ID AS id,USER_NAME AS username,NAME AS name FROM users
    WHERE REALM=? AND IS_ADMIN=1 AND ID<>REALM AND USER_NAME<>? AND COALESCE(BAN_LOGIN,0)=0 ORDER BY ID`,[realm,superUser]);
  async function currentIn(s,realm){
    const list=await managers(s,realm);
    const chosen=(await s.get('SELECT user_id FROM prime_managers WHERE realm=?',[realm]))?.user_id;
    const prime=list.find(row=>row.id===chosen)??list[0]??null;
    return prime && {...prime,chosen:prime.id===chosen};
  }
  // Read on every incoming message of a new customer: cached until something changes
  // (accounts or the title), and at most a minute.
  const cache=new Map(),TTL=60000;
  let stamp=0;
  const touch=()=>{stamp++;cache.clear();};
  async function current(realm){
    const mark=stamp+'|'+version(),hit=cache.get(realm);
    if(hit && hit.mark===mark && Date.now()-hit.at<TTL)return hit.prime;
    const prime=await db.use(s=>currentIn(s,realm));
    if(mark===stamp+'|'+version()){cache.set(realm,{prime,mark,at:Date.now()});if(cache.size>5000)cache.delete(cache.keys().next().value);}
    return prime;
  }
  return {
    current,
    // Accounts or numbers changed somewhere: read the prime managers again.
    touch,
    // The owner gives the title to another manager of the realm. Resolves to
    // {prime, previous, moved (customers), numbers (sessions newly allotted)}.
    set:(realm,userId,actor)=>db.transaction(async s=>{
      const list=await managers(s,realm);
      const next=list.find(row=>row.id===userId);
      if(!next)throw fail(422,'Choose a manager of this account who is not banned.');
      const previous=await currentIn(s,realm);
      await s.run(`INSERT INTO prime_managers(realm,user_id,set_by,set_at) VALUES(?,?,?,?)
        ON CONFLICT(realm) DO UPDATE SET user_id=excluded.user_id,set_by=excluded.set_by,set_at=excluded.set_at`,[realm,userId,actor,now()]);
      if(!previous || previous.id===userId)return {prime:{...next,chosen:true},previous:null,moved:0,numbers:[]};
      // The previous prime manager's WhatsApp numbers, given to the new one as well
      // (they are the realm's by construction: realms.js authorizeIn).
      const numbers=(await s.all(`SELECT session FROM admin_numbers WHERE user_id=? AND session NOT IN
        (SELECT session FROM admin_numbers WHERE user_id=?)`,[previous.id,userId])).map(row=>row.session);
      for(const session of numbers)await s.run('INSERT OR IGNORE INTO admin_numbers(user_id,session,allotted_at) VALUES(?,?,?)',[userId,session,now()]);
      // Their customers, number by number: the row itself moves, so its stage,
      // campaign and project go with it. A customer the new one already holds stays
      // theirs, and the duplicate row goes with nothing filed for later.
      let moved=0;
      for(const grant of await s.all('SELECT ID AS id,session,campaign_phone AS phone FROM campaign_grants WHERE user_id=?',[previous.id])){
        if(!(await s.get('SELECT 1 FROM campaign_contacts WHERE grant_id=? LIMIT 1',[grant.id])))continue;
        const target=(await s.get('SELECT ID FROM campaign_grants WHERE session=? AND campaign_phone=? AND user_id=?',[grant.session,grant.phone,userId]))?.ID
          ?? (await s.run('INSERT INTO campaign_grants(session,campaign_phone,user_id,assigned_at,assigned_by) VALUES(?,?,?,?,?)',[grant.session,grant.phone,userId,now(),actor])).id;
        moved+=(await s.run(`UPDATE OR IGNORE campaign_contacts SET grant_id=?,assigned_at=?,assigned_by=? WHERE grant_id=?`,[target,now(),actor,grant.id])).changes;
        const left=(await s.all('SELECT phone_number FROM campaign_contacts WHERE grant_id=?',[grant.id])).map(row=>row.phone_number);
        if(left.length){
          await s.run('DELETE FROM campaign_contacts WHERE grant_id=?',[grant.id]);
          // Still held (by the new prime manager): nothing to take back later.
          await s.run(`DELETE FROM crm_progress WHERE session=? AND campaign_phone=? AND phone_number IN (${left.map(()=>'?').join(',')})`,[grant.session,grant.phone,...left]);
        }
      }
      return {prime:{...next,chosen:true},previous,moved,numbers};
    }).then(async result=>{touch();await onChanged?.(result);return result;},error=>{touch();throw error;})
  };
}
