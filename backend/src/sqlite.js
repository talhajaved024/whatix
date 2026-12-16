import sqlite3 from 'sqlite3';
import {mkdir,open} from 'node:fs/promises';
import {dirname} from 'node:path';

export async function connectDatabase(path){
  if(path!==':memory:'){
    await mkdir(dirname(path),{recursive:true});
    const handle=await open(path,'a',0o600);
    await handle.close();
  }
  const db=await new Promise((resolve,reject)=>{
    const conn=new sqlite3.Database(path,err=>err?reject(err):resolve(conn));
  });
  db.configure('busyTimeout',15000);
  const sql={
    exec:text=>new Promise((resolve,reject)=>db.exec(text,err=>err?reject(err):resolve())),
    run:(text,params=[])=>new Promise((resolve,reject)=>db.run(text,params,function(err){
      if(err)reject(err);else resolve({id:this.lastID,changes:this.changes});
    })),
    get:(text,params=[])=>new Promise((resolve,reject)=>db.get(text,params,(err,row)=>err?reject(err):resolve(row))),
    all:(text,params=[])=>new Promise((resolve,reject)=>db.all(text,params,(err,rows)=>err?reject(err):resolve(rows)))
  };
  await sql.exec('PRAGMA foreign_keys=ON');
  // Write-ahead logging: a commit appends to the -wal file instead of syncing the
  // whole journal, and readers never wait for a writer. NORMAL sync is safe with
  // WAL (a power cut can lose the last commits, never corrupt the file). The load
  // test (load/run.mjs) showed commits as the costliest database work under load.
  // The nightly backup (VACUUM INTO) copies a WAL database consistently.
  if(path!==':memory:')await sql.exec('PRAGMA journal_mode=WAL;PRAGMA synchronous=NORMAL');
  let pending=Promise.resolve();
  function use(fn){
    const next=pending.then(()=>fn(sql));
    pending=next.catch(()=>{});
    return next;
  }
  return {use,transaction:fn=>use(async s=>{
    await s.exec('BEGIN IMMEDIATE');
    try{const result=await fn(s);await s.exec('COMMIT');return result;}
    catch(err){await s.exec('ROLLBACK');throw err;}
  }),close:()=>use(()=>new Promise((resolve,reject)=>db.close(err=>err?reject(err):resolve())))};
}

export const schema=`
CREATE TABLE users(ID INTEGER PRIMARY KEY AUTOINCREMENT, NAME TEXT NOT NULL, USER_NAME TEXT NOT NULL UNIQUE,
 PASSWORD TEXT NOT NULL, BAN_LOGIN INTEGER NOT NULL CHECK(BAN_LOGIN IN (0,1)), DATE_CREATED TEXT, USER_IP TEXT,
 PHONE_NUMBER INTEGER, IS_ADMIN INTEGER NOT NULL CHECK(IS_ADMIN IN (0,1)));
CREATE TABLE assigned_numbers(ID INTEGER PRIMARY KEY AUTOINCREMENT,phone_number INTEGER NOT NULL,
 user_name TEXT NOT NULL REFERENCES users(USER_NAME) ON UPDATE CASCADE ON DELETE CASCADE, UNIQUE(phone_number,user_name));
CREATE TABLE "offline requirements"(ID INTEGER PRIMARY KEY AUTOINCREMENT, NAME TEXT NOT NULL, PHONE INTEGER NOT NULL,
 QUERY TEXT NOT NULL, DATE_RECIEVED TEXT NOT NULL, assigned_user TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(assigned_user)));
CREATE TABLE intake_context(ID INTEGER PRIMARY KEY REFERENCES "offline requirements"(ID) ON DELETE CASCADE,
 sender_keys TEXT NOT NULL,customer_context TEXT NOT NULL,version INTEGER NOT NULL,original_chat_phone INTEGER);
CREATE TABLE app_records(namespace TEXT NOT NULL,record_key TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(namespace,record_key));
CREATE TABLE away_replies(day TEXT NOT NULL,event_hash TEXT NOT NULL,PRIMARY KEY(day,event_hash));
`;

// Schema version 2: campaigns. A grant lets one regular user work in one
// campaign number (a WAHA session paired to campaign_phone). Grants never move
// to another phone: when the session is paired to a different one, or deleted,
// its grants are erased (number-retirement.js).
export const campaignSchema=`
CREATE TABLE campaign_grants(ID INTEGER PRIMARY KEY AUTOINCREMENT,session TEXT NOT NULL,
 campaign_phone TEXT NOT NULL CHECK(campaign_phone GLOB '[1-9]*' AND length(campaign_phone)<=15),
 user_id INTEGER NOT NULL REFERENCES users(ID) ON DELETE CASCADE,UNIQUE(session,campaign_phone,user_id));
CREATE INDEX campaign_grants_user ON campaign_grants(user_id);
CREATE TABLE campaign_grant_labels(grant_id INTEGER NOT NULL REFERENCES campaign_grants(ID) ON DELETE CASCADE,
 label_id TEXT NOT NULL,PRIMARY KEY(grant_id,label_id)) WITHOUT ROWID;
CREATE TABLE campaign_contacts(ID INTEGER PRIMARY KEY AUTOINCREMENT,
 grant_id INTEGER NOT NULL REFERENCES campaign_grants(ID) ON DELETE CASCADE,
 phone_number INTEGER NOT NULL CHECK(phone_number BETWEEN 1 AND 999999999999999),UNIQUE(grant_id,phone_number));
`;
// Schema version 3: who made each campaign assignment, and when (ISO time).
export const auditSchema=`
ALTER TABLE campaign_grants ADD COLUMN assigned_at TEXT;
ALTER TABLE campaign_grants ADD COLUMN assigned_by INTEGER REFERENCES users(ID) ON DELETE SET NULL;
ALTER TABLE campaign_contacts ADD COLUMN assigned_at TEXT;
ALTER TABLE campaign_contacts ADD COLUMN assigned_by INTEGER REFERENCES users(ID) ON DELETE SET NULL;
`;
// Schema version 4: indexes for paged grids (requirements by date received).
export const indexSchema=`
CREATE INDEX IF NOT EXISTS requirements_received ON "offline requirements"(DATE_RECIEVED,ID);
`;
// Schema version 5: a user sees every business label on a campaign number
// unless an admin limited them (labels_limited=1) to campaign_grant_labels.
// Grants that already listed labels stay limited to them.
export const labelScopeSchema=`
ALTER TABLE campaign_grants ADD COLUMN labels_limited INTEGER NOT NULL DEFAULT 0 CHECK(labels_limited IN (0,1));
UPDATE campaign_grants SET labels_limited=1 WHERE EXISTS(SELECT 1 FROM campaign_grant_labels l WHERE l.grant_id=campaign_grants.ID);
`;
// Schema version 6: which of our WhatsApp numbers received each offline
// requirement: the session (inbox) and its phone at the time. Rows without
// them (older ones, and the main-number AI intake) belong to the main number.
export const receivedBySchema=`
ALTER TABLE "offline requirements" ADD COLUMN RECEIVED_SESSION TEXT CHECK(RECEIVED_SESSION IS NULL OR (length(RECEIVED_SESSION) BETWEEN 1 AND 100 AND RECEIVED_SESSION NOT GLOB '*[^A-Za-z0-9_-]*'));
ALTER TABLE "offline requirements" ADD COLUMN RECEIVED_BY TEXT CHECK(RECEIVED_BY IS NULL OR (length(RECEIVED_BY) BETWEEN 7 AND 15 AND RECEIVED_BY GLOB '[1-9]*' AND RECEIVED_BY NOT GLOB '*[^0-9]*'));
CREATE INDEX IF NOT EXISTS requirements_received_session ON "offline requirements"(RECEIVED_SESSION);
`;
// Schema version 7: an account an admin created, or whose password an admin
// reset, must choose its own password at the next sign-in (the admin knows the
// one they typed). Existing accounts are not affected.
export const passwordChangeSchema=`
ALTER TABLE users ADD COLUMN MUST_CHANGE_PASSWORD INTEGER NOT NULL DEFAULT 0 CHECK(MUST_CHANGE_PASSWORD IN (0,1));
`;
// Schema version 8: realms. The Super Admin can register an Outsider: an admin
// with a separate set of users and WhatsApp numbers. users.REALM is 0 for the
// Super Admin's own organisation, otherwise the ID of the Outsider account that
// owns the realm (an Outsider's own row carries its own ID). realm_numbers
// lists the WAHA sessions allotted to a realm; a session without a row belongs
// to realm 0. Deleting the Outsider releases their numbers.
export const realmSchema=`
ALTER TABLE users ADD COLUMN REALM INTEGER NOT NULL DEFAULT 0 CHECK(REALM>=0);
CREATE INDEX users_realm ON users(REALM);
CREATE TABLE realm_numbers(session TEXT PRIMARY KEY CHECK(length(session) BETWEEN 1 AND 100 AND session NOT GLOB '*[^A-Za-z0-9_-]*'),
 realm INTEGER NOT NULL REFERENCES users(ID) ON DELETE CASCADE,allotted_at TEXT) WITHOUT ROWID;
CREATE INDEX realm_numbers_realm ON realm_numbers(realm);
`;
// Schema version 9: an admin opens only the WhatsApp numbers allotted to them
// (admin_numbers), by the Super Admin for his admins and by an Outsider for
// their Sub-Admins. The Super Admin and an Outsider need no rows: they hold
// every number of their own realm. Each requirement now records the realm it
// belongs to, so it stays with that realm whatever happens to the number.
export const adminNumberSchema=`
CREATE TABLE admin_numbers(user_id INTEGER NOT NULL REFERENCES users(ID) ON DELETE CASCADE,
 session TEXT NOT NULL CHECK(length(session) BETWEEN 1 AND 100 AND session NOT GLOB '*[^A-Za-z0-9_-]*'),
 allotted_at TEXT,PRIMARY KEY(user_id,session)) WITHOUT ROWID;
CREATE INDEX admin_numbers_session ON admin_numbers(session);
ALTER TABLE "offline requirements" ADD COLUMN REALM INTEGER NOT NULL DEFAULT 0 CHECK(REALM>=0);
UPDATE "offline requirements" SET REALM=(SELECT realm FROM realm_numbers WHERE session=RECEIVED_SESSION)
 WHERE RECEIVED_SESSION IN (SELECT session FROM realm_numbers);
CREATE INDEX requirements_realm ON "offline requirements"(REALM);
`;
// Schema version 10: client progress and reminders (crm.js). Each assigned
// customer carries a stage (new, interested, closed, waste) and when it last
// changed. reminders holds each user's own sticky notes for a date; a reminder
// about one of the user's clients records that client's WhatsApp number
// (session), so it is erased with the number.
export const crmSchema=`
ALTER TABLE campaign_contacts ADD COLUMN stage TEXT NOT NULL DEFAULT 'new' CHECK(stage IN ('new','interested','closed','waste'));
ALTER TABLE campaign_contacts ADD COLUMN stage_at TEXT;
CREATE TABLE reminders(ID INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id INTEGER NOT NULL REFERENCES users(ID) ON DELETE CASCADE,
 session TEXT,phone_number INTEGER,client_details TEXT NOT NULL DEFAULT '',
 action TEXT NOT NULL CHECK(action IN ('call','message','other')),note TEXT NOT NULL DEFAULT '',
 due_date TEXT NOT NULL,due_time TEXT,done INTEGER NOT NULL DEFAULT 0 CHECK(done IN (0,1)),
 seen INTEGER NOT NULL DEFAULT 0 CHECK(seen IN (0,1)),created_at TEXT NOT NULL);
CREATE INDEX reminders_user_due ON reminders(user_id,due_date);
CREATE INDEX reminders_session ON reminders(session);
`;
// Schema version 11: campaign codes (crm.js). Admins add codes for their realm
// on the Add Campaign tab; a client can be filed under one of them.
export const crmCampaignSchema=`
CREATE TABLE crm_campaigns(ID INTEGER PRIMARY KEY AUTOINCREMENT,realm INTEGER NOT NULL DEFAULT 0 CHECK(realm>=0),
 code TEXT NOT NULL COLLATE NOCASE CHECK(length(code) BETWEEN 1 AND 40),description TEXT NOT NULL DEFAULT '',
 created_by INTEGER REFERENCES users(ID) ON DELETE SET NULL,created_at TEXT NOT NULL,UNIQUE(realm,code));
ALTER TABLE campaign_contacts ADD COLUMN crm_campaign_id INTEGER REFERENCES crm_campaigns(ID) ON DELETE SET NULL;
CREATE INDEX campaign_contacts_crm_campaign ON campaign_contacts(crm_campaign_id);
`;
// Schema version 12: a client's progress outlives its assignment (crm.js).
// When a customer is unassigned, or the user loses the number, the stage and
// campaign code are kept in crm_progress under the WhatsApp number and the
// customer; the next assignment of that customer on that number takes them
// back. Triggers do it, so every way of removing an assignment is covered.
// The rows go only when the number itself leaves Whatix (campaigns.js retire).
const untouched=row=>`(${row}.stage='new' AND ${row}.stage_at IS NULL AND ${row}.crm_campaign_id IS NULL)`;
const savedAt=`strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
export const crmProgressSchema=`
CREATE TABLE crm_progress(session TEXT NOT NULL,campaign_phone TEXT NOT NULL,phone_number INTEGER NOT NULL,
 stage TEXT NOT NULL CHECK(stage IN ('new','interested','closed','waste')),stage_at TEXT,
 crm_campaign_id INTEGER REFERENCES crm_campaigns(ID) ON DELETE SET NULL,saved_at TEXT NOT NULL,
 PRIMARY KEY(session,campaign_phone,phone_number)) WITHOUT ROWID;
CREATE INDEX crm_progress_campaign ON crm_progress(crm_campaign_id);
CREATE TRIGGER crm_keep_contact BEFORE DELETE ON campaign_contacts WHEN NOT ${untouched('OLD')} BEGIN
 INSERT OR REPLACE INTO crm_progress(session,campaign_phone,phone_number,stage,stage_at,crm_campaign_id,saved_at)
  SELECT g.session,g.campaign_phone,OLD.phone_number,OLD.stage,OLD.stage_at,OLD.crm_campaign_id,${savedAt}
  FROM campaign_grants g WHERE g.ID=OLD.grant_id;
END;
CREATE TRIGGER crm_keep_grant BEFORE DELETE ON campaign_grants BEGIN
 INSERT OR REPLACE INTO crm_progress(session,campaign_phone,phone_number,stage,stage_at,crm_campaign_id,saved_at)
  SELECT OLD.session,OLD.campaign_phone,c.phone_number,c.stage,c.stage_at,c.crm_campaign_id,${savedAt}
  FROM campaign_contacts c WHERE c.grant_id=OLD.ID AND NOT ${untouched('c')};
END;
CREATE TRIGGER crm_restore_contact AFTER INSERT ON campaign_contacts BEGIN
 UPDATE campaign_contacts SET
  stage=(SELECT p.stage FROM crm_progress p JOIN campaign_grants g ON g.session=p.session AND g.campaign_phone=p.campaign_phone
   WHERE g.ID=NEW.grant_id AND p.phone_number=NEW.phone_number),
  stage_at=(SELECT p.stage_at FROM crm_progress p JOIN campaign_grants g ON g.session=p.session AND g.campaign_phone=p.campaign_phone
   WHERE g.ID=NEW.grant_id AND p.phone_number=NEW.phone_number),
  crm_campaign_id=(SELECT k.ID FROM crm_progress p JOIN campaign_grants g ON g.session=p.session AND g.campaign_phone=p.campaign_phone
   JOIN users u ON u.ID=g.user_id JOIN crm_campaigns k ON k.ID=p.crm_campaign_id AND k.realm=u.REALM
   WHERE g.ID=NEW.grant_id AND p.phone_number=NEW.phone_number)
  WHERE ID=NEW.ID AND ${untouched('NEW')} AND EXISTS(SELECT 1 FROM crm_progress p JOIN campaign_grants g
   ON g.session=p.session AND g.campaign_phone=p.campaign_phone WHERE g.ID=NEW.grant_id AND p.phone_number=NEW.phone_number);
 DELETE FROM crm_progress WHERE phone_number=NEW.phone_number
  AND session=(SELECT session FROM campaign_grants WHERE ID=NEW.grant_id)
  AND campaign_phone=(SELECT campaign_phone FROM campaign_grants WHERE ID=NEW.grant_id);
END;
`;
// Schema version 13: tasks (tasks.js). An admin gives a regular user of their
// realm a task; checklist is a JSON list of {id,text,done}; seen is whether the
// assignee has looked at it (the notification bell). task_comments is the
// thread under a task. A task goes with its assignee's account.
export const taskSchema=`
CREATE TABLE tasks(ID INTEGER PRIMARY KEY AUTOINCREMENT,realm INTEGER NOT NULL DEFAULT 0 CHECK(realm>=0),
 title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 200),description TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL DEFAULT 'todo' CHECK(status IN ('todo','in_progress','done')),
 priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('urgent','high','normal','low')),
 due_date TEXT,assignee_id INTEGER NOT NULL REFERENCES users(ID) ON DELETE CASCADE,
 created_by INTEGER REFERENCES users(ID) ON DELETE SET NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,done_at TEXT,
 checklist TEXT NOT NULL DEFAULT '[]',seen INTEGER NOT NULL DEFAULT 0 CHECK(seen IN (0,1)));
CREATE INDEX tasks_assignee ON tasks(assignee_id);
CREATE INDEX tasks_realm ON tasks(realm);
CREATE TABLE task_comments(ID INTEGER PRIMARY KEY AUTOINCREMENT,task_id INTEGER NOT NULL REFERENCES tasks(ID) ON DELETE CASCADE,
 user_id INTEGER REFERENCES users(ID) ON DELETE SET NULL,body TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE INDEX task_comments_task ON task_comments(task_id);
`;
// Schema version 14: the impersonation audit log (impersonation.js). Every time
// the Super Admin opens an account as that user, one row records who did it, who
// was impersonated, that account's realm at the time, the address it came from,
// and when it began and ended. Names are kept as text so the record survives the
// deletion of either account (the ID columns then fall to NULL). The log is
// append-only from the app: there is no route that edits or removes a row.
export const impersonationSchema=`
CREATE TABLE impersonation_log(ID INTEGER PRIMARY KEY AUTOINCREMENT,
 actor_id INTEGER REFERENCES users(ID) ON DELETE SET NULL,actor_name TEXT NOT NULL,
 target_id INTEGER REFERENCES users(ID) ON DELETE SET NULL,target_name TEXT NOT NULL,
 target_realm INTEGER NOT NULL DEFAULT 0,ip TEXT,started_at TEXT NOT NULL,ended_at TEXT);
CREATE INDEX impersonation_log_started ON impersonation_log(started_at,ID);
`;
// Schema version 15: projects, reminder tags and follow-ups (crm.js).
// - crm_projects: like campaign codes, a list admins keep for their realm (the
//   Add Project tab). A client can be filed under one project (crm_project_id),
//   and the project outlives the assignment like the stage and campaign do, so
//   crm_progress keeps it and the three progress triggers are rebuilt with it.
// - reminders carry the project and campaign they belong to.
// - crm_followups: each follow-up made with a client, kept under our WhatsApp
//   number (session and the phone it is paired to) and the customer, so it goes
//   when that number leaves Whatix, like everything else kept per number.
const untouchedV15=row=>`(${row}.stage='new' AND ${row}.stage_at IS NULL AND ${row}.crm_campaign_id IS NULL AND ${row}.crm_project_id IS NULL)`;
export const crmProjectSchema=`
CREATE TABLE crm_projects(ID INTEGER PRIMARY KEY AUTOINCREMENT,realm INTEGER NOT NULL DEFAULT 0 CHECK(realm>=0),
 name TEXT NOT NULL COLLATE NOCASE CHECK(length(name) BETWEEN 1 AND 60),description TEXT NOT NULL DEFAULT '',
 created_by INTEGER REFERENCES users(ID) ON DELETE SET NULL,created_at TEXT NOT NULL,UNIQUE(realm,name));
ALTER TABLE campaign_contacts ADD COLUMN crm_project_id INTEGER REFERENCES crm_projects(ID) ON DELETE SET NULL;
CREATE INDEX campaign_contacts_crm_project ON campaign_contacts(crm_project_id);
ALTER TABLE crm_progress ADD COLUMN crm_project_id INTEGER REFERENCES crm_projects(ID) ON DELETE SET NULL;
CREATE INDEX crm_progress_project ON crm_progress(crm_project_id);
ALTER TABLE reminders ADD COLUMN project_id INTEGER REFERENCES crm_projects(ID) ON DELETE SET NULL;
ALTER TABLE reminders ADD COLUMN campaign_id INTEGER REFERENCES crm_campaigns(ID) ON DELETE SET NULL;
CREATE INDEX reminders_project ON reminders(project_id);
CREATE INDEX reminders_campaign ON reminders(campaign_id);
CREATE TABLE crm_followups(ID INTEGER PRIMARY KEY AUTOINCREMENT,realm INTEGER NOT NULL DEFAULT 0 CHECK(realm>=0),
 session TEXT NOT NULL,campaign_phone TEXT NOT NULL,phone_number INTEGER NOT NULL,
 user_id INTEGER REFERENCES users(ID) ON DELETE SET NULL,
 action TEXT NOT NULL CHECK(action IN ('call','message','meeting','other')),note TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL);
CREATE INDEX crm_followups_client ON crm_followups(session,campaign_phone,phone_number);
CREATE INDEX crm_followups_user ON crm_followups(user_id);
CREATE INDEX crm_followups_realm ON crm_followups(realm);
DROP TRIGGER crm_keep_contact;
DROP TRIGGER crm_keep_grant;
DROP TRIGGER crm_restore_contact;
CREATE TRIGGER crm_keep_contact BEFORE DELETE ON campaign_contacts WHEN NOT ${untouchedV15('OLD')} BEGIN
 INSERT OR REPLACE INTO crm_progress(session,campaign_phone,phone_number,stage,stage_at,crm_campaign_id,crm_project_id,saved_at)
  SELECT g.session,g.campaign_phone,OLD.phone_number,OLD.stage,OLD.stage_at,OLD.crm_campaign_id,OLD.crm_project_id,${savedAt}
  FROM campaign_grants g WHERE g.ID=OLD.grant_id;
END;
CREATE TRIGGER crm_keep_grant BEFORE DELETE ON campaign_grants BEGIN
 INSERT OR REPLACE INTO crm_progress(session,campaign_phone,phone_number,stage,stage_at,crm_campaign_id,crm_project_id,saved_at)
  SELECT OLD.session,OLD.campaign_phone,c.phone_number,c.stage,c.stage_at,c.crm_campaign_id,c.crm_project_id,${savedAt}
  FROM campaign_contacts c WHERE c.grant_id=OLD.ID AND NOT ${untouchedV15('c')};
END;
CREATE TRIGGER crm_restore_contact AFTER INSERT ON campaign_contacts BEGIN
 UPDATE campaign_contacts SET
  stage=(SELECT p.stage FROM crm_progress p JOIN campaign_grants g ON g.session=p.session AND g.campaign_phone=p.campaign_phone
   WHERE g.ID=NEW.grant_id AND p.phone_number=NEW.phone_number),
  stage_at=(SELECT p.stage_at FROM crm_progress p JOIN campaign_grants g ON g.session=p.session AND g.campaign_phone=p.campaign_phone
   WHERE g.ID=NEW.grant_id AND p.phone_number=NEW.phone_number),
  crm_campaign_id=(SELECT k.ID FROM crm_progress p JOIN campaign_grants g ON g.session=p.session AND g.campaign_phone=p.campaign_phone
   JOIN users u ON u.ID=g.user_id JOIN crm_campaigns k ON k.ID=p.crm_campaign_id AND k.realm=u.REALM
   WHERE g.ID=NEW.grant_id AND p.phone_number=NEW.phone_number),
  crm_project_id=(SELECT q.ID FROM crm_progress p JOIN campaign_grants g ON g.session=p.session AND g.campaign_phone=p.campaign_phone
   JOIN users u ON u.ID=g.user_id JOIN crm_projects q ON q.ID=p.crm_project_id AND q.realm=u.REALM
   WHERE g.ID=NEW.grant_id AND p.phone_number=NEW.phone_number)
  WHERE ID=NEW.ID AND ${untouchedV15('NEW')} AND EXISTS(SELECT 1 FROM crm_progress p JOIN campaign_grants g
   ON g.session=p.session AND g.campaign_phone=p.campaign_phone WHERE g.ID=NEW.grant_id AND p.phone_number=NEW.phone_number);
 DELETE FROM crm_progress WHERE phone_number=NEW.phone_number
  AND session=(SELECT session FROM campaign_grants WHERE ID=NEW.grant_id)
  AND campaign_phone=(SELECT campaign_phone FROM campaign_grants WHERE ID=NEW.grant_id);
END;
`;
// Schema version 16: reminders shared with the client's users (crm.js). A
// reminder an admin writes about a client is shared with the regular users that
// client is assigned to; each of them marks it seen for themselves (the bell),
// so reminder_seen holds who has looked at a reminder that is not their own.
export const reminderSharingSchema=`
CREATE TABLE reminder_seen(reminder_id INTEGER NOT NULL REFERENCES reminders(ID) ON DELETE CASCADE,
 user_id INTEGER NOT NULL REFERENCES users(ID) ON DELETE CASCADE,PRIMARY KEY(reminder_id,user_id)) WITHOUT ROWID;
CREATE INDEX reminder_seen_user ON reminder_seen(user_id);
CREATE INDEX reminders_phone ON reminders(phone_number);
`;
// Schema version 17: campaigns and projects assigned to regular users (crm.js).
// An admin assigns each campaign code or project to one or more regular users of
// the realm. Those users see them in their filters and may file their own clients
// under them. Rows go with the item or the account (cascades).
export const crmAssignmentSchema=`
CREATE TABLE crm_campaign_users(item_id INTEGER NOT NULL REFERENCES crm_campaigns(ID) ON DELETE CASCADE,
 user_id INTEGER NOT NULL REFERENCES users(ID) ON DELETE CASCADE,assigned_by INTEGER REFERENCES users(ID) ON DELETE SET NULL,
 assigned_at TEXT NOT NULL,PRIMARY KEY(item_id,user_id)) WITHOUT ROWID;
CREATE INDEX crm_campaign_users_user ON crm_campaign_users(user_id);
CREATE TABLE crm_project_users(item_id INTEGER NOT NULL REFERENCES crm_projects(ID) ON DELETE CASCADE,
 user_id INTEGER NOT NULL REFERENCES users(ID) ON DELETE CASCADE,assigned_by INTEGER REFERENCES users(ID) ON DELETE SET NULL,
 assigned_at TEXT NOT NULL,PRIMARY KEY(item_id,user_id)) WITHOUT ROWID;
CREATE INDEX crm_project_users_user ON crm_project_users(user_id);
`;
// Schema version 18: Whatix's own copy of what WAHA tells it (message-store.js).
// Every row belongs to one session and the phone it was paired to (account), and
// goes when that number is removed or re-paired (number-retirement.js).
// - wa_contacts: the phone behind a WhatsApp linked ID, learnt once.
// - wa_messages: one row per message. The primary key is the message; the index
//   is the order a chat is read in (newest first, a page at a time), so a page of
//   history is one short range scan however many messages there are.
export const messageStoreSchema=`
CREATE TABLE wa_contacts(session TEXT NOT NULL,account TEXT NOT NULL,lid TEXT NOT NULL,phone TEXT NOT NULL,learnt_at TEXT NOT NULL,
 PRIMARY KEY(session,account,lid)) WITHOUT ROWID;
CREATE INDEX wa_contacts_phone ON wa_contacts(session,account,phone);
CREATE TABLE wa_messages(session TEXT NOT NULL,account TEXT NOT NULL,message_id TEXT NOT NULL,chat_id TEXT NOT NULL,
 ts INTEGER NOT NULL,from_me INTEGER NOT NULL CHECK(from_me IN (0,1)),ack INTEGER,kind TEXT,body TEXT,
 has_media INTEGER NOT NULL DEFAULT 0 CHECK(has_media IN (0,1)),data TEXT NOT NULL,
 PRIMARY KEY(session,account,message_id)) WITHOUT ROWID;
CREATE INDEX wa_messages_chat ON wa_messages(session,account,chat_id,ts DESC,message_id DESC);
`;
// Schema version 19: subscriptions (subscriptions.js). One row per Outsider: the
// demo or the monthly period their realm runs on, and when it ends; after that
// nobody of the realm can sign in. subscription_events keeps every change (who,
// when, how long, the amount and note the Super Admin typed). Both go with the
// Outsider. Outsiders that existed before this step get a 15-day demo from the
// moment it runs, so nobody is cut off by the upgrade.
export const subscriptionSchema=`
CREATE TABLE subscriptions(realm INTEGER PRIMARY KEY REFERENCES users(ID) ON DELETE CASCADE,
 plan TEXT NOT NULL CHECK(plan IN ('demo','monthly')),started_at TEXT NOT NULL,ends_at TEXT NOT NULL,updated_at TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE subscription_events(ID INTEGER PRIMARY KEY AUTOINCREMENT,realm INTEGER NOT NULL REFERENCES users(ID) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('demo_started','demo_extended','renewed','ended')),months INTEGER,days INTEGER,
 amount TEXT,note TEXT,ends_at TEXT NOT NULL,actor TEXT,created_at TEXT NOT NULL);
CREATE INDEX subscription_events_realm ON subscription_events(realm,ID);
INSERT INTO subscriptions(realm,plan,started_at,ends_at,updated_at)
 SELECT ID,'demo',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+15 days'),strftime('%Y-%m-%dT%H:%M:%fZ','now')
 FROM users WHERE REALM=ID AND REALM>0;
INSERT INTO subscription_events(realm,kind,days,note,ends_at,created_at)
 SELECT realm,'demo_started',15,'Started when subscriptions were introduced',ends_at,started_at FROM subscriptions;
`;
// Schema version 20: a realm of our own (subscriptions.js). subscriptions.own marks
// an Outsider's realm as the provider's own: it is outside the subscription and
// never ends. The history gains the two kinds that record the tag.
export const ownRealmSchema=`
ALTER TABLE subscriptions ADD COLUMN own INTEGER NOT NULL DEFAULT 0 CHECK(own IN (0,1));
CREATE TABLE subscription_events_next(ID INTEGER PRIMARY KEY AUTOINCREMENT,realm INTEGER NOT NULL REFERENCES users(ID) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('demo_started','demo_extended','renewed','ended','own_set','own_cleared')),months INTEGER,days INTEGER,
 amount TEXT,note TEXT,ends_at TEXT NOT NULL,actor TEXT,created_at TEXT NOT NULL);
INSERT INTO subscription_events_next SELECT ID,realm,kind,months,days,amount,note,ends_at,actor,created_at FROM subscription_events;
DROP TABLE subscription_events;
ALTER TABLE subscription_events_next RENAME TO subscription_events;
CREATE INDEX subscription_events_realm ON subscription_events(realm,ID);
`;
// Schema version 21: each person's own read state of each chat (chat-reads.js), so
// one person opening a chat no longer clears it for everyone else. A row is the
// newest incoming message time (seconds) that person has read in that chat, and
// whether they marked the chat unread again. chat_id '*' is their starting point
// in the number: messages before it are never counted. Rows belong to one session
// and the phone paired to it (account), and go with the number or the account.
// wa_messages_incoming: the incoming messages of a number by time, for the counts.
export const chatReadSchema=`
CREATE TABLE chat_reads(session TEXT NOT NULL,account TEXT NOT NULL,user_id INTEGER NOT NULL REFERENCES users(ID) ON DELETE CASCADE,
 chat_id TEXT NOT NULL,read_ts INTEGER NOT NULL,marked INTEGER NOT NULL DEFAULT 0 CHECK(marked IN (0,1)),
 PRIMARY KEY(session,account,user_id,chat_id)) WITHOUT ROWID;
CREATE INDEX chat_reads_user ON chat_reads(user_id);
CREATE INDEX wa_messages_incoming ON wa_messages(session,account,ts) WHERE from_me=0;
`;
// Schema version 22: how many people an Outsider's realm may have (subscriptions.js).
// subscriptions.user_limit: the realm's limit, owner included (NULL: the default,
// DEFAULT_USERS). users_requested_at / users_request_tries: the owner reached it and
// asked for more (the Super Admin's bell lists it until it is answered). The history
// gains users_limit, with the new limit in `users`.
export const userLimitSchema=`
ALTER TABLE subscriptions ADD COLUMN user_limit INTEGER CHECK(user_limit IS NULL OR user_limit BETWEEN 1 AND 10000);
ALTER TABLE subscriptions ADD COLUMN users_requested_at TEXT;
ALTER TABLE subscriptions ADD COLUMN users_request_tries INTEGER NOT NULL DEFAULT 0;
CREATE TABLE subscription_events_next(ID INTEGER PRIMARY KEY AUTOINCREMENT,realm INTEGER NOT NULL REFERENCES users(ID) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('demo_started','demo_extended','renewed','ended','own_set','own_cleared','users_limit')),months INTEGER,days INTEGER,
 amount TEXT,note TEXT,ends_at TEXT NOT NULL,actor TEXT,created_at TEXT NOT NULL,users INTEGER);
INSERT INTO subscription_events_next(ID,realm,kind,months,days,amount,note,ends_at,actor,created_at)
 SELECT ID,realm,kind,months,days,amount,note,ends_at,actor,created_at FROM subscription_events;
DROP TABLE subscription_events;
ALTER TABLE subscription_events_next RENAME TO subscription_events;
CREATE INDEX subscription_events_realm ON subscription_events(realm,ID);
`;
// Schema version 23: the owner's request to renew or extend (subscriptions.js), open
// while the realm is ending or over, until the Super Admin renews, extends or dismisses it.
export const renewalRequestSchema=`
ALTER TABLE subscriptions ADD COLUMN renewal_requested_at TEXT;
ALTER TABLE subscriptions ADD COLUMN renewal_request_tries INTEGER NOT NULL DEFAULT 0;
ALTER TABLE subscriptions ADD COLUMN renewal_note TEXT;
`;
// Schema version 24: payment receipts (subscriptions.js, receipts.js). The owner's renewal
// request says what is asked (renewal_kind: 'renewal', a paid period, or 'demo', more demo
// days) and may carry one receipt image (event_id NULL, at most one per realm). A renewal
// files that receipt under its history entry; the Super Admin can also file or replace
// one on any paid entry (renewed, users_limit). The image (data, at most 1.5 MB, already
// shrunk by the browser) is only read when someone opens it: lists and history carry
// the receipt's ID alone. Receipts go with the Outsider and with their history entry.
export const receiptSchema=`
ALTER TABLE subscriptions ADD COLUMN renewal_kind TEXT CHECK(renewal_kind IS NULL OR renewal_kind IN ('renewal','demo'));
CREATE TABLE subscription_receipts(ID INTEGER PRIMARY KEY AUTOINCREMENT,realm INTEGER NOT NULL REFERENCES users(ID) ON DELETE CASCADE,
 event_id INTEGER UNIQUE REFERENCES subscription_events(ID) ON DELETE CASCADE,
 mime TEXT NOT NULL CHECK(mime IN ('image/jpeg','image/png','image/webp')),size INTEGER NOT NULL,width INTEGER,height INTEGER,
 data BLOB NOT NULL,uploaded_by TEXT,created_at TEXT NOT NULL);
CREATE INDEX subscription_receipts_realm ON subscription_receipts(realm);
CREATE UNIQUE INDEX subscription_receipts_pending ON subscription_receipts(realm) WHERE event_id IS NULL;
`;
// Schema version 25 (9 December 2026):
// - prime_managers: the prime manager of each realm (prime-managers.js), a row only once
//   the owner has chosen one; until then it is the realm's oldest admin under the owner.
//   realm 0 is home (no account row), so only the chosen account is a foreign key.
// - quick_reply_media: one photo or video per quick reply (quick-replies.js). namespace
//   is the number's quick-reply namespace, so it is erased with the number (server.js).
export const primeQuickMediaSchema=`
CREATE TABLE prime_managers(realm INTEGER PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(ID) ON DELETE CASCADE,
 set_by INTEGER REFERENCES users(ID) ON DELETE SET NULL,set_at TEXT NOT NULL);
CREATE TABLE quick_reply_media(namespace TEXT NOT NULL,reply_id TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('image','video')),
 mime TEXT NOT NULL,size INTEGER NOT NULL,filename TEXT NOT NULL,data BLOB NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(namespace,reply_id));
`;
// Schema version 26 (9 December 2026): several photos and videos per quick reply.
// quick_reply_media gains file_id (16 hex characters, random) and position (the order they
// are sent in); the key becomes (namespace, reply_id, file_id). Existing rows keep their
// file under file_id = reply_id at position 0. The data column stays last, so listing the
// files (every column but data) never reads the file bytes.
export const quickMediaFilesSchema=`
CREATE TABLE quick_reply_media_files(namespace TEXT NOT NULL,reply_id TEXT NOT NULL,file_id TEXT NOT NULL,position INTEGER NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('image','video')),mime TEXT NOT NULL,size INTEGER NOT NULL,filename TEXT NOT NULL,created_at TEXT NOT NULL,
 data BLOB NOT NULL,PRIMARY KEY(namespace,reply_id,file_id));
INSERT INTO quick_reply_media_files(namespace,reply_id,file_id,position,kind,mime,size,filename,created_at,data)
 SELECT namespace,reply_id,reply_id,0,kind,mime,size,filename,created_at,data FROM quick_reply_media;
DROP TABLE quick_reply_media;
ALTER TABLE quick_reply_media_files RENAME TO quick_reply_media;
`;
// Schema version 27 (10 December 2026): a prime manager per WhatsApp number.
// prime_managers is keyed by (realm, session): the owner chooses one manager for each
// number of the realm. A number without a row falls back to its oldest manager who is
// allotted it (prime-managers.js). A realm-wide choice made before this step becomes the
// choice for each number of that realm the chosen manager was allotted.
export const primePerNumberSchema=`
CREATE TABLE prime_managers_v27(realm INTEGER NOT NULL,session TEXT NOT NULL,user_id INTEGER NOT NULL REFERENCES users(ID) ON DELETE CASCADE,
 set_by INTEGER REFERENCES users(ID) ON DELETE SET NULL,set_at TEXT NOT NULL,PRIMARY KEY(realm,session)) WITHOUT ROWID;
INSERT OR IGNORE INTO prime_managers_v27(realm,session,user_id,set_by,set_at)
 SELECT p.realm,a.session,p.user_id,p.set_by,p.set_at FROM prime_managers p JOIN admin_numbers a ON a.user_id=p.user_id;
DROP TABLE prime_managers;
ALTER TABLE prime_managers_v27 RENAME TO prime_managers;
CREATE INDEX prime_managers_session ON prime_managers(session);
`;
// Schema version 28 (16 December 2026): the sending API for another application
// (external-api.js). One row per message request: who sent it (a key's ID, never the key),
// its Idempotency-Key, to whom, and the answer given. Never the texts or files. Rows go
// after 30 days, and with the number when it is removed.
export const externalApiSchema=`
CREATE TABLE external_api_requests(key_id TEXT NOT NULL,idempotency_key TEXT NOT NULL,id TEXT NOT NULL UNIQUE,session TEXT NOT NULL,
 recipient TEXT NOT NULL,digest TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('sending','done')),delivered INTEGER NOT NULL DEFAULT 0,
 http_status INTEGER,response TEXT,network TEXT,created_at INTEGER NOT NULL,PRIMARY KEY(key_id,idempotency_key)) WITHOUT ROWID;
CREATE INDEX external_api_requests_recent ON external_api_requests(session,created_at);
CREATE INDEX external_api_requests_recipient ON external_api_requests(session,recipient,created_at);
`;
export const SCHEMA_VERSION=28;

export function records(db,namespace){
  return {
    get:key=>db.use(async s=>(await s.get('SELECT value FROM app_records WHERE namespace=? AND record_key=?',[namespace,key]))?.value),
    put:(key,value)=>db.use(s=>s.run('INSERT INTO app_records VALUES(?,?,?) ON CONFLICT(namespace,record_key) DO UPDATE SET value=excluded.value',[namespace,key,value])),
    drop:key=>db.use(s=>s.run('DELETE FROM app_records WHERE namespace=? AND record_key=?',[namespace,key])),
    keys:()=>db.use(async s=>(await s.all('SELECT record_key FROM app_records WHERE namespace=?',[namespace])).map(r=>r.record_key)),
    entries:()=>db.use(s=>s.all('SELECT record_key AS key,value FROM app_records WHERE namespace=?',[namespace]))
  };
}
export function replyMarkers(db){
  return {
    claim:(day,hash)=>db.use(async s=>(await s.run('INSERT OR IGNORE INTO away_replies VALUES(?,?)',[day,hash])).changes===1),
    prune:before=>db.use(s=>s.run('DELETE FROM away_replies WHERE day<?',[before]))
  };
}
