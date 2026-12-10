// The prime manager of each WhatsApp number (9 December 2026; per number since 10 December 2026).
//
// A realm's managers are its admins under the owner: the Super Admin's admins at
// home, an Outsider's Sub-Admins ("Managers") in theirs. Each WhatsApp number of the
// realm has one prime manager, who is given every new customer chat on that number
// (server.js, primeAssign). Until the owner chooses, it is the oldest manager who is
// not banned and is allotted that number (admin_numbers), so the first manager ever
// given a number is its prime manager from the start, and the next oldest when that
// one is gone. A number no manager is allotted has none. Only the owner sees who it
// is and moves the title (server.js routes).
//
// Moving the title of one number moves the customers the previous prime manager holds
// on that number (their own grant, campaigns.js adminGrant) to the new one, with each
// client's progress (stage, campaign, project), and allots the number to the new one
// if it was not, so every moved customer can be opened. Customers on other numbers stay
// where they are. One transaction: nothing is left half moved.
const fail=(status,message)=>Object.assign(Error(message),{status});

// superUser: the Super Admin's username, who is the owner at home and never a manager.
// version(): changes whenever accounts change (accounts.js version), so a deleted,
// banned or demoted manager is never used from the cache.
export function primeManagers(db,{superUser,version=()=>0,now=()=>new Date().toISOString(),onChanged}={}){
  // The managers of a realm who may be prime, oldest first. With a session: only those
  // allotted that number (they can open it).
  const managers=(s,realm,session)=>s.all(`SELECT u.ID AS id,u.USER_NAME AS username,u.NAME AS name FROM users u
    WHERE u.REALM=? AND u.IS_ADMIN=1 AND u.ID<>u.REALM AND u.USER_NAME<>? AND COALESCE(u.BAN_LOGIN,0)=0`+
    (session===undefined?'':' AND EXISTS(SELECT 1 FROM admin_numbers a WHERE a.user_id=u.ID AND a.session=?)')+' ORDER BY u.ID',
    session===undefined?[realm,superUser]:[realm,superUser,session]);
  async function currentIn(s,realm,session){
    const list=await managers(s,realm,session);
    const chosen=(await s.get('SELECT user_id FROM prime_managers WHERE realm=? AND session=?',[realm,session]))?.user_id;
    const prime=list.find(row=>row.id===chosen)??list[0]??null;
    return prime && {...prime,chosen:prime.id===chosen};
  }
  // Read on every incoming message of a new customer: cached until something changes
  // (accounts, numbers allotted, or a title), and at most a minute.
  const cache=new Map(),TTL=60000;
  let stamp=0;
  const touch=()=>{stamp++;cache.clear();};
  async function current(realm,session){
    const key=realm+'|'+session,mark=stamp+'|'+version(),hit=cache.get(key);
    if(hit && hit.mark===mark && Date.now()-hit.at<TTL)return hit.prime;
    const prime=await db.use(s=>currentIn(s,realm,session));
    if(mark===stamp+'|'+version()){cache.set(key,{prime,mark,at:Date.now()});if(cache.size>5000)cache.delete(cache.keys().next().value);}
    return prime;
  }
  return {
    current,
    // The prime manager of each of these numbers of the realm: [{session, prime|null}].
    list:(realm,sessions)=>db.use(async s=>{
      const out=[];
      for(const session of sessions)out.push({session,prime:await currentIn(s,realm,session)});
      return out;
    }),
    // Accounts or numbers changed somewhere: read the prime managers again.
    touch,
    // The owner gives the title of one number to a manager of the realm. Resolves to
    // {session, prime, previous, moved (customers), allotted (the number was newly allotted)}.
    set:(realm,session,userId,actor)=>db.transaction(async s=>{
      const next=(await managers(s,realm)).find(row=>row.id===userId);
      if(!next)throw fail(422,'Choose a manager of this account who is not banned.');
      const previous=await currentIn(s,realm,session);
      await s.run(`INSERT INTO prime_managers(realm,session,user_id,set_by,set_at) VALUES(?,?,?,?,?)
        ON CONFLICT(realm,session) DO UPDATE SET user_id=excluded.user_id,set_by=excluded.set_by,set_at=excluded.set_at`,[realm,session,userId,actor,now()]);
      // The number is theirs to open (the route checked it belongs to the realm).
      const allotted=(await s.run('INSERT OR IGNORE INTO admin_numbers(user_id,session,allotted_at) VALUES(?,?,?)',[userId,session,now()])).changes>0;
      if(!previous || previous.id===userId)return {session,prime:{...next,chosen:true},previous:null,moved:0,allotted};
      // Their customers on this number: the row itself moves, so its stage, campaign and
      // project go with it. A customer the new one already holds stays theirs, and the
      // duplicate row goes with nothing filed for later.
      let moved=0;
      for(const grant of await s.all('SELECT ID AS id,campaign_phone AS phone FROM campaign_grants WHERE user_id=? AND session=?',[previous.id,session])){
        if(!(await s.get('SELECT 1 FROM campaign_contacts WHERE grant_id=? LIMIT 1',[grant.id])))continue;
        const target=(await s.get('SELECT ID FROM campaign_grants WHERE session=? AND campaign_phone=? AND user_id=?',[session,grant.phone,userId]))?.ID
          ?? (await s.run('INSERT INTO campaign_grants(session,campaign_phone,user_id,assigned_at,assigned_by) VALUES(?,?,?,?,?)',[session,grant.phone,userId,now(),actor])).id;
        moved+=(await s.run(`UPDATE OR IGNORE campaign_contacts SET grant_id=?,assigned_at=?,assigned_by=? WHERE grant_id=?`,[target,now(),actor,grant.id])).changes;
        const left=(await s.all('SELECT phone_number FROM campaign_contacts WHERE grant_id=?',[grant.id])).map(row=>row.phone_number);
        if(left.length){
          await s.run('DELETE FROM campaign_contacts WHERE grant_id=?',[grant.id]);
          // Still held (by the new prime manager): nothing to take back later.
          await s.run(`DELETE FROM crm_progress WHERE session=? AND campaign_phone=? AND phone_number IN (${left.map(()=>'?').join(',')})`,[session,grant.phone,...left]);
        }
      }
      return {session,prime:{...next,chosen:true},previous,moved,allotted};
    }).then(async result=>{touch();await onChanged?.(result);return result;},error=>{touch();throw error;})
  };
}
