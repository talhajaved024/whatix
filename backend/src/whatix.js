import {chmod,readFile,readdir} from 'node:fs/promises';
import {basename,join,dirname} from 'node:path';
import {hkdfSync} from 'node:crypto';
import ExcelJS from 'exceljs';
import {connectDatabase,messageStoreSchema,subscriptionSchema,ownRealmSchema,chatReadSchema,userLimitSchema,renewalRequestSchema,receiptSchema,primeQuickMediaSchema,quickMediaFilesSchema,primePerNumberSchema,externalApiSchema,schema,campaignSchema,auditSchema,indexSchema,labelScopeSchema,receivedBySchema,passwordChangeSchema,realmSchema,adminNumberSchema,crmSchema,crmCampaignSchema,crmProgressSchema,taskSchema,impersonationSchema,crmProjectSchema,reminderSharingSchema,crmAssignmentSchema,SCHEMA_VERSION} from './sqlite.js';
import {hashPassword,passwordCipher,verifierPattern} from './accounts.js';

async function optional(action){
  try{return await action();}catch(err){if(err.code==='ENOENT')return null;throw err;}
}
async function workbook(path){
  const bytes=await optional(()=>readFile(path));
  if(!bytes)return null;
  const book=new ExcelJS.Workbook();
  await book.xlsx.load(bytes);
  return book;
}
function rows(sheet,headers){
  if(!sheet||headers.some((name,i)=>sheet.getRow(1).getCell(i+1).value!==name))
    throw Error('Invalid legacy columns in '+(sheet?.name || 'missing worksheet'));
  return sheet.getSheetValues().slice(2).filter(Boolean).map(row=>row.slice(1));
}
async function sequence(s,book,sheet,table){
  const last=book.getWorksheet(sheet)?.getCell('B1').value;
  if(!Number.isSafeInteger(last)||last<0)throw Error('Invalid legacy ID sequence for '+table);
  const info=await s.get('SELECT seq FROM sqlite_sequence WHERE name=?',[table]);
  if(!info)await s.run('INSERT INTO sqlite_sequence(name,seq) VALUES(?,?)',[table,last]);
  else if(last>info.seq)await s.run('UPDATE sqlite_sequence SET seq=? WHERE name=?',[last,table]);
}
async function importAccounts(s,options,cipher){
  const {usersPath,admin,bootstrapPassword,legacyJson}=options;
  const book=await workbook(usersPath),sheet=book?.getWorksheet('Users');
  if(!book || sheet?.getCell('A1').value==='username'){
    if(!bootstrapPassword)throw Error('ADMIN_PASSWORD required to initialize the super user');
    const initial=[[admin,await hashPassword(bootstrapPassword)]];
    if(book)initial.push(...rows(sheet,['username','passwordHash']));
    else for(const user of JSON.parse(legacyJson||'[]'))initial.push([user.username,await hashPassword(user.password)]);
    for(const [i,[name,hash]] of initial.entries()){
      if(!verifierPattern.test(hash))throw Error('Invalid legacy password verifier');
      await s.run('INSERT INTO users VALUES(?,?,?,?,0,NULL,NULL,NULL,?)',[i+1,name,name,cipher.seal(hash,i+1,name),+(i===0)]);
    }
    return;
  }
  const old=passwordCipher(await readFile(usersPath+'.key'));
  for(const [id,name,user,password,ban,date,ip,phone,isAdmin] of rows(sheet,
    ['ID','NAME','USER_NAME','PASSWORD','BAN_LOGIN','DATE_CREATED','USER_IP','PHONE_NUMBER','IS_ADMIN'])){
    const encrypted=cipher.seal(old.open(password,id,user),id,user);
    await s.run('INSERT INTO users VALUES(?,?,?,?,?,?,?,?,?)',[id,name,user,encrypted,+ban,date?new Date(date).toISOString():null,ip,phone,+isAdmin]);
  }
  await sequence(s,book,'AccountSequence','users');
}
async function importWorkbooks(s,options,cipher){
  await importAccounts(s,options,cipher);
  const assignments=await workbook(options.assignedPath);
  if(assignments){
    for(const [id,phone,user] of rows(assignments.getWorksheet('AssignedNumbers'),['ID','phone_number','user_name']))
      await s.run('INSERT INTO assigned_numbers VALUES(?,?,?)',[id,phone,user]);
    await sequence(s,assignments,'AssignmentSequence','assigned_numbers');
  }
  const requirements=await workbook(join(dirname(options.usersPath),'offline requirements.xlsx'));
  if(!requirements)return;
  const sheet=requirements.getWorksheet('Requirements');
  if(sheet?.getCell('F1').value && sheet.getCell('F1').value!=='assigned_user')throw Error('Invalid requirement assignment header');
  for(const [id,name,phone,query,date,assigned] of rows(sheet,['ID','NAME','PHONE','QUERY','DATE_RECIEVED'])){
    const ids=JSON.parse(assigned||'[]');
    if(!Array.isArray(ids)||!ids.every(n=>Number.isSafeInteger(n)&&n>0))throw Error('Invalid requirement assignees');
    await s.run('INSERT INTO "offline requirements" VALUES(?,?,?,?,?,?)',[id,name,phone,query,new Date(date).toISOString().slice(0,10),JSON.stringify(ids)]);
  }
  const context=requirements.getWorksheet('IntakeContext');
  if(context)for(const [id,keys,history,version,phone] of rows(context,['ID','SENDER_KEYS','CUSTOMER_CONTEXT','VERSION'])){
    if(!Array.isArray(JSON.parse(keys))||!Array.isArray(JSON.parse(history)))throw Error('Invalid intake context');
    await s.run('INSERT INTO intake_context VALUES(?,?,?,?,?)',[id,keys,history,version,phone]);
  }
}
async function importRecords(s,dir){
  const list=async path=>await optional(()=>readdir(path)) || [];
  async function copy(namespace,key,path){
    const value=await readFile(path,'utf8');
    JSON.parse(value);
    await s.run('INSERT INTO app_records VALUES(?,?,?)',[namespace,key,value]);
  }
  for(const name of await list(dir)){
    const label=/^label-changes-([a-f0-9]{64})\.json$/.exec(name);
    const chat=/^personal-chats-([a-f0-9]{64})-(\d+)\.json$/.exec(name);
    if(label)await copy('labels:'+label[1],'state',join(dir,name));
    if(chat)await copy('personal:'+chat[1],chat[2],join(dir,name));
  }
  const sent=join(dir,'sent-messages');
  for(const name of await list(sent))if(/^[a-f0-9]{64}\.json$/.test(name))await copy('sent',name.slice(0,-5),join(sent,name));
  const markers=join(dir,'away-replies');
  for(const day of await list(markers))if(/^\d{4}-\d{2}-\d{2}$/.test(day)){
    for(const hash of await list(join(markers,day)))if(/^[a-f0-9]{64}$/.test(hash))
      await s.run('INSERT INTO away_replies VALUES(?,?)',[day,hash]);
  }
  const queue=join(dir,'broadcasts');
  for(const session of await list(queue))if(/^[a-f0-9]{64}$/.test(session)){
    for(const name of await list(join(queue,session)))if(/\.(json|payload)$/.test(name))
      await copy('broadcasts:'+session,name,join(queue,session,name));
  }
}
// Campaign grants saved by the first campaign build lived as JSON in
// app_records. Grants for deleted users and invalid values are dropped.
async function importCampaignRecords(s){
  const rows=await s.all("SELECT value FROM app_records WHERE namespace='campaign-grants:v1'");
  for(const {value} of rows){
    let grant;try{grant=JSON.parse(value);}catch{continue;}
    const {name,phone,userId}=grant||{};
    if(typeof name!=='string' || !/^[1-9]\d{0,14}$/.test(String(phone)) || !Number.isSafeInteger(userId))continue;
    if(!await s.get('SELECT 1 FROM users WHERE ID=?',[userId]))continue;
    await s.run('INSERT OR IGNORE INTO campaign_grants(session,campaign_phone,user_id) VALUES(?,?,?)',[name,String(phone),userId]);
    const {ID:id}=await s.get('SELECT ID FROM campaign_grants WHERE session=? AND campaign_phone=? AND user_id=?',[name,String(phone),userId]);
    for(const label of Array.isArray(grant.labels)?grant.labels:[])
      if(typeof label==='string')await s.run('INSERT OR IGNORE INTO campaign_grant_labels VALUES(?,?)',[id,label]);
    for(const contact of Array.isArray(grant.contacts)?grant.contacts:[])
      if(Number.isSafeInteger(contact?.phoneNumber) && contact.phoneNumber>0 && contact.phoneNumber<=999999999999999)
        await s.run('INSERT OR IGNORE INTO campaign_contacts(grant_id,phone_number) VALUES(?,?)',[id,contact.phoneNumber]);
  }
  await s.run("DELETE FROM app_records WHERE namespace='campaign-grants:v1'");
}
export async function openWhatix(options){
  const db=await connectDatabase(options.path);
  try{
    // Schema upgrades are one-way, so an existing database is copied first:
    // restoring that copy (with the previous release) undoes the upgrade.
    const {user_version:current}=await db.use(s=>s.get('PRAGMA user_version'));
    if(current>0 && current<SCHEMA_VERSION && options.path!==':memory:'){
      const copy=options.path+'.pre-v'+SCHEMA_VERSION+'-'+new Date().toISOString().replace(/[:.]/g,'-')+'.bak';
      await db.use(s=>s.exec("VACUUM INTO '"+copy.replaceAll("'","''")+"'"));
      await chmod(copy,0o600).catch(()=>{});
      console.log('Database backed up before upgrade to '+basename(copy));
    }
    const cipher=passwordCipher(Buffer.from(hkdfSync('sha256',options.secret,'whatix','account verifiers v1',32)));
    await db.transaction(async s=>{
      const {user_version:version}=await s.get('PRAGMA user_version');
      if(version>SCHEMA_VERSION)throw Error('Unsupported Whatix database schema');
      if(version===0){
        await s.exec(schema);
        await importWorkbooks(s,options,cipher);
        await importRecords(s,dirname(options.usersPath));
      }
      // Each step runs once, inside this startup transaction.
      if(version<2){
        await s.exec(campaignSchema);
        await importCampaignRecords(s);
      }
      if(version<3)await s.exec(auditSchema);
      if(version<4)await s.exec(indexSchema);
      if(version<5)await s.exec(labelScopeSchema);
      if(version<6)await s.exec(receivedBySchema);
      if(version<7)await s.exec(passwordChangeSchema);
      if(version<8)await s.exec(realmSchema);
      if(version<9)await s.exec(adminNumberSchema);
      if(version<10)await s.exec(crmSchema);
      if(version<11)await s.exec(crmCampaignSchema);
      if(version<12)await s.exec(crmProgressSchema);
      if(version<13)await s.exec(taskSchema);
      if(version<14)await s.exec(impersonationSchema);
      if(version<15)await s.exec(crmProjectSchema);
      if(version<16)await s.exec(reminderSharingSchema);
      if(version<17)await s.exec(crmAssignmentSchema);
      if(version<18)await s.exec(messageStoreSchema);
      if(version<19)await s.exec(subscriptionSchema);
      if(version<20)await s.exec(ownRealmSchema);
      if(version<21)await s.exec(chatReadSchema);
      if(version<22)await s.exec(userLimitSchema);
      if(version<23)await s.exec(renewalRequestSchema);
      if(version<24)await s.exec(receiptSchema);
      if(version<25)await s.exec(primeQuickMediaSchema);
      if(version<26)await s.exec(quickMediaFilesSchema);
      if(version<27)await s.exec(primePerNumberSchema);
      if(version<28)await s.exec(externalApiSchema);
      if(version!==SCHEMA_VERSION)await s.exec('PRAGMA user_version='+SCHEMA_VERSION);
      const account=await s.get('SELECT ID,USER_NAME,PASSWORD FROM users WHERE USER_NAME=? AND IS_ADMIN=1',[options.admin]);
      if(!account)throw Error('Configured super user missing from Whatix database');
      cipher.open(account.PASSWORD,account.ID,account.USER_NAME);
    });
    return {db,cipher};
  }catch(err){await db.close();throw err;}
}
