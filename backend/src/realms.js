// Realms keep an Outsider apart from the Super Admin's own organisation.
//
// The Super Admin can register an Outsider: an admin who gets WhatsApp numbers
// of their own and creates their own users and Sub-Admins. Everything an
// Outsider and their people see is limited to that realm, and nobody in the
// Super Admin's own organisation (realm HOME) sees into it:
//   - an account's realm is users.REALM: HOME, or the ID of the Outsider who
//     owns the realm (the Outsider's own row carries its own ID);
//   - a WhatsApp number's realm is its row in realm_numbers; a WAHA session
//     without a row belongs to HOME. The main number is always HOME.
//
// Inside a realm, its owner (the Super Admin for HOME, the Outsider otherwise)
// holds every number of the realm. Any other admin opens only the numbers the
// owner allotted to them (admin_numbers): a number never reaches an admin on
// its own, however it was added.
//
// The rows are few and read on every request, so they are held in memory and
// re-read after each write.
export const HOME=0;
const fail=(status,message)=>Object.assign(Error(message),{status});
const now=()=>new Date().toISOString();

// onMoved(): a number changed hands and assignments on it were removed, so
// caches of who holds which number must be dropped.
export async function realmStore(db,{onMoved}={}){
  let owner=new Map();  // session -> realm
  let admins=new Map(); // admin's user ID -> Set of sessions allotted to them
  async function refresh(){
    const [numbers,allotted]=await db.use(async s=>[await s.all('SELECT session,realm FROM realm_numbers'),await s.all('SELECT user_id,session FROM admin_numbers')]);
    owner=new Map(numbers.map(row=>[row.session,row.realm]));
    const next=new Map();
    for(const row of allotted){
      if(!next.has(row.user_id))next.set(row.user_id,new Set());
      next.get(row.user_id).add(row.session);
    }
    admins=next;
  }
  await refresh();
  // Nobody outside `realm` keeps anything on this number.
  async function clearOthers(s,session,realm){
    await s.run('DELETE FROM campaign_grants WHERE session=? AND user_id IN (SELECT ID FROM users WHERE REALM<>?)',[session,realm]);
    await s.run('DELETE FROM admin_numbers WHERE session=? AND user_id IN (SELECT ID FROM users WHERE REALM<>?)',[session,realm]);
    // The prime manager chosen for this number in another realm (prime-managers.js).
    await s.run('DELETE FROM prime_managers WHERE session=? AND realm<>?',[session,realm]);
  }
  // Inside a transaction: give `session` to the Outsider `realm`.
  async function allotIn(s,session,realm){
    const held=await s.get('SELECT realm FROM realm_numbers WHERE session=?',[session]);
    if(held && held.realm!==realm)throw fail(409,'That WhatsApp number is already allotted to another Outsider.');
    if(!await s.get('SELECT 1 FROM users WHERE ID=? AND REALM=ID AND IS_ADMIN=1',[realm]))throw fail(422,'WhatsApp numbers can only be allotted to an Outsider.');
    if(!held)await s.run('INSERT INTO realm_numbers(session,realm,allotted_at) VALUES(?,?,?)',[session,realm,now()]);
    await clearOthers(s,session,realm);
    // Newly theirs: the client progress the previous realm left on it does not follow.
    if(!held){
      await s.run('DELETE FROM crm_progress WHERE session=?',[session]);
      await s.run('DELETE FROM crm_followups WHERE session=?',[session]);
    }
  }
  // Inside a transaction: the number goes back to HOME, and the realm's people lose it.
  async function releaseIn(s,session){
    await s.run('DELETE FROM realm_numbers WHERE session=?',[session]);
    await clearOthers(s,session,HOME);
    await s.run('DELETE FROM crm_progress WHERE session=?',[session]);
    await s.run('DELETE FROM crm_followups WHERE session=?',[session]);
  }
  // Inside a transaction: the numbers one admin may open become exactly `sessions`.
  // Each must belong to the admin's own realm.
  async function authorizeIn(s,userId,sessions){
    const user=await s.get('SELECT REALM,IS_ADMIN FROM users WHERE ID=?',[userId]);
    if(!user || !user.IS_ADMIN || user.REALM===userId)throw fail(422,'WhatsApp numbers are allotted this way to admins only.');
    for(const session of sessions){
      const held=(await s.get('SELECT realm FROM realm_numbers WHERE session=?',[session]))?.realm??HOME;
      if(held!==user.REALM)throw fail(422,'That WhatsApp number cannot be allotted to this admin.');
    }
    await s.run('DELETE FROM admin_numbers WHERE user_id=?',[userId]);
    for(const session of sessions)await s.run('INSERT INTO admin_numbers(user_id,session,allotted_at) VALUES(?,?,?)',[userId,session,now()]);
  }
  const moved=async result=>{await refresh();onMoved?.();return result;};
  const failed=async error=>{await refresh();throw error;};
  return {
    // The realm a WhatsApp number (WAHA session) belongs to.
    of:session=>owner.get(session)??HOME,
    // The numbers allotted to one Outsider.
    sessions:realm=>[...owner].filter(([,held])=>held===realm).map(([session])=>session),
    // Every number allotted to an Outsider: session -> realm.
    allotted:()=>new Map(owner),
    // Whether the owner of the realm allotted this number to this admin.
    authorized:(userId,session)=>admins.get(userId)?.has(session)??false,
    // The numbers allotted to one admin.
    adminSessions:userId=>[...(admins.get(userId)??[])],
    refresh,
    allotIn,
    authorizeIn,
    // Replace the numbers of one Outsider with `sessions`. Resolves to the sessions taken away.
    set:(realm,sessions)=>db.transaction(async s=>{
      const current=(await s.all('SELECT session FROM realm_numbers WHERE realm=?',[realm])).map(row=>row.session);
      const released=current.filter(session=>!sessions.includes(session));
      for(const session of released)await releaseIn(s,session);
      for(const session of sessions)await allotIn(s,session,realm);
      return released;
    }).then(moved,failed),
    // Replace the numbers one admin may open.
    setAdmin:(userId,sessions)=>db.transaction(s=>authorizeIn(s,userId,sessions)).then(moved,failed),
    // First start after admins became limited to allotted numbers: each admin keeps the
    // numbers of their realm that exist now. Later numbers must be allotted to them.
    seedAdmins:sessions=>db.transaction(async s=>{
      for(const admin of await s.all('SELECT ID,REALM FROM users WHERE IS_ADMIN=1 AND REALM<>ID'))
        for(const session of sessions){
          const held=(await s.get('SELECT realm FROM realm_numbers WHERE session=?',[session]))?.realm??HOME;
          if(held===admin.REALM)await s.run('INSERT OR IGNORE INTO admin_numbers(user_id,session,allotted_at) VALUES(?,?,?)',[admin.ID,session,now()]);
        }
    }).then(moved,failed),
    // The WAHA session was deleted: it is nobody's any more.
    forget:session=>db.transaction(async s=>{
      await s.run('DELETE FROM realm_numbers WHERE session=?',[session]);
      await s.run('DELETE FROM admin_numbers WHERE session=?',[session]);
      await s.run('DELETE FROM prime_managers WHERE session=?',[session]);
    }).then(moved,failed)
  };
}
