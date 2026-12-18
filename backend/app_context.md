# WAHA backend application context

Updated 18 December 2026.

This Node.js service connects a browser frontend to WhatsApp through WAHA (WhatsApp HTTP API). WAHA can hold several sessions, each paired to one of the business's WhatsApp numbers. The **main number** is the session named by `WAHA_SESSION`; every other connected session is a further inbox the frontend can switch to. The backend authenticates a configured super user, delegated admins and regular chat users, forwards selected requests with a server-held WAHA API key, and converts live WAHA events into a browser-readable stream. WAHA owns the WhatsApp sessions, messages, labels and files. The backend stores accounts, number assignments, requirements and large outbound broadcasts in SQLite, and runs a single background broadcast worker per process.

**Names in the UI.** The frontend calls a WAHA session a **WA number** (tabs **Assign WA Num** and **Add Number**). It calls a WhatsApp Business label a **campaign** in the chat, and the requirements grid **Whatix AI**. The backend keeps the original names: sessions, `campaign_grants` (a user's access to a number), labels and `"offline requirements"`.

## Running and configuring the service

From the backend directory, use Node.js 20.17 or newer (CI uses 22), install locked dependencies with `npm ci`, and start the service with `npm start`. For development, `npm run dev` restarts Node on source changes. Both commands run `src/server.js`, which defines the HTTP server. Account storage is in `src/accounts.js`, number assignments in `src/campaigns.js` and `src/campaign-access.js`, and number management in `src/numbers.js`. `package.json` declares the commands and dependencies, and `package-lock.json` pins the dependency tree. `.github/workflows/ci.yml` runs `npm ci`, `npm test` and `npm audit --omit=dev --audit-level=high` on every push to `main` and every pull request. **Dependency overrides** in `package.json`: `exceljs` → `uuid` 11.1.1, and `tar` → `^8.0.5` (2 December 2026). `tar` comes in only through `sqlite3` and its build tool `node-gyp`, which use it at install or build time; the app never unpacks archives itself. Every `tar` up to 8.0.1 has High-severity advisories, and both `sqlite3` 6.0.1 and `node-gyp` still ask for `tar` 7.x, so the audit step failed CI until the override. With it, `sqlite3` installs and works, all tests pass and the audit finds nothing. Drop the `tar` override once `sqlite3` itself depends on a fixed `tar`. Also `exceljs` → `unzipper` `^0.12.5` (8 December 2026). exceljs 4.4.0, still the latest, asks for `unzipper` 0.10.x, and every version up to 0.12.3 has a High-severity Zip Slip advisory (GHSA-2756-j7rr-9464), so the audit step failed CI.
  - The app never runs that code: `whatix.js` and `label-import.js` only call `workbook.xlsx.load` (JSZip). unzipper is used only by exceljs's streaming reader, which still works on 0.12.5.
  - The override also removes unzipper 0.10's old dependency tree (`fstream`, `rimraf` 2, `binary`, and the `es-abstract` polyfills).
  - Still reported, as moderate, which does not fail CI: `glob` 7 (GHSA-c6wh-w8c3-cv3g) through exceljs → `archiver` (the .xlsx writer, which the app does not use). There is no fixed `glob` 7.x, and forcing `glob` 10+ under archiver would change the API it calls.
  - Drop both exceljs overrides once a new exceljs depends on fixed versions.

| Setting | Behavior |
| --- | --- |
| `PORT` | Defaults to 8080. Both local and example environments specify 8080. The HTTP listener binds all IPv4 interfaces. The sibling Vite development server listens on 5173 and proxies `/api` to `http://127.0.0.1:8080`. |
| `WAHA_URL`, `WAHA_SESSION` | Default to `http://127.0.0.1:3000` and `TEST_BULK`. `WAHA_SESSION` is the main number; other sessions in WAHA are found at runtime. The same base URL drives HTTP and WebSocket access. |
| `BULK_DAILY_LIMIT_PER_NUMBER` | Optional. How many distinct people one WhatsApp number may reach with bulk messages in any 24 hours, counted across all its users. Default 100; values below 30 (one full bulk send) fall back to 100. See [Background broadcasts](#background-broadcasts). |
| `WAHA_DASHBOARD_USERNAME`, `WAHA_DASHBOARD_PASSWORD` | Optional. Basic-auth login the backend sends to WAHA's bundled dashboard when admins open the **Add Number** tab. The username defaults to `admin`. Without a password, the browser's own Basic-auth header is passed on. |
| `WAHA_API_KEY` | Required. Sent to WAHA in the HTTP `X-Api-Key` header or the server-side WebSocket query string. Redact that query string from proxy logs. |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | Identifies the sole account with the `super_user` role. The local configuration uses `super_user`; the code fallback username is `admin`. The bootstrap password is required when creating or migrating a workbook. Production rejects the literal default password unless `ALLOW_INSECURE_DEMO_CREDENTIALS=true`. |
| `WHATIX_DB_PATH` | SQLite database path. Defaults to `whatix.db` beside the legacy account workbook, normally `data/whatix.db`. |
| `MESSAGE_STORE` | `off` switches off Whatix's own copy of messages and linked-ID contacts (`src/message-store.js`). Default: on. |
| `WAHA_ALWAYS_LISTEN` | `off` stops every connected number from keeping its WAHA event socket open while nobody has Whatix open, and turns off the catch-up after a gap (see [Always listening and catch-up](#always-listening-and-catch-up-9-december-2026)). Default: on, except under `NODE_ENV=test`, where only `on` turns it on. With `MESSAGE_STORE=off` it is off too. |
| `WHATIX_PASSWORD_SECRET` | Stable secret used to derive the AES key for account password verifiers. Defaults to `JWT_ACCESS_SECRET` at startup. Back up the effective secret with the database in separate secure storage. |
| `USER_WORKBOOK_PATH`, `ASSIGNED_NUMBERS_PATH` | Sources for the one-time import. Defaults are `data/users.xlsx` and `assigned_numbers.xlsx` beside it. |
| `OLLAMA_MODEL`, `OLLAMA_BASE_URL` | Setting a model enables offline intake. The local configuration uses `qwen3:4b` served by Ollama. The base URL defaults to `http://localhost:11434`. |
| `AWAY_REPLIES_ENABLED` | Paused by default. Set to `true` with `OLLAMA_MODEL` configured and reload the backend to resume offline replies. **Keep it off:** the owner disabled the AI replies on purpose. |
| `BUSY_REPLIES_ENABLED`, `BUSY_REPLY_DELAY_SECONDS`, `BUSY_FOLLOWUP_GAP_SECONDS`, `BUSY_ENGAGED_SECONDS`, `BUSY_REPLY_COOLDOWN_SECONDS` | Delayed holding replies are paused by default and, like the AI replies, are deliberately kept off. Set `BUSY_REPLIES_ENABLED=true` and reload the backend to resume. The defaults are 60 seconds before a holding reply, 300 seconds between the holding reply and a follow-up, 600 seconds of engagement after attendance, and 1,800 seconds between further follow-ups. |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | Required, distinct, and at least 32 characters each. The startup check compares lengths and equality only. |
| `FRONTEND_ORIGIN` | Exact browser origin allowed for credentialed CORS. Defaults to `http://localhost:5173`. Outside production, any `localhost` or `127.0.0.1` port is also accepted so local test copies work. |
| `NODE_ENV`, `TRUST_PROXY` | Production enables Secure cookies. `TRUST_PROXY=1` trusts one proxy hop for client IP identification. Restrict direct access if enabling it. |
| `APP_USERS_JSON` | Optional legacy account list, read only by the one-time import. Test backends use it to seed throwaway accounts. |

The service loads `.env` via dotenv at startup. Use HTTPS at the browser-facing reverse proxy. Login sends Base64-encoded JSON, which offers no transport confidentiality.

**Testing a second copy locally.** Browsers keep cookies per host, not per port. A test backend and frontend on `localhost` overwrite the `wa_access` and `wa_refresh` cookies of the real app on `localhost:5173`/`8080`, and both copies keep signing each other out ("invalid signature"). Run test copies on `127.0.0.1` instead.

## SQLite storage and VPS deployment

On the first startup, the backend imports the three workbooks in one SQLite transaction, including their ID high-water marks and hidden intake context. It also imports broadcast jobs and payloads, sent-message ownership, personal chat removals, label changes and away-reply markers. A failed import rolls back and can be retried. After migration, the database schema version identifies the completed import. Old source files can be kept as private backups. Excel uploads for label previews are still processed in memory.

For a VPS cutover, stop the old Whatix backend before taking the final copy of `data/whatix.db`. Transfer it privately, set the same effective password secret and WhatsApp session configuration, and run `npm ci --omit=dev` on the host. Give the service account write access to the database directory for SQLite's transaction journals. Start one backend instance and check `/api/health` and login. For a running service, use SQLite's backup facility to take a consistent backup.

**Schema versions.** `PRAGMA user_version` records the schema. `src/whatix.js` upgrades an older database at startup, one step at a time, using the SQL in `src/sqlite.js`:

| Version | Adds |
| --- | --- |
| 1 | The imported tables: `users`, `assigned_numbers`, `"offline requirements"`, `intake_context`, `app_records`, `away_replies`. |
| 2 | Number assignments: `campaign_grants (session, campaign_phone, user_id)`, `campaign_grant_labels` and `campaign_contacts`. |
| 3 | `assigned_at` and `assigned_by` on grants and contacts (who assigned, and when). |
| 4 | Index `requirements_received` for the paged requirements grid. |
| 5 | `labels_limited` on grants: 0 means the user sees every label on that number, 1 limits them to `campaign_grant_labels`. |
| 6 | `RECEIVED_SESSION` and `RECEIVED_BY` on `"offline requirements"`: which of our numbers received the requirement (session name and its phone at the time), with an index. |
| 7 | `MUST_CHANGE_PASSWORD` on `users` (0 or 1, default 0): the account must choose its own password at the next sign-in. Existing accounts keep 0. |
| 8 | Realms: `REALM` on `users` (0 for the super user's own organisation, otherwise the ID of the Outsider who owns the realm) and the table `realm_numbers (session, realm, allotted_at)`. Existing accounts and numbers stay in realm 0. See [Outsiders and realms](#outsiders-and-realms). |
| 9 | Numbers allotted to admins: `admin_numbers (user_id, session, allotted_at)`. `REALM` on `"offline requirements"`: the realm a requirement belongs to (existing rows get the realm of the number that received them). |
| 10 | Client progress and reminders: `stage` and `stage_at` on `campaign_contacts`; the `reminders` table (see "Client progress and reminders"). |
| 11 | Campaign codes: the `crm_campaigns (ID, realm, code, description, created_by, created_at)` table, unique per realm, and `crm_campaign_id` on `campaign_contacts`. A reassigned client keeps its code; deleting an Outsider removes their realm's codes. |
| 12 | Client progress outlives the assignment: the `crm_progress (session, campaign_phone, phone_number, stage, stage_at, crm_campaign_id, saved_at)` table and three triggers. `crm_keep_contact` and `crm_keep_grant` file a client's stage and code when its assignment or the user's grant is deleted; `crm_restore_contact` gives them to the next assignment of that customer on that number and removes the filed row. |
| 13 | Tasks: `tasks (ID, realm, title, description, status, priority, due_date, assignee_id, created_by, created_at, updated_at, done_at, checklist, seen)` and `task_comments (ID, task_id, user_id, body, created_at)`. `checklist` is a JSON list of `{id,text,done}`. A task is deleted with its assignee's account. |
| 14 | Impersonation audit log: `impersonation_log (ID, actor_id, actor_name, target_id, target_name, target_realm, ip, started_at, ended_at)`, indexed on `started_at`. Both account IDs are `ON DELETE SET NULL`, and the names are kept as text, so the record outlives either account. See [Impersonation](#impersonation-super-admin-only). |
| 15 | Projects, reminder tags and follow-ups (`crmProjectSchema`): the `crm_projects (ID, realm, name, description, created_by, created_at)` table (name unique per realm whatever the case); `crm_project_id` on `campaign_contacts` and on `crm_progress`; `project_id` and `campaign_id` on `reminders`; the `crm_followups (ID, realm, session, campaign_phone, phone_number, user_id, action, note, created_at)` table. The three progress triggers are dropped and rebuilt so a client's project outlives its assignment like its stage and campaign. See [Client progress and reminders](#client-progress-and-reminders-dashboard-kanban-calendar). |
| 16 | Reminders shared with a client's users (`reminderSharingSchema`): `reminder_seen (reminder_id, user_id)`, who has looked at a reminder that is not their own, and an index on `reminders.phone_number`. |
| 17 | Campaigns and projects assigned to regular users (`crmAssignmentSchema`): `crm_campaign_users` and `crm_project_users` (`item_id, user_id, assigned_by, assigned_at`), cascading with the item and the account. |
| 18 | WAHA message store (`messageStoreSchema`): `wa_contacts` (linked ID to phone, per session and account) and `wa_messages` (one row per message, indexed by chat and time). |
| 19 | Subscriptions (`subscriptionSchema`): `subscriptions` (one row per Outsider: `plan` demo or monthly, `started_at`, `ends_at`) and `subscription_events` (the history of every change), both cascading with the Outsider. Outsiders that already existed get a 15-day demo from the moment the step runs. |
| 20 | Our own realms (`ownRealmSchema`): `subscriptions.own` (0/1), and `subscription_events` rebuilt so `kind` also allows `own_set` and `own_cleared`. |
| 21 | Per-person unread counts (`chatReadSchema`): `chat_reads` and the partial index `wa_messages_incoming`. See [Owner's subscription page and per-person unread counts](#owners-subscription-page-and-per-person-unread-counts-8-december-2026). |
| 22 | Users per realm (`userLimitSchema`): `user_limit`, `users_requested_at`, `users_request_tries` on `subscriptions`; `subscription_events` rebuilt for kind `users_limit`. |
| 23 | Renewal requests (`renewalRequestSchema`): `renewal_requested_at`, `renewal_request_tries`, `renewal_note` on `subscriptions`. |
| 24 | Payment receipts (`receiptSchema`): `subscriptions.renewal_kind` and the `subscription_receipts` table. |
| 25 | Prime managers and quick-reply media (`primeQuickMediaSchema`): the `prime_managers` and `quick_reply_media` tables. See [Prime manager, CRM renaming, reminders, quick-reply media](#prime-manager-crm-renaming-reminders-quick-reply-media-9-december-2026). |
| 26 | Several photos and videos per quick reply (`quickMediaFilesSchema`): `quick_reply_media` is rebuilt with `file_id` and `position`, key `(namespace, reply_id, file_id)`. Each existing file keeps `file_id = reply_id` at position 0. See [Several photos and videos per quick reply](#several-photos-and-videos-per-quick-reply-9-december-2026). |
| 27 | A prime manager per number (`primePerNumberSchema`): `prime_managers` rebuilt with key `(realm, session)` and an index on `session`. A realm-wide choice made before becomes the choice of every number the chosen manager had (`admin_numbers`). See [Per-number prime managers…](#per-number-prime-managers-assigning-to-managers-groups-in-forward-phone-pins-own-realm-dashboard-10-december-2026). |

| 28 | Sending API records (`external_api_requests`). See [Sending API for another application](#sending-api-for-another-application-16-december-2026-schema-v28). |

`SCHEMA_VERSION` in `src/sqlite.js` is currently **28**. `tests/test-database.js` builds its in-memory database from the same list of schema steps: add every new step there too.

**Other per-user and per-number state in `app_records`** (key-value rows, `namespace` + `record_key`; no schema change):

| Namespace | Holds |
| --- | --- |
| `assignment-notices` | Per username: the "assigned to you" notices (see [Assignment notifications](#assignment-notifications)). |
| `contact-aliases` | Per username: that user's own names for customers (see [Personal customer names](#personal-customer-names)). |
| `number-state` | Per session name: `{phone, generation}`, the phone last seen paired and how many numbers have left that session name (see [When a number leaves](#when-a-number-leaves)). |
| `sent`, `personal:<hash>`, `labels:<hash>`, `broadcasts:<hash>` | Sent-message ownership, hidden chats, label deletions and broadcast jobs (described in their own sections). `<hash>` is the SHA-256 of the session name. |

Before upgrading an existing file, the backend writes a consistent copy beside it with `VACUUM INTO`, named `whatix.db.pre-v<N>-<time>.bak`. A database newer than this code refuses to start. On the VPS, `deploy/backup.sh` (run nightly at 02:30 by `whatix-backup.timer`) takes an integrity-checked online copy of the database, compresses it, can encrypt it with `age` and copy it off the server, and prunes old copies (14 days by default). It can also back up the WAHA session volume so paired numbers survive a rebuild. Settings go in `/etc/whatix-backup.env`.

**WAHA login data backup (4 December 2026).** Set `WAHA_SESSIONS_VOLUME=auto` in that file. The script then finds the volume mounted at `/app/.sessions` in the running `waha` service, so a volume swapped during a recovery is never missed. A volume name pins one instead.
- It archives the volume read-only through an `alpine:3.20` container, leaving out Chrome's `Singleton*` lock files (a restored profile would otherwise look "in use").
- It checks that the archive is readable (`tar tzf`).
- It prunes old archives with the database copies.

The archive holds every number's WhatsApp login. Set `BACKUP_AGE_RECIPIENT` so it is encrypted before it leaves the server, and restore it only into a stopped WAHA. A restore brings back a session's files, not a number WhatsApp has restricted.

If the database was initialized using the JWT fallback, set `WHATIX_PASSWORD_SECRET` to the **previous** access secret before rotating `JWT_ACCESS_SECRET`. A new random password secret would require re-encrypting the account verifiers. WAHA remains the source of WhatsApp chat content and labels. Browser-specific caches and short-lived login sessions keep their existing lifecycles.

## Accounts

All logins, including the configured super user, verify the account in the SQLite `users` table. The columns are `ID, NAME, USER_NAME, PASSWORD, BAN_LOGIN, DATE_CREATED, USER_IP, PHONE_NUMBER, IS_ADMIN`. Registration assigns the next numeric ID using a persisted high-water mark, stamps the creation date, and defaults both flags to false. Admins can read the directory, create regular accounts, and manage regular users. Only the super user can create or manage other admins, change usernames or admin flags, and list active sessions through the dedicated active-users endpoint. The backend prevents self-management and protects the super user profile. The backend records the client IP on successful login. New users have no IP until then.

**Field rules** (the frontend checks the same rules before sending):
- **Name, username, phone and password** are all required to create an account.
- **Username:** 1 to 64 characters, no spaces anywhere and no capital letters. Unique.
- **Phone:** a JSON number of 7 to 15 digits, international, no leading zero.
- **Password:** 8 to 256 characters.
- **Updating a profile:** name, username and phone cannot be cleared; an older account with no phone must add one when it is next saved. The password stays optional (blank keeps the current one).

**Own password at first sign-in.** An admin who creates an account, or sets a new password for one through `PATCH /api/admin/users/:id`, knows that password. Such accounts get `MUST_CHANGE_PASSWORD=1` (`mustChangePassword:true` in profiles and in the login, refresh and `/api/auth/me` responses). Until the user changes it, every protected route answers 403 `{error:"Choose a new password before continuing.",reason:"password_change_required"}`, except `POST /api/auth/password`, `GET /api/auth/me` and `POST /api/auth/activity`; login, refresh and logout work as usual. The team-chat and WAHA dashboard WebSockets refuse the upgrade too. A successful change clears the flag. The bootstrap super user and accounts imported from workbooks start with 0.

Any signed-in user can change their own password with `POST /api/auth/password` and `{currentPassword,newPassword}`. Success returns 204, ends that session everywhere and clears the cookies, so the browser signs in again with the new password. A wrong current password returns 403, invalid input 400, and more than 10 attempts in 15 minutes 429 with `Retry-After`.

Migration decrypts the legacy scrypt verifiers with the workbook’s private sidecar key and re-encrypts them for SQLite. Existing passwords and account IDs are preserved. Fresh installations bootstrap the super user with `ADMIN_PASSWORD`. Use the profile API to rename accounts and the ban API to revoke sessions.

## Outsiders and realms

Added 30 November 2026. The super user (shown in the UI as **Super Admin**) can register an **Outsider**: an admin who gets a WhatsApp number of their own and creates their own users and **Sub-Admins**. An Outsider and their people form a **realm**. Nothing crosses between a realm and the super user's own organisation (the **home** realm, 0), in either direction. `src/realms.js` holds the rules and the number allotments; `tests/realms.test.js` covers them against the real server.

**Model.**
- **Accounts:** `users.REALM` is 0 for the home realm, otherwise the ID of the Outsider who owns the realm. An Outsider's own row carries its own ID, so `REALM = ID` identifies an Outsider. The realm is set when the account is created and never changes.
- **Numbers:** `realm_numbers` maps a WAHA session to the Outsider it is allotted to. A session without a row belongs to home. The main number (`WAHA_SESSION`) can never be allotted. The rows are held in memory and re-read after every write.
- **Roles are unchanged.** An Outsider and a Sub-Admin have the role `admin`; their users are `user`. Login, refresh and `/api/auth/me` add `realm` (0 or the Outsider's ID) and `realmOwner` (true for an Outsider). So a Sub-Admin is `role:"admin"`, `realm>0`, `realmOwner:false`. The session keeps these for its lifetime.
- **Owner of a realm:** the super user for home, the Outsider for theirs (`isOwner` in `src/server.js`). The owner holds every number of the realm, registers its admins and manages every account in it.
- **Numbers allotted to admins:** `admin_numbers` lists the numbers each other admin may open: the super user's admins and an Outsider's Sub-Admins. **An admin opens no number until the owner allots one**, and a number added later never reaches them on its own. The rows are held in memory with the realm numbers.

**Who opens which number.** One rule, `opens(account, session)` in `src/server.js` (`canOpen` for the signed-in caller):
1. The number's realm must equal the account's realm. The super user counts as home, so **the super user does not open an Outsider's number either**.
2. The owner of the realm passes.
3. Any other admin passes only for a number in their `admin_numbers`.
4. Regular users pass here and are then limited by their grants, as before.

Everything below follows from that rule: an admin's number lists, inbox routes, Assign WA Num, Assign Contacts and requirements cover only the numbers allotted to them.

**Upgrading.** Before this, admins saw every number. On the first start with schema 9 the backend gives each existing admin the numbers of their realm that exist at that moment (`seedAdminNumbers`, recorded under `realm-setup` in `app_records`, retried every 30 s until WAHA answers), so nobody is locked out. To start strict instead, clear an admin's numbers in their profile.

| Area | Rule |
| --- | --- |
| Chats and every `/api/inboxes/:name/…` route | 403 "This WhatsApp number is not available to you" outside the number's realm, before any other check. An Outsider and their users therefore get 403 on the main number's unprefixed API. Open SSE streams end at the next event after a number changes realm. |
| Number lists | `GET /api/my-campaigns`, `GET /api/admin/whatsapp-numbers` and `/api/history-accounts` list the caller's realm only. |
| Users | `GET /api/admin/users` lists the caller's realm. Accounts of another realm answer 404 to GET, PATCH, DELETE and ban. New accounts join the realm of whoever registers them. The owner registers admins (an Outsider's are Sub-Admins), changes usernames and admin status, and manages every account of the realm. The Super Admin manages each Outsider (update, ban, delete, numbers), but not the Sub-Admins and users an Outsider created: he sees them in the Outsiders list and their profiles, and every change to them (update, ban, end session, delete, numbers) is refused with 403 (`canManageAccount`). Banning or deleting the Outsider still suspends or erases the whole realm. Any other admin, a Sub-Admin included, registers and manages regular users only. For the owner, each admin's profile and grid row carry `numbers:[{session,status,phone}]`. |
| Assign WA Num / Assign Contacts | A number can be granted only to users of its own realm (422 otherwise). |
| Whatix AI requirements | A requirement belongs to the realm it was entered in (`REALM`), whatever later happens to the number. The owner sees all of the realm's; any other admin only those received by a number allotted to them (rows without a session count as the main number's). Others answer 404. |
| Team chat | Same realm only, with one link across: the super user and an Outsider can message each other. The super user cannot message an Outsider's users or Sub-Admins. |
| Broadcast worker | A queued recipient is skipped ("Recipient is no longer assigned") once the job's owner is no longer in the number's realm. |
| Add Number dashboard | Super user only, and it shows every WAHA session, allotted or not. |
| Older per-user numbers, AI intake, holding replies | Main-number features, so home only. An Outsider never counts as covering a main-number chat. |

**Managing Outsiders (super user only).**

| Endpoint | Contract |
| --- | --- |
| `POST /api/admin/users` | Body adds `category`: `user`, `admin` or `outsider` (older callers may still send `isAdmin`). `outsider` (super user only) requires `sessions`: one to 20 WAHA sessions (older callers may send a single `session`), each on Whatix, not the main number and not allotted to another Outsider. The account and all its numbers are saved in one transaction: 400 for none, a repeated or the main session, 422 for an unknown one, 409 if another Outsider holds one (nothing is created). `admin` is for the owner of a realm (403 for other admins): the super user registers an admin, an Outsider a Sub-Admin. Optional `sessions:[…]` allots numbers the owner holds to the new admin in the same transaction (400 for any other number). |
| `GET /api/admin/outsider-numbers` | `{numbers:[{name,status,phone,main,outsider}]}`: every session, the main one last with `main:true` (listed so the screen can show why it is not a choice; it can never be allotted), with `outsider:{id,username,name}` when allotted, else null. |
| `PUT /api/admin/users/:id/numbers` | Body `{sessions:[…]}` (up to 50) replaces the account's numbers and returns the profile with `numbers`. Owners only (403 otherwise). **For an Outsider** (super user only): the numbers of their realm. A number taken away returns to home and everything the realm kept on it is erased (grants, admins' allotments, queued broadcasts, hidden chats, saved chat history on devices); a number given removes any other realm's grants and allotments on it. **For any other admin** (by the owner of their realm): the numbers they may open, each of which must belong to that realm (400 otherwise). 422 for a regular user. |
| `GET /api/admin/users?scope=outsiders` | One row per Outsider, with the people they created nested in `members` (Sub-Admins first). Paged **by Outsider** (`total` counts Outsiders), so a realm is never split over two pages. A search keeps an Outsider who matches, with all their members, or one whose members match, with only those members. An Outsider's row adds `numbers:[{session,status,phone}]` and `realmUsers` (the full count); each member adds `outsider:{id,username,name}`. `summary` counts all accounts and adds `outsiders`. Without `scope`, the super user's grid lists the home realm only. |
| `PATCH /api/admin/users/:id` | `isAdmin:false` on an Outsider returns 400: an Outsider is always the admin of their own users. Taking admin status from any other admin also takes back the numbers allotted to them. |
| `DELETE /api/admin/users/:id` | **Deleting an Outsider erases the whole realm for good:** every user and Sub-Admin they created (one transaction, all signed out), the realm's requirements, and everything kept for its numbers (as for a number taken away, above). The numbers return to the super user, and to nobody else until he allots them. Nothing can be restored; the Outsider has to be registered again. |

Profiles carry `realm` and `isOutsider`. `GET /api/admin/users/:id` adds the same extra fields for the super user.

**Isolation is tested end to end** in `tests/realm-isolation.test.js` (2 December 2026). It sets up three realms side by side (home and two Outsiders, one with a Sub-Admin), with the same customer phone, project name and campaign code in each. Every role of every realm then tries every area against the other two: numbers, inboxes and the chat list, CRM clients, summary, projects, campaigns, reminders, follow-ups, tasks, requirements, grants and directories. It also checks the Super Admin's supervision: he manages the Outsider's own account and sees their people in the Outsiders list, but cannot change those people. Impersonating an Outsider stays inside their realm, is logged, and leaves their own session untouched. Nobody else can impersonate or read the log. The bell is included: each account's notices (`GET /api/assignment-notices`) come only from its own realm's people, about its own realm's numbers.

**Chats, messages and media between realms** are tested in `tests/realm-chat-isolation.test.js` (2 December 2026), with the same three realms. The test makes 702 attempts: every person of every realm (owners, admins, a Sub-Admin and regular users) tries 27 chat-level actions on every number of the other realms. The actions are the chat overview, reading messages, opening media, sending text and images, marking seen, reacting, deleting, deletion state, the chat list, labels, labelling a contact, broadcasts, assigned customers and assigning one, number grants, contact name and picture, attended, removing a chat, declining a call, availability, number identity and live events. All of them must get the number gate's 403 ("This WhatsApp number is not available to you"), and the mock WhatsApp server must receive nothing for those numbers.
- **Control:** the same 297 requests on each person's own numbers must pass that gate, so a missing route cannot pass for a refusal. Each person also reads their own customer's messages and receives live events.
- **Smuggling:** from their own number, nobody can reach another realm's number through a send body, a `?session=`, a file path, another number in the path, or a plain or encoded `../`.

The test found one gap, now closed. A message-ID path such as `…/messages/..%2F..%2Fa-one%2Fchats%2Foverview` used to be forwarded to WAHA, because the message-ID part of `allowedWaha` accepts `%` and `.`. `allowedWaha` now refuses any proxied path holding an encoded slash, backslash, dot or percent sign (`%2f`, `%5c`, `%2e`, `%25`), a backslash, or a `.`/`..` segment. No real chat, message or media path contains one. Without that rule the test fails.

**Things to know.**
- **Moving a number between realms** removes the grants (and their assigned customers) and admin allotments of everyone outside the new realm. Requirements stay with the realm that entered them.
- **A number that returns to the super user** is his alone until he allots it to an admin.
- **Deleting a number** on the Add Number tab also removes its allotments.
- **The WhatsApp chats themselves live in WhatsApp.** Erasing a realm removes what Whatix kept; whoever is later allotted the number sees that number's chats again.
- **Editing `users.REALM`, `realm_numbers` or `admin_numbers` directly** needs a backend restart, as for grants.

## Impersonation (Super Admin only)

Added 1 December 2026. The super user can open any other account, in any realm (Outsiders' included), in a new browser tab **as that user**, to check on their work. The code is in `src/server.js` (`beginImpersonation`, `claimImpersonation`, `impIdentity`) and `src/impersonation.js` (the log). `tests/impersonation.test.js` covers it.

> **The audit log is a deliberate safeguard; keep it.** The owner originally asked for impersonation with "no trace". The log was kept as the accountability record that protects the business if anything done in such a session is ever disputed. Do not remove it or make it skippable without the owner's explicit, informed confirmation. Opening an **Outsider's** private chats without their knowledge also carries legal exposure (privacy and interception law); flag this again if asked to extend covert monitoring.

**How a session works.**
1. `POST /api/admin/users/:id/impersonate` (super user only). Writes a row to `impersonation_log` (who, whom, the target's realm, client IP, start time) and returns `{code}`: 32 random bytes, single-use, valid for 30 seconds. It refuses the super user's own account (400), an unknown account (404) and a bad ID (400). `superUserOnly` also stops an impersonation session from starting another, because its role is always the target's.
2. The browser opens a new tab at `/?imp=<code>`. That tab calls `POST /api/auth/impersonation/claim` with `{code}` and receives `{access, …identity}`. **No cookies are set.** The tab keeps the bearer token in its own `sessionStorage` and sends every request with `credentials:'omit'`. So the super user's own cookie session in the same browser, and the target's own live session if they are signed in, are both untouched.
3. The session lives in the `sessions` map under the sentinel key `imp <uuid>`. A space is not allowed in usernames, so this never collides with a real account. `roleOf`, `realmOf`, `canOpen` and `isOwner` resolve it to the **target's** role, realm and numbers, never the super user's.
4. The token lasts **30 minutes** and is never refreshed; the normal 5 + 2 minute idle timeout applies. `/api/auth/me` and the claim report the target's identity with `impersonating:true` and `actor` (the super user's username), which the tab uses to show its "Viewing as" bar. The impersonated user is told nothing.
5. `POST /api/auth/impersonation/stop` (from the impersonation tab) ends it. The session also ends on expiry, idle timeout or a 401. Ending it stamps `ended_at` on the log row (best effort; a lost close leaves it null).

**What differs from a real sign-in.**
- **Activity counts for the opener too.** Activity in the impersonation tab also extends the super user session that opened it (`impersonatorSession`), so the super user is not idled out while working in the other tab. A later sign-in of the super user is not extended.
- **Hidden from the active-users list** and excluded from chat coverage and automatic replies: it is the super user watching, not that account signing in.
- **Team chat is off** in the impersonation tab. Its WebSocket can only authenticate by cookie, which would be the super user.
- **Assignments made while impersonating** show the real target as the assigner in notifications (`assigner()` in `server.js`), never the sentinel key.
- **"Own account" checks use `accountName(actor)`**, the impersonated username, never the session key. On 2 December 2026 two checks compared with the key. In a tab impersonating an Outsider, the Outsider's own account was missing from their directory and profile (`hiddenOwner`). The tab could also edit, ban or delete that Outsider's own account, which the Outsider cannot do themselves, and deleting an Outsider erases their realm (`canManageAccount`). Both are fixed, and `tests/realm-isolation.test.js` covers them. Any new "is this the caller's own account?" rule must use `accountName`.
- **Known open issue:** the tab's live SSE stream (`/api/incoming-text`) authenticates with the super user's cookie, because `EventSource` cannot send a bearer header.

**The log.** `GET /api/admin/impersonation-log?page=N` (super user only) returns `{log, page, pages, total}`, 50 rows per page, newest first. There is no route that edits or deletes rows.

## WhatsApp numbers and who can use them

**Connected numbers.** Every WAHA session is one of the business's WhatsApp numbers. `src/numbers.js` reads them from WAHA (`/api/sessions?all=true`) as `{name,status,me}`. `src/session-phones.js` caches which phone each session is paired to, briefly and shared by all requests, and drops the cached answer when WAHA reports a session status change.
- `GET /api/admin/whatsapp-numbers` (admin roles) lists every session with `defaultSession`.
- **Add Number tab (super user only, shown in the UI as Super Admin):** `/api/admin/waha-ui/` proxies WAHA's own dashboard so the super user can pair a new number by QR code or pairing code without the WAHA key reaching the browser. Its API calls go through `/api/admin/waha-worker` (and the `X-Api-Key: whatix-dashboard` paths) and are authorized by the Whatix login. Admins and regular users get 403 on the pages, the API and the `…/waha-worker/ws` WebSocket; admins keep `GET /api/admin/whatsapp-numbers`. Only the calls pairing needs are let through, plus **deleting a number** (`DELETE …/api/sessions/:name`): the main number (`WAHA_SESSION`) is refused with 403, and a deleted number is dropped from the inboxes the backend restarts. WAHA answers a delete with 200 and an empty body; the gateway passes that on unchanged (it used to try to parse it and report a misleading 502 "Could not reach WAHA" after WAHA had already deleted the session). Anything else gets 403 "This dashboard is for connecting numbers."
- `GET /api/my-campaigns` (any signed-in user): admins get every number with its phone; a regular user gets only the numbers granted to them, as `{name,status,phone}`, plus `defaultSession`.

**One API per number.** `/api/inboxes/:name/api/…` serves the same chat API as the main number, for session `:name`. The main number is also reachable without the prefix. A session that is not `WORKING` returns 409. Each inbox has its own sent-message records, waiting notifications, send limits and SSE stream. Holding and AI replies only ever run on the main number.

**Access for regular users (default deny).** `src/campaign-access.js` gates every inbox request from a regular user:
- The user must hold a **grant** for that session *and* its current phone, `campaign_grants (session, campaign_phone, user_id)`. Otherwise every request returns 403 "This campaign is not assigned to you". If the session is re-paired to another phone, old grants stop working rather than moving to the new number.
- Inside a granted number they see only their **contacts**: the customers in `campaign_contacts` for that grant, plus requirements assigned to them that were received by that number. The chat list, message pages, contact names and photos, sends, reactions, deletions, broadcasts and label membership are all checked against those chats; anything else returns 403. Media links in messages carry an HMAC `proof` tied to the user and chat, so a file URL cannot be reused for another chat.
- **Labels:** a grant sees every business label on the number unless an admin limited it (`labels_limited=1`) to the labels in `campaign_grant_labels`. For a label, a user is told only how many chats carry it in total, never who.
- Admin roles are not gated and see everything.

**Assigning numbers (Assign WA Num tab).** Inside an inbox router, admin roles use:

| Endpoint | Contract |
| --- | --- |
| `GET …/api/campaign-grants` | `{phone, grants}` for this number. |
| `PUT …/api/campaign-grants/:userId` | Body `{labels:null}` for every label, or `{labels:[labelId,…]}` (up to 200) to limit them. Returns 204. 422 if a label is gone. |
| `DELETE …/api/campaign-grants/:userId` | Removes the grant and, through foreign keys, its labels and contacts. Returns 204. |

Writes must send header `X-Campaign-Phone` with the phone the admin was looking at; if the session was re-paired meanwhile the request gets 409 "Campaign number changed. Refresh before saving." A disconnected number also returns 409.

**Assigning customers (Assign Contacts tab).** `…/api/campaign-contacts` lists a number's customer assignments (paged, with `?username=` and `?q=`); POST, PATCH and DELETE `…/api/campaign-contacts/:id` change them, with the same `X-Campaign-Phone` rule. The user must already hold that number (422 otherwise). For a regular user, GET returns their own customers.

**Moving a customer from the chat list.** `PUT …/api/campaign-contacts/reassign` (admin roles, same `X-Campaign-Phone` rule) with `{phoneNumber, username}` makes that user the customer's **only** assignee on this number, in one transaction: the chosen user keeps their existing assignment if they had one (same ID and date), and every other user on this number loses it. Returns `{id, phoneNumber, username, assignedAt, removedFrom:[usernames]}`. 400 for a bad phone or missing user, 422 if the user doesn't hold this number. Regular users get 403. Assignments on other numbers are untouched.

**Live updates in the browser.** When an inbox refuses a regular user (403 from `/api/inbox-availability`), the frontend re-reads `/api/my-campaigns` at once, so removing a number moves that user off it within seconds. It also re-reads every 15 seconds while visible.

**Older per-user numbers.** `src/assigned-numbers.js` still serves the original `assigned_numbers` table (`ID, phone_number, user_name`, unique per user, renamed and deleted with the account) through `/api/assigned-numbers` and `/api/admin/assigned-numbers`. The first time a user is granted the main number, their rows there move into that grant's contacts and are deleted from `assigned_numbers`. New assignments go through campaign contacts.

**Removing access directly in the database** (for example during support) bypasses the cached grants. Restart the backend afterwards, or the user can keep access until the cache is refreshed by a write through the app.

### When a number leaves

`src/number-retirement.js`. **Strict rule from the owner:** contacts and chats of one number never appear under another, and a removed number's data is gone for good, on the server, in every browser and on every phone.

A number leaves in one of two ways: the super user deletes its session on the Add Number tab, or the session name gets paired to a **different phone**. Either way the backend erases everything Whatix kept for it, so nothing can show up under the number that replaces it:
- **Grants and assignments:** which users held it, their label limits and the customers assigned to them (`campaigns.retire`).
- **Per-number records:** queued broadcasts, hidden chats and label deletions (the `personal:`, `labels:`, `broadcasts:`, `pins:` and `quick:` namespaces; `pins:` holds each person's pinned chats, `quick:` the number's quick replies).
- **CRM data:** stages, campaign codes and projects filed for that number, reminders tied to it, and the follow-ups logged on it (`crm.forgetNumber`, `campaigns.retire`).
- **Saved chat history on devices:** handled through account IDs (below).

**Whatix AI requirements are kept.** They are business records. This was my choice; the owner has been told but has not confirmed it.

**How it is tracked.**
- The `number-state` records hold `{phone, generation}` per session name. `observe(name, phone)` runs whenever a number is seen connected. If the phone differs from the one recorded, the old number is retired and `generation` goes up by 1. `remove(name)` runs when the session is deleted.
- The first time a session name is seen (or the first number after a deletion), nothing is known to have left. Grants filed under any other phone are still removed as leftovers.
- Work is serialized per session name. The record is written **last**, so an erasure that fails part-way runs again in full the next time the number is seen.

**Saved history on devices (`GET /api/history-accounts`).** Browsers and phones keep chat history in one store per **account ID**: an HMAC over the session, its current phone, the user and (for regular users) their grant, plus the session's `generation` once it is above 0. So a retired number's ID is never issued again.
- The route returns `{accounts, pending}`. `accounts` lists the IDs still valid for the signed-in user. `pending` lists numbers they may open that are not `WORKING` right now; nothing can be concluded about those.
- A device deletes every store it holds for this user under any other ID, unless that store's number is listed in `pending`. For regular users, only numbers they hold a grant on count.
- `Cache-Control: no-store`; 503 if the list cannot be built. The browser side is `sweepHistory` in `frontend/src/history.js`.

`tests/number-retirement.test.js` covers it.

### Number health alert (Super Admin)

`src/number-health.js` watches every WAHA session so the Super Admin learns at once when a number stops working, instead of from a confused client. It runs one background loop per process, every 30 seconds, using the same `directory({fresh:true})` read as the number list, so it adds one `/api/sessions` call per round.
- For each number it keeps `{status,since,lastWorkingAt,phone}`.
  - The phone comes from `me.id` while the number works and is remembered afterwards, so a failed number still shows which phone it was.
  - The state is saved in `app_records` namespace `number-health` only when a status or phone changes (each change is also logged as a warning). It survives a restart, so "down since" stays true.
  - A number deleted from WAHA is forgotten.
- A number counts as down when it is not `WORKING` for 90 seconds (`graceMs`), so a normal restart or reconnect raises nothing. `FAILED` is reported at once.
- If WAHA does not answer, the report says WAHA itself is down, after the same grace period.

`GET /api/admin/number-health` (Super Admin only; others 403; `no-store`) returns:
- `{checkedAt,waha:{ok,since},numbers:[…],total}`.
- Each problem number is `{name,status,phone,since,lastWorkingAt,main}`, where `main` marks the `WAHA_SESSION` number.

`tests/number-health.test.js` covers it: the grace period, FAILED at once, the remembered phone, the state across a restart, recovery, a deleted session, and WAHA being down.

## Request and data flow

### Brand Matrix offline intake

> **Status: switched off on purpose.** `AWAY_REPLIES_ENABLED` and `BUSY_REPLIES_ENABLED` are not set, so neither the AI intake nor the holding replies run. The owner wants it that way; do not re-enable them. The description below is kept for when they are turned back on. They are paused until the owner's Ollama (Llama) server is deployed; the owner switches them on then.

> **Per number since 30 November 2026.** When switched on, every connected WhatsApp number has its own set (`autoReplies(name, alerts)` in `src/server.js`), not only the main number:
> - Each number has its own WAHA event listener, its own `awayResponder` and `busyResponder`, and replies **from that same number** (`sendAutoReply(session, …)`).
> - Each number has its own chat coverage (`coverageFor(name)`): a chat is covered only by signed-in people who can open that number. The Super Admin and his admins never cover an Outsider's number, and an Outsider's people never cover the main number. `coverage.changed()` tells every number's coverage.
> - What the AI intake saves is filed under that number and its realm (`intakeRequirements` in `src/offline-requirements.js` passes `{session, main, realm, receivedBy}` to `lookup` and `add`). The main number's rows still carry no session. A requirement an admin entered by hand is adopted by an intake only when it is in the same realm and was received by the same number, so the same customer writing to two numbers gets two separate requirements.
> - With either switch on, the server starts the inbox of every connected number at startup and checks for newly connected ones every minute, so a number nobody has opened yet still listens.
> - With both switches off (the current state) none of this listens or sends. Where the text below says "the main number", read "each number".

The responder in `src/away-replies.js` opens its own WAHA WebSocket for direct incoming messages. It works with every browser closed while the backend, WAHA and Ollama are running. Automatic replies are decided per chat, by who can see it (`src/coverage.js`):
- **Covered:** at least one signed-in staff member can see the chat. That means any admin or the super user, or a regular user who has the client on the main number: as a campaign contact, an older assigned number, or an assigned requirement received by the main number. A covered chat gets holding replies instead of AI intake.
- **Uncovered:** nobody signed in can see the chat. It gets the AI intake responder, even while regular users are signed in for their own numbers. For example, with only alice signed in, her assigned clients get holding replies and every other client gets the AI.

The idle warning counts as signed in. Linked IDs are matched to phone numbers through WAHA. Coverage is re-evaluated when anyone signs in (sign-in waits for it) or out, when an admin saves an assigned number or a requirement's assignees, and at least every 30 seconds. A chat that loses its last viewer starts a fresh offline period, so its AI intake begins anew. Staff signing in or out who cannot see a chat leave its AI conversation untouched. The worker checks the chat's coverage again before sending and drops a draft if someone who can see the chat signed in meanwhile.

Messages from the same sender run in arrival order. The listener reconnects after a disconnect. It skips outgoing messages, groups, unsupported events and messages older than five minutes. A unique event hash in the SQLite `away_replies` table prevents duplicate processing across restarts. The responder does not backfill missed messages or automatically retry an uncertain WhatsApp send.

#### Conversation behavior

Qwen (`qwen3:4b`) reads customer messages in their original language, classifies them and drafts short professional English replies for Brand Matrix. The steps that must be exact are fixed text written by the code, not model output: the name question, the requirement question, the save and update confirmations with their preview, name-change prompts and "What?" clarifications. The model is never asked to address the customer by name. Unfinished intake and pending confirmations live in memory for the uninterrupted offline period. Every outbound reply ends with the WhatsApp bold footer `*this message is Auto Generated*`.

| Customer turn | Expected behavior |
| --- | --- |
| Greeting or salaam | Welcome the customer to Brand Matrix and ask how the team can help. Recognized salaam variants get “Wa Alaikum as-Salaam!”, with any salaam the model echoes back removed. A requirement in the same message as the salutation still goes through intake. |
| Conversational opener | Invite the customer to say what they want to ask. A saved project does not by itself turn a new conversation into an edit. |
| Question | Fixed, honest answers, because Qwen invents business facts (it once claimed Brand Matrix "operates 24/7"). "What services do you offer?" gets the fixed services list. A question about a service ("Do you build mobile apps?") gets *"Yes, Brand Matrix can help with that…"* and an invitation to describe the requirement. Anything else (hours, prices, policies) gets *"A representative will get back to you with the details…"*. A pure question is never saved as a requirement. |
| Nonsense | Qwen classifies messages that can't be understood as `nonsense` ("you cannot", "banana sky", "asdf jkl"). They get *"Sorry, I didn't quite understand that. Could you please be a little more specific about how we can help you?"*, and repeated nonsense gets a version with examples. |
| “I have a requirement” / “I have a new requirement” | Starts a new enquiry: ask for the customer's full name → ask for the requirement → save. This applies to returning customers too. A requirement sent before the name gets the name question and is saved when the name arrives. |
| Specific service request | Everything software-related is in scope: websites, apps, ERP, CRM, SaaS, automation, web3, blockchain, smart contracts, NFTs, crypto, AI and machine learning, chatbots, branding, SEO, advertising and marketing campaigns. A direct request for such work is saved even when Qwen labels it off-topic. Jokes, pretend orders and genuinely unrelated tasks get a brief explanation. |
| Saved confirmation | `Thank you, <name>. We have received your requirement and a representative will follow up shortly.` followed by a preview of the saved row: `*Name:*` and `*Requirement:*`. |
| New project from a returning sender | Saved straight away as a separate unassigned row, with no qualifying questions. It counts as a duplicate only when, once generic words such as "system", "development" and "project" are removed, it adds no words beyond a saved project. A duplicate gets one question asking what makes it different. After “I have a new requirement”, details always describe the new project, never an edit. |
| Revision to a saved project | Applies to the most recently saved project. Ask what should change; the customer's next concrete answer is the amendment, even if Qwen labels it off-topic. The bot restates the change and asks for Yes; a premature Yes writes nothing. Confirmation keeps the row's ID and received date, marks every earlier line of `QUERY` `OLD:`, adds the change as `NEW:`, and replies with the preview. |
| Name correction | "My name is not Alex, it's Talha Javed", "The name field … needs to be Talha", or "The name" followed by the name. The bot asks to confirm the new name with Yes, then updates `NAME` on the sender's latest row. A name matching the saved one gets “No change was needed.” |
| Callback-number edit | Ask the customer to confirm the proposed international number. Confirmation changes `PHONE` on the existing requirement. The linked sender identity and the original number used for assigned-chat access remain in place. |
| Withdrawal, acknowledgment or confusion | A decline clears unfinished intake. A bare “OK” / “Oky” / “Okay” gets no reply after a decline or a closing message, or when nothing is pending. “What?” gets fixed wording describing what the bot is waiting for (name, requirement, change or Yes) and never starts an edit. |

**Name check.** A name answer is accepted in two stages:
1. **Code rules:** one to six words of letters in any script, none of them a common non-name word (you, ready, like, name, update and so on), and no keyboard mash. Initials ("M Talha", "S. Ahmed"), short forms ("Md Rahim"), hyphens and apostrophes ("Mary-Kate", "O'Brien") and particles ("bin", "van", "de la") are allowed. For Latin letters, mash means no vowels, three repeated letters, six or more consonants in a row, or keyboard rows such as "asdf" or "qwer".
2. **Qwen judgement:** `nameCheck` decides whether the answer is a genuine personal name. Its prompt lists Pakistani, Indian, American, European, African and East Asian examples, and it accepts real people's names even if famous. It rejects ordinary words (Pizza, Website), brands, fictional and superhero characters (Batman, Spider Man, Mickey Mouse), placeholders (Test), insults, refusals and sentences.

Input typed all in lower case or all in capitals is capitalized ("talha javed" becomes "Talha Javed"), with particles kept in lower case ("mohammed bin salman" becomes "Mohammed bin Salman"). Mixed-case input keeps the customer's own spelling. Qwen returns one of three verdicts:
- `name`: the name is accepted directly.
- `not_name`: the bot replies *"Sorry, that doesn't look like a name…"*, and a second rejection gets a firmer request with an example.
- `unsure`: for nicknames or titles ("King Khan"), apparent misspellings ("Tlha Javd") and words also used as names ("Sunny", "Sky", "Prince"). The bot asks *"Just to confirm, is \*Sunny\* your correct name? Please reply Yes to confirm, or type your name again."*

Answers to that question:
- **Positive** (yes, yeah, correct, sure, ok, haan, ji, jee, bilkul, theek hai, sahi hai, جی ہاں and similar): the name is saved.
- **Negative** (no, nope, wrong, nahi, galat, نہیں and similar): the bot asks *"No problem. Could you kindly re-write your full name so we can record it correctly?"* "No" here is never treated as withdrawing from the conversation.
- **Anything else** is treated as a new name attempt. A second ambiguous answer is confirmed again in different words, and "What?" repeats the question. Name corrections go through the same check. If Qwen is unavailable, the code rules alone decide. Saved names that fail the code rules, such as "You" or "Do you like pizza" left by earlier versions, are treated as unknown.

**Requirement check.** Before any requirement is saved, `assessRequirement` asks Qwen whether the answer is a genuine lawful requirement, an information question, unlawful work, or not a requirement. Any naming of an in-scope service counts as a requirement, even a short one like "a website".
- **Question** ("How much does a website cost?"): detected by the code as well, never saved, and answered with fixed wording. That wording says a representative will confirm pricing and timelines, so Qwen cannot make up a price; it once offered "starting from $1,500". It then asks for the requirement again.
- **Unlawful** (for example a site to sell stolen phones): refused with a fixed message.
- **Off-topic** ("Fix my car"): the fixed "outside what Brand Matrix offers" reply.
- **Gibberish or vague** ("idk", "I need something", "asdf qwer"): *"That doesn't look like a project requirement yet…"* with examples, then a more specific prompt on the second try.

If the check fails to run, the earlier extraction and qualification decide.

**Keeping Qwen on track.** Task-driven turns (change requests, clarifications, callback confirmations, duplicate questions) give Qwen the recent conversation as data, not as chat messages; with chat messages, qwen3:4b tends to repeat the customer's last message. Saved summaries use only details the customer stated, and bracketed notes the model adds are removed unless the customer wrote them. If Qwen's amendment summary shares no meaningful word with the customer's message, the customer's own wording is saved. When qwen3:4b splits a copied word or number with a colon ("500" → "5:00"), the code joins it back whenever the original came from the customer or saved facts. Closing messages drop any sentence asking for another Yes. Confirmation drafts must ask for Yes and must not claim an unconfirmed change was made.

The responder retries malformed structured model output once. Reply validation rejects placeholders, echoed instructions, copied customer text, repeated assistant replies and unwanted reintroductions. The customer is never left without a reply because of a bad draft. If a model reply fails for any reason (rejected twice, timed out or an Ollama error), the bot sends fixed wording and logs `Away reply draft failed, sent fixed wording`:
- a goodbye after a decline
- a thank-you with the name after a closing
- the polite "didn't understand" message otherwise

Update requests, change confirmations, name questions and duplicate-project questions also have their own fixed fallbacks. A failure in the classification step (Ollama unreachable), or an unconfirmed WAHA send, can still leave a message unanswered. Warnings identify the failing stage and, where available, the HTTP status or system error code. Diagnostic messages omit customer text and credentials.

**Testing caveat.** Conversation state is in memory. A backend restart, including every `node --watch` reload in `npm run dev`, and any staff sign-in or sign-out clear it. The bot then reintroduces itself and loses half-finished intake. Avoid editing code or signing into the dashboard mid-conversation while testing.

#### Requirements and chat ownership

`src/offline-requirements.js` uses the `"offline requirements"` table with columns `ID, NAME, PHONE, QUERY, DATE_RECIEVED, assigned_user, RECEIVED_SESSION, RECEIVED_BY`. IDs and phones are numeric. `PHONE` is the client's number (shown as **Client Phone**). `RECEIVED_SESSION` and `RECEIVED_BY` record which of our numbers received it (shown as **Received by**); rows without them, including everything the AI intake saves, belong to the main number. The date is stored as `YYYY-MM-DD` in Asia/Karachi. The direct sender ID or a WAHA linked-ID lookup supplies the phone. If the lookup cannot resolve it, the assistant asks for an international callback number.

The `intake_context` table links each row to hashed session-scoped sender identifiers, a version and up to six recent customer messages at save time, each limited to 1,000 characters. A confirmed callback edit also retains the original chat number in `ORIGINAL_CHAT_PHONE`. A confirmed name correction rewrites `NAME` on the sender's latest row through the same versioned update. Ownership lookup uses the WhatsApp sender and verified number. A typed callback number cannot authorize an edit. For legacy unlinked rows, a verified phone match can associate the newest eligible ID with the sender. Writes are serialized and atomic. Version checks protect against stale updates.

#### Admin grid (Whatix AI tab) and assignments

Both admin roles can manage the grid. Regular accounts receive 403 and signed-out requests receive 401. Every row is returned with `receivedBy:{session,phone,main}`.

| Endpoint | Contract |
| --- | --- |
| `GET /api/admin/offline-requirements` | Optional inclusive `from` and `to` dates use `YYYY-MM-DD`. Defaults are the first and last day of the current month in Asia/Karachi. Paged with `page`, `pageSize` and `q` (see [Paged grids](#paged-grids)); `q` matches name, client phone, query and our receiving number. Returns `{from,to,requirements:[{id,name,phone,query,dateReceived,assignedUsers,receivedBy}],…page fields}`, newest date and then highest ID first. Invalid or reversed ranges return 400. Database failures return 503. |
| `POST /api/admin/offline-requirements` | Add a requirement by hand. Body `{name, phone, query, dateReceived, receivedSession}`, all required: name up to 128 characters, client phone 7 to 15 digits as a JSON number, query up to 4,000 characters, a date that is not in the future, and the session of one of our **connected** numbers (its phone is stored as `RECEIVED_BY`). Returns 201 with `{requirement}`. |
| `PATCH /api/admin/offline-requirements/:id` | Same body and rules. Keeping a receiving number that has since disconnected is allowed; choosing a different disconnected one is not. Returns `{requirement}`, 404 if gone. |
| `DELETE /api/admin/offline-requirements/:id` | Deletes the row and its intake context. Returns 204, 404 if gone. |
| `GET /api/admin/offline-requirements/assignees?requirement=ID` | Fetch when editing a row's users. Returns `{session,phone,users:[{id,name,username}]}`: only regular users who hold the number that **received** that requirement, because nobody else could open the client's chat. Without `requirement`, the main number is used. 503 if that number's phone cannot be confirmed. |
| `PATCH /api/admin/offline-requirements/:id/assignees` | Send the complete `userIds` selection and optional `expectedUserIds` from the row before editing. An empty selection clears the assignment. Success returns `{requirement}` with updated `assignedUsers`. Invalid or duplicate IDs return 400, a missing requirement 404, a stale selection 409, and a user without that number 422. |

The database stores `assigned_user` as a JSON array of stable numeric account IDs. An empty array represents an unassigned requirement. The importer also accepts older five-column workbooks. Each grid row resolves eligible IDs to `{id,name,username}` objects. A requirement assigned to a user makes that client one of their contacts **on the number that received it**, alongside their campaign contacts. Removing one grant preserves access through any other applicable grant.

### Paged grids

The admin grids ask for one page at a time with `?page=N&pageSize=M` (default 10, at most 100) and an optional `?q=` search of up to 100 characters (`src/paging.js`). Paged responses add `{page, pageSize, total, pages}`. A page past the end comes back empty with the real total, so the grid can step back. Without `page` and `pageSize`, the full list is returned, which pickers and older callers rely on. Invalid values return 400. Paged endpoints:
- `GET /api/admin/users`: also `?role=user` (regular users only) and `?campaign=<session>&campaignPhone=<digits>` (only holders of that number). Every response includes `summary:{total,online}`.
- `GET …/api/campaign-contacts`: also `?username=`.
- `GET /api/admin/offline-requirements`, within its date range.

### Holding replies while staff are busy

`src/busy-replies.js` covers the time when someone is signed in but has not reached a chat. The offline AI responder still handles the time when nobody is signed in. Both share the same WAHA message WebSocket.

- **When it replies:** a direct message from a customer arrives while the chat is covered, meaning a signed-in admin, the super user, or a regular user it is assigned to can see it. If nobody opens or answers that chat within `BUSY_REPLY_DELAY_SECONDS` (default 1 minute), the customer gets one fixed holding reply ending with the auto-generated footer. The three rotating wordings are along the lines of *"Our representatives are currently assisting other customers and will be with you shortly. We appreciate your patience."* A salaam gets "Wa Alaikum as-Salaam!" first.
- **Follow-up:** if the client writes again while still unattended, they get one warm, apologetic follow-up, for example *"We sincerely apologise for the wait, and thank you so much for your patience…"*. Three wordings rotate in `followUpReplies`. It is sent no sooner than `BUSY_FOLLOWUP_GAP_SECONDS` after the first holding reply, and at least `BUSY_REPLY_DELAY_SECONDS` after the new message. After that, at most one more follow-up goes out per `BUSY_REPLY_COOLDOWN_SECONDS` while the chat stays unattended. Attending the chat resets the cycle, so the next wait starts with the normal holding reply. Each follow-up also moves the client's bell notification to the top.
- **When it stays quiet:**
  - a chat a staff member opened or answered in the last `BUSY_ENGAGED_SECONDS` (the customer already being helped)
  - further messages after the follow-up, until the cooldown has passed
  - groups and the business's own messages
  - the case where everyone who can see the chat signs out before the delay ends (the offline responder then answers new messages)
  - another holding reply within `BUSY_REPLY_COOLDOWN_SECONDS`, unless the chat was attended in between
- **Attended means:**
  - a staff send or read receipt through the `/api/send*` proxy
  - the browser reporting an opened chat with `POST /api/chats/attended {"chatId":"…"}`. The frontend's `markAttended` calls this when a chat with unread messages is viewed in a focused window. The route requires sign-in, returns 204, and returns 400 for anything other than a direct chat ID.

  Linked IDs (`@lid`) are matched to phone numbers through the WAHA lookup.
- **Waiting notifications:** each holding reply that WAHA accepts creates one notification per chat in `src/waiting-alerts.js`, with fields `{id, chatId, phoneNumber, openKey, since}`. The stream `GET /api/incoming-text` delivers them:
  - on connect, a `client.waiting.snapshot` event with the current list
  - live `client.waiting` events as new ones arrive
  - `client.attended` events with `{id}` once a staff member opens or answers that chat, which removes it for everyone

  Each stream only gets notifications for chats its user can see: admins and the super user see all, regular users their assigned numbers. A failed holding reply creates no notification. Notifications are in memory, so a restart clears them.
- **Unread counts:** holding replies are sent directly to WAHA, not through the proxy. They never count as attending the chat, never send a read receipt and never change the frontend's unread badge. That badge counts incoming messages until a staff member opens the chat.
- **Limitations:**
  - State is in memory, so a restart forgets pending holding replies.
  - A reply typed on the WhatsApp phone app, rather than in this app, is not seen as attending the chat.

`tests/coverage.test.js` covers the role rules (admin sees all, regular user sees assigned numbers), fresh offline periods, linked IDs and overlapping refreshes. The session integration test checks that a regular user with the number assigned pauses the AI. `tests/busy-replies.test.js` also covers notifications being created only after a sent holding reply and cleared on attendance, and `tests/coverage.test.js` covers notification visibility per role. `tests/notifications.test.js` runs the real server against a mock WAHA. It checks that the super user receives every waiting client live, a regular user only their assigned client, and a regular user with no assignments nothing. It also checks that attending clears the notification for everyone and that a late connection gets a filtered snapshot. `tests/busy-replies.test.js` covers the delay, single reply per stretch, the engaged ClientA versus waiting ClientB case, cancellation on open, sign-out, linked-ID matching and ignored groups.

### Background broadcasts

**Why the limits are tight (4 December 2026).** The HOPE1 number stopped connecting a few days after one bulk send of about 213 messages to 213 different people. The phone still links, but WAHA never gets past "loading chats" and ends in a 500 / FAILED. The likeliest cause is WhatsApp flagging the number for bulk messages to people who never wrote to it. That is unproven, but it is the risk the limits below are built against. Whatix is sold to a client, so a number lost this way is a support incident. The official WhatsApp Cloud API remains the durable route for real marketing volume.

Limits (`src/broadcasts.js`):
- **At most 30 recipients per broadcast** (`BULK_MAX`; it was 50 until later on 4 December 2026, lowered at the owner's request). More returns 400 "A bulk message can go to at most 30 people at a time. Choose fewer recipients."
- **3 unfinished broadcasts per user** at a time (a fourth returns 429).
- **A daily limit per WhatsApp number**: distinct people reached by bulk messages from that number in the last 24 hours, counted across every user of the number. The default is 100 (`DEFAULT_DAILY_LIMIT`). Set it with `BULK_DAILY_LIMIT_PER_NUMBER`; values below 30 (`BULK_MAX`) or non-integers fall back to 100. Someone already reached in the window does not count again.
  - A send that would go over returns 429 with `Retry-After` and `{error,limit,used,remaining,resetAt}`, and the error names how many more new people the number may reach today.
  - The window slides: `resetAt` is when the oldest counted broadcast turns 24 hours old.
  - Job records are kept after completion, which is what makes the count possible.
- For a regular user, every recipient must be one of their contacts on that number.

**Known gap.** The direct-send flow (10 or fewer recipients, sent by the browser) does not count toward the daily limit. It still gets the never-messaged warning in the browser and the 120 sends per minute limit.

`GET /api/broadcasts/allowance` returns `{limit,used,remaining,resetAt,maxRecipients}` for the open number, with `Cache-Control: no-store`. The browser shows it in the recipient picker.

`POST /api/broadcasts/check` takes `{recipients:[…]}` (1–50, phone digits or `@c.us`/`@lid` ids; 400 otherwise). It returns `{checked,neverMessaged,unknown}`, each in input order:
- `neverMessaged`: people who have never written to this number.
- `unknown`: people whose history could not be read. The browser treats them like never-messaged.
- The route needs the number connected (409 otherwise; 502 if WAHA fails).
- The number gate checks it like `/broadcasts`, so a regular user may only check their own contacts.
- The logic is in `src/recipient-history.js`:
  1. Read the chat list once (`chats.get`), which knows both the phone and linked (`@lid`) id of each chat.
  2. A recipient with **no chat at all is never-messaged without being probed**. Reading messages of a chat that does not exist makes WEBJS create an empty "phantom" chat.
  3. A chat whose last message is from the customer (and is not a system row) counts as having written.
  4. Any other chat gets one read of its last 20 incoming messages (`filter.fromMe=false`, no media), at most 6 in parallel.
  5. "Has written" answers are cached (up to 5,000 keys) until the number is removed (`app.forget`). "Never" answers are not cached, so a reply shows at once.

Use the existing direct-send flow for up to 10 distinct recipients. For larger audiences, authenticate and send one POST to `/api/broadcasts` with a client-generated UUID `id`, an ordered `recipients` array, a `kind` (text, document, image, video, or voice), and `text` (message or caption). Media includes one `file` with filename, mimetype, and either Base64 data or an HTTP(S) URL. Video and voice accept boolean `convert`. **Albums (16 December 2026):** instead of `kind`/`text`/`file`/`convert`, a body may carry `parts:[{kind,text,file,convert}, …]` (1–10, `MAX_PARTS`), and the whole album is then one job; see [Bulk albums as one job](#bulk-albums-as-one-job-16-december-2026). Use the existing upload size check. For URL media, the backend downloads the link once when the job is accepted (public addresses only, see [Security hardening](#security-hardening)) and the job keeps the downloaded data, so the link need not stay up. Pass the reviewed membership snapshot. Numeric recipients and equivalent PN chat IDs are normalized and deduplicated. LIDs remain separate identities; resolve known aliases in the existing audience picker before counting.

POST returns 202 with a progress snapshot. Retry an uncertain submission with the identical UUID and payload. A conflicting reuse returns 409; invalid requests and audiences of 10 or fewer return 400. Poll authenticated `GET /api/broadcasts/:id` from the owning account. It returns 404 for unknown or other owners' jobs. Both responses contain id, status (queued, sending, waiting, completed, completed_with_errors), total, processed, sent, unsuccessful, nextBatchAt (Unix milliseconds or zero), and results in submission order. Each result has canonical chat ID `number`, boolean `ok`, optional receipt `id` and numeric `ack`, or an error. Sent counts WAHA HTTP acceptance. Delivery/read state comes from the usual acknowledgements.

The worker processes jobs FIFO, one recipient at a time in randomly sized chunks of 10–15, with a potentially smaller final chunk. A fresh random delay of 10–15 minutes begins after each nonfinal chunk (so 30 people take up to about 30 minutes). Work continues after browser close and logout. The worker checks for a banned/deleted sender before processing each chunk. Keep the backend and WAHA running and persist the Whatix SQLite database. A restart resumes from the saved position and deadline. An interrupted, unconfirmed send is recorded as unsuccessful without resending. Payloads are deleted after completion. Job IDs, recipient lists and receipt results remain on disk for history and duplicate prevention. Run a single backend process against this database.

### Incoming call notifications

Only admins and the super user receive incoming call notifications and can decline calls for the configured WAHA session. While a browser has the authenticated `GET /api/incoming-text` stream open, the backend listens for WAHA call events. The named SSE event `call.received` contains `{id,phoneNumber,isVideo,isGroup}`. The phone number is an international string with a leading plus or null. For a linked ID, the banner can appear immediately and a second event with the same call ID supplies the number if WAHA resolves it. Upsert by ID. Reconnecting streams receive calls still tracked in memory.

Send `POST /api/calls/decline` with JSON `{"id":"<call id>"}` and the signed-in user's cookies. The backend gets the original caller and session from server state. A 202 means WAHA accepted the decline signal. Show “Decline requested” and allow retry while the call remains visible. A 204 means the tracked call ended while the request was in flight. A 409 means the call is unavailable, a 400 indicates invalid input, and a 502 means the decline could not be confirmed. Concurrent declines share an in-flight request. The SSE event `call.ended` contains `{id}` and dismisses the banner for every connected user after a WAHA accepted/rejected event or a 60-second local timeout. WEBJS emits a synthetic rejection marked `_data.api=true` when it sends the signal. The backend ignores this local acknowledgement. The timeout only clears the notification. Call state is ephemeral, and calls missed while every browser was disconnected have no replay.

The mock WAHA integration test exercises call subscriptions, session filtering, caller numbers, linked-ID resolution, acceptance elsewhere, decline authentication, upstream failure, retry, and final dismissal.

### Voice notes

Voice notes use authenticated POST /api/sendVoice with session, chatId, a Base64 file object and the WAHA convert flag. Live direct-chat audio and push-to-talk messages emit kind=voice. History uses the same media classification in the frontend. Recording creates a local draft for preview before explicit send. Ogg/Opus is preferred; other supported MediaRecorder formats request WAHA conversion.

### Sent-message deletion

For direct-chat sends with a usable WAHA receipt, the backend records the app account's numeric ID and destination in SQLite, under the `sent` namespace of `app_records`. These session-scoped records contain no message bodies. Include these records in database backups. Earlier sends and messages sent outside the app have no verified app owner.

Authenticated clients call `POST /api/messages/deletion-state` with `{"ids":[...]}` (up to 100 WAHA receipt IDs). The response contains `messages` with `id`, `mine`, `hidden`, and `revocationRequested`. Apply this state when merging WAHA history and local IndexedDB rows. Raw WAHA history retains its existing pagination and shape.

`DELETE /api/messages/:id` accepts JSON with `scope` set to `me` or `everyone`. The server checks the authenticated account against the original send receipt. Personal hiding persists only for the sender. Global revocation uses the recorded chat and the server-configured session. A 200 response includes the updated flags. WAHA acceptance does not confirm removal from every device. Unknown or unowned IDs return 404, a declined revocation returns 409, and service or storage failures return 502/503.

### WhatsApp Business labels

In the chat UI these are called **campaigns** ("Manage campaigns", "Delete campaign…"), and the error messages these routes return say "campaign" too. The API, WAHA and the WhatsApp Business app still call them labels.

WAHA stores the labels themselves. `src/business-labels.js` creates labels and adds contacts to them, `src/label-import.js` previews Excel imports, and `src/label-deletion.js` deletes labels and keeps the change history that browsers apply to their saved conversations.

**Labels for the CRM board (7 December 2026).** `src/label-board.js`, served per inbox as `GET /api/label-board` (and `/api/inboxes/:name/api/label-board`), answers every business label of the number with the customers carrying it: `{at, labels:[{id,name,color,colorHex,total,failed,members:[{phone}|{lid}]}]}`.
- **One copy per number, shared by everyone**, kept 30 s; requests arriving together share one read. WAHA is asked once for the labels and once per label, 4 at a time, however many boards are open.
- **Members** are direct chats only (groups are left out). A linked ID whose phone is known becomes that phone, so a customer listed under both is one member. Phones come from what the chat list already knows (`chats.phoneOfLid`, no request); the rest are looked up here, at most 150 per read, and remembered (a miss is retried after 10 minutes).
- **Bounded:** 60 labels, 3,000 members of each; `total` is the whole count.
- **A regular user** (`boardView` with `req.campaign`) gets only the labels of their grant and only their own customers; `total` stays the label's size, a count and never who. The campaign gate lets `/label-board` through for this reason only.
- **Never across phones:** the copy belongs to the phone paired when it was read and is checked again after reading, as for the chat list. `reset()` on a `session.status` event and when a number is removed forgets it, linked IDs included.
- **Kept current:** any successful write under `/api/business-labels` (create, add contact, delete) drops the copy (`stale()`). A change made in the WhatsApp app shows within 30 s.

**Last chat activity in the board answer (7 December 2026).** For the app's shared date range, `GET /api/label-board` now adds `at` (seconds) to each member, `clientActivity` (`{phone: seconds}` for the customers assigned on this number: a regular user's own, for an admin everyone's) and `stamp`. The times come from the shared chat list in memory (`chats.lastActive(phone)`, `lastActiveChat(id)`, new in `src/chat-list.js`; never a WAHA request), read at answer time so the board's 30 s copy never shows an old time. If nobody has opened the chat list yet it is built, and the board waits at most 4 s for it. A regular user still gets only their own customers. The date filtering itself is done in the browser. The messages proxy already passes WAHA's `filter.timestamp.gte/lte` query through. 142 tests pass (one new in `tests/label-board.test.js`).

**Whatix's own copy of WAHA data, stage 1 (7 December 2026).** WAHA stays the only gateway, so the plan is to make the database the source of truth and WAHA a feed into it, in stages. Stage 1 is in: `src/message-store.js`, schema version 18 (`wa_contacts`, `wa_messages`), one store per inbox.
- **Contacts:** the phone behind a linked ID is saved the first time it is learnt (WAHA lookup, the chat's messages, or WAHA's list on the board) and answered from the database afterwards, also after a restart (`lidPhoneOf` in `server.js`; the board's `knownPhone` and `onLearn`).
- **Messages (collected only):** every `message` and `message.ack` event of the live connection, and every message sent through Whatix, is queued in memory and written in the background. **No screen reads from this copy yet**: chat list, history, board and sending work exactly as before.
- **Live traffic is never held up:** `observe()` and `saw()` only queue and return; writes are one transaction per batch (200 rows, every 400 ms) on a second database connection (`storeDb`; the same file, WAL), so a batch never queues in front of a sign-in or a send. The queue is bounded (5,000; the oldest are dropped and counted) and a failed write is counted, never retried in a loop.
- **Bounded and private:** text up to 65,536 characters, details up to 16 KB, media never stored (only its type and file name, no link). Rows carry session and paired phone (`account`); they are read only for the phone paired now and erased with the number (`app.forget` calls `store.erase()`). Message text is now at rest in the database file (mode 0600), which it was not before; `MESSAGE_STORE=off` switches the copy off.
- **Indexes:** primary key (session, account, message_id) for upserts and receipts; `wa_messages_chat` (session, account, chat_id, ts DESC, message_id DESC) so a page of history is one short range scan at any size; paging is by cursor (`page(chatId,{before:{ts,id},limit})`), never by offset.
- **Known gaps, for stage 2:** ~~the live connection to WAHA is open only while someone has Whatix open~~ (closed 9 December 2026: see [Always listening and catch-up](#always-listening-and-catch-up-9-december-2026)). Messages typed on the phone itself are not in the `message` event; the catch-up reads them for chats active during a gap, but not while listening. Stage 2: catch-up after a gap and a first backfill per chat, then history served from the database with WAHA as fallback. Stage 3: chat list and search from the database. No retention limit yet.
- **Checked:** `tests/message-store.test.js` (6): batching, one row per message with receipts never going backwards, bounds, a failing database, isolation between phones and sessions, erasure, linked IDs known after a restart. On the 127.0.0.1 stack: 300 customer messages in one burst were all stored (0 dropped, 0 failed) while a send through Whatix took its usual time. 141 tests pass.

**Board cards showing "WhatsApp ID" instead of the number (fixed 7 December 2026).** Two causes in `src/label-board.js` and its wiring. (1) `server.js` called `board.reset()` on every WAHA `session.status` event; those come often, and each one wiped every resolved linked ID and discarded the read under way, so cards kept falling back to the linked ID. Status events now call `board.stale()` (labels are read again, linked IDs are kept); linked IDs are forgotten only when `get(account)` sees another phone on the session, or on `reset()` (number removed). (2) Linked IDs were looked up one request each, at most 150 per read. Before that, the board now reads WAHA's whole list of known linked IDs (`GET /lids?limit=1000&offset=`, up to 10 pages, at most once a minute, only IDs on the board are kept), then asks one by one for the rest (up to 300 per read). A WAHA without that list, or a failed page, falls back to the one-by-one lookups. Memory: at most 20,000 linked IDs per number. Not reproduced against the real WAHA (it was not reachable from the development machine); covered by `tests/label-board.test.js` (stale keeps linked IDs, another phone forgets them, the list is used first and read once a minute). 133 tests pass.

**Linked IDs WAHA cannot look up (7 December 2026).** After the fix above some board cards still showed "WhatsApp ID": WAHA's `/lids` lookup has no phone for them. `linkedPhone` (`src/offline-requirements.js`) now tries that lookup first and, when it has no answer, reads the 5 newest messages of the linked-ID chat (`downloadMedia=false`, 8 s limit) and takes the other side's phone from the address WhatsApp sends beside the linked ID (`peerPhone`: `key.remoteJidAlt`; `Info.SenderAlt` or `key.senderPn` of a received message; `Info.RecipientAlt` of a sent one). Our own number is never accepted. Both the CRM board and the chat list use it (`lidPhoneOf` in `server.js`), so a resolved card and its chat row agree. Cost: one extra read per linked ID WAHA cannot resolve, not repeated for 10 minutes on a miss and never after a hit. A linked-ID chat whose messages carry no phone still shows as a WhatsApp ID. Tests: `tests/linked-phone.test.js` (2). 135 tests pass. Not run against the real WAHA.

**Changing a customer's labels (7 December 2026, later).** `POST /api/business-labels/chat-labels` `{contactId, add:[ids], remove:[ids]}` (`src/business-labels.js`), used by the CRM board to move a customer between labels or give them several. WAHA replaces a chat's whole label set, so the set is read first and only the named labels change (labels the caller cannot see stay). Added labels go on the customer's own chat (checked to exist on WhatsApp, each label checked to be an active business label); removed labels are taken off every chat ID known to be that customer (`chats.idsFor` plus `board.idsOf`, the linked IDs the board resolved), at most 4 IDs. Changes to one customer run one after another. Answers `{chatId, status:'changed'|'unchanged'}`; at most 20 labels per list. A regular user (`campaign-access.js` gate) may use it only for a customer assigned to them and only with labels of their grant (403 otherwise), paced by the same limiter as adding to a label. A success marks the board copy stale. The board answer now carries `account` (the number's phone) for admins only.

**Board label moves that jumped back (fixed 8 December 2026).** A customer moved between label columns (drag or tick list) went back to the old column 2 to 3 s later. WhatsApp accepts `PUT /labels/chats/:id` at once but applies it a moment later, and its list of a label's chats (`GET /labels/:id/chats`, what `label-board.js` reads) lags further, so the board read right after the save still showed the old label. Three changes:
- `chat-labels` (`src/business-labels.js`) puts added labels on the chat that carried a removed one (often the customer's `@lid` chat), not always on the phone chat, so a move happens within the chat WhatsApp shows the customer under. With nothing removed they still go on the customer's own chat.
- Each written chat is read back (`confirmWaits`, by default 0 / 300 / 700 / 1500 ms, at most about 2.5 s) until it shows the change. Unconfirmed: 409 "WhatsApp has not confirmed the label change yet", and the board puts the card back, instead of answering "done".
- On success the route calls `changed(contactId, add, remove)`, wired in `server.js` to `board.applied()`. The board keeps the change per customer (at most 500, each at most 2 minutes) and lays it over every answer (`overlay`; the copy itself is not changed) until a fresh read from WhatsApp agrees (`settle`, label by label; a failed label read settles nothing). After 2 minutes WhatsApp's word stands. Forgotten on `reset()`. Cost: no extra WAHA requests besides the read-backs; the overlay is a pass over the labels only while changes are pending.
Tests: `tests/chat-labels.test.js` (a move stays on the linked-ID chat; the answer waits for a lagging WAHA and tells the board; a change WAHA never applies gives 409 and tells nothing) and `tests/label-board.test.js` (shown at once, settled when WhatsApp agrees, given up after 2 minutes, forgotten on reset). 159 tests pass. Not reproduced against the real WAHA (not reachable here); checked in Chrome on the 127.0.0.1 stack with a mock whose label lists lag by 6 s.

**Board load speed (8 December 2026).** The Board waited on WhatsApp far too often. Causes:
- The server copy was dropped every 30 s, on every WAHA `session.status` event (frequent) and after every label write, and the next request waited for a full re-read of every label.
- Linked-ID lookups (up to 300, one by one) ran inside that read.
- With the chat list not yet in memory, `/api/label-board` waited 4 s and then answered without last-activity times. So the Today filter stayed empty until the next 30 s poll.

Changes:
- `src/label-board.js` is stale-while-revalidate. After the first read of a phone, `get()` always answers at once from the last copy. An expired or `stale()` copy is read again in the background, one read at a time; a `stale()` during a read gives one more read after it. A failed background read keeps the last copy and is retried after `retryMs` (5 s). Only the very first read of a phone is waited for.
- Linked IDs get `lookupBudgetMs` (1.5 s) inside a read. The rest are resolved behind the answer (`asking` stops duplicate lookups), and members are worked out again from the raw chat IDs (`shape`, cached per read and per resolved count).
- Answers carry `rev` (part of `stamp`) and `settling: true` while a read or lookups are under way.
- The route no longer waits 4 s. If the chat list of this phone is not in memory (`chats.has(account)`, new in `chat-list.js`), its read is started and waited for 600 ms at most. Then the answer has `activityPending: true`, and its stamp ends in `|pending`.
- Each inbox reads its chat list and board once in the background 5–25 s after start (random spread; off with `NODE_ENV=test`), so the first person to open the Board does not wait either.
- New `board.idle()` (tests).

Tests: 2 new in `tests/label-board.test.js`: a slow WhatsApp does not hold the answer, and slow linked IDs are resolved behind it. The existing ones wait with `idle()`. 161 pass.

Checked in Chrome on the 127.0.0.1 stack, with a mock whose label reads take 2.5 s and chat list 3 s:
- First open after start: 3.3 s.
- After the copy expired: 30 ms after clicking CRM, today's card at 70 ms.
- With a 9 s chat list: columns at 1.0 s with the activity note, today's card at 9.2 s (was about 34 s).

**A campaign's chats a page at a time (8 December 2026).** Choosing a label in the Chat tab's Campaign picker took a minute or more on a large label. The browser read every chat of the label from WAHA, then looked up each linked ID itself (six at a time), and showed nothing until all were done. New `GET /api/label-chats/:label` (per inbox, also `/api/inboxes/:name/api/label-chats/:label`):
- **Source:** the board's shared copy (`board.get`: members already merged and resolved, see above) and the shared chat list's rows (`chats.rowsOf(ids, account)`, new in `src/chat-list.js`). Nothing is asked of WAHA per request or per page; the label is read at most once per board copy.
- **Order:** newest activity first. A customer's time is the newest of all their chats on this number: their phone chat and every linked-ID chat known to be them, whether the chat list or the board learnt it (`customerChats`, `lastActiveOf`, `newestChatOf` in `server.js`; `/api/label-board`'s `at` now uses the same). Customers with no known time come last, known phones before bare linked IDs.
- **Paging:** `?limit=` 1–50 (default 20) and `?offset=` 0–100000; anything else is 400. The answer is `{members, chats, recent, phones, total, count, next}`. `members` holds the customer keys (phone digits or `<digits>@lid`). `chats`, `recent` and `phones` are the same shapes as `/api/chat-list`, so the browser takes them in the same way. `phones` also names the phone of each linked-ID chat listed, including those only the board resolved. `count` is how many of the label's chats this person may see, `total` how many carry it, and `next` is the next offset or `null`.
- **While starting up:** if this phone's chat list is not in memory, its read is started and waited for 600 ms at most, and the answer has `activityPending: true`. While that list is being built, its rows read so far already answer `lastActiveChat` and `rowsOf` (the build keeps an `index`), so the newest chats come first even then.
- **`?all=1`:** every member key at once, `{members, total}`. The campaign composer and the send-time membership check use it (frontend `labelAudience`), so they need no browser-side lookups either. Trade-off: these used to read WAHA live on each check. They now use the board copy, refreshed in the background about every 30 s. A label change made in Whatix counts at once (`applied` overlay); one made directly on the phone can take up to about 30 s to count.
- **Access:** a regular user gets only their own customers (`boardView` with `req.campaign`), and `total` stays the label's size, a count and never who. The campaign gate lets `/label-chats/<id>` through only for a label in the user's grant (`labelAllowed`), otherwise 403. Errors: 404 for an unknown label, 502 when the label could not be read, 409 when the number is not connected or changed meanwhile.
- **Cost:** memory only. One sort of the label's members per request (about 1 ms for 1,300 members); every lookup is a Map read.

Tests: new `tests/label-chats.test.js` covers newest-first pages of 20 across 45 customers (linked IDs resolved and timed), `all=1`, WAHA asked nothing for a further page, bad requests, an unknown label, a regular user seeing only their two customers with the label's total, and a label outside their grant giving 403. 163 pass. Checked in Chrome on the 127.0.0.1 stack with a 1,301-customer label (300 linked IDs, mock lookups taking 300 ms each): first 20 rows at 0.1 to 0.7 s after choosing it (2.1 s right after a server start, while the chat list was still being read), then 20 more per scroll in 0.05 to 0.3 s.

**Self-assign (7 December 2026, later).** `PUT /api/campaign-contacts/self` `{phoneNumber}` (admin roles, `X-Campaign-Phone` required): the signed-in admin or manager takes the customer; everyone else on the number loses it, progress kept (`campaignStore.selfAssign`, sharing `moveTo` with `reassign`). The admin gets a `campaign_grants` row of their own the first time. That row gives no access (admins open numbers by role and realm) and is never offered as a holder: `grants()` and `userIdsFor()` return regular users only, and `reassign`/`POST campaign-contacts` still refuse an admin's username (422). It goes with the number, the account, a realm move, and on demotion to regular user (`dropAdminGrants`, called from the account update). CRM (`crm.js`): an admin's client lists, number lookup and `clientOf` now cover every account of their realm they may see (admins included), and the user filter lists the admin first as "(me)". No new table or index.

**Chat IDs of one customer.** `GET /api/chat-ids/:phone` (admin roles, per inbox) returns `{ids}`: `<phone>@c.us` and every linked ID the chat list knows to be that phone (`chats.idsFor`, from memory, no WAHA request). The pop-up chat windows read the conversation under each. A regular user is refused by the campaign gate; their chats are always addressed by phone.

**Excel import preview.** `POST /api/business-labels/import-preview?project=<type>` takes the raw bytes of a `.xlsx` workbook (`Content-Type: application/octet-stream`, up to 10 MB). It writes nothing; the browser then adds the returned numbers to a label one at a time. The workbook first passes the unpacked-size guard in `src/xlsx-guard.js` (413 when it unpacks to more than 50 MB).
- **Project types:** `project` must be one of `SHP(Single Unit)`, `Water Bottles`, `HDHP(Full Share)`, `Gaza Water Tank Units` or `Gaza Food`.
- **Header row:** every worksheet is scanned for a row with both a `Contact Info` and a `Project Type` header. Matching is case-insensitive and ignores spacing.
- **Rows and numbers:** rows whose project type matches are read. A contact cell can hold several numbers separated by commas, semicolons, slashes, pipes or line breaks. Spaces, brackets, dashes and a leading `+` are removed, and only 7- to 15-digit international numbers are kept, without duplicates.
- **Response:** `{numbers, matchingRows, skipped}`, where `skipped` counts tokens that were not valid numbers.
- **Errors:** an empty upload returns 400. An unknown project type, an unreadable file or a missing header row returns 422.

**Deleting a label.** Admin roles only. `GET /api/business-labels/:id/deletion-preview` returns `{chats:[chatId,…]}`, the label's current member chats. `DELETE /api/business-labels/:id` takes `{scope}`:

| Scope | Effect |
| --- | --- |
| `label` | Deletes only the label. Chats and messages stay. |
| `history` | Deletes the label and records the change, so every Whatix browser clears that label's saved conversation. The WhatsApp chats stay. |
| `chats` | Deletes every member chat from the connected WhatsApp account, including chats that also carry other labels, then the label. This affects everyone using that account. The request must include `expectedChats`, the list from the deletion preview. |

How a deletion is guarded and retried:
- **Changed membership:** if the members no longer match `expectedChats`, or new chats join while deleting, the request returns 409 asking for a fresh review.
- **One at a time:** a deletion already running for the label returns 409. So do contact additions to it (`POST /:id/contacts`) during a deletion, and a deletion while contacts are being added.
- **Partial failure:** progress is recorded per chat. A failure returns 502 with the number of chats already deleted, and retrying the same scope resumes. A label that is already gone counts as done when its recorded scope matches.
- **Success:** returns `{deleted}`, the number of chats removed.

**History changes.** `GET /api/business-labels/history-changes` returns:
- `labels`: deleted labels with their scope and time
- `chats`: deleted chats with their time. For regular users, only chats they can see.
- `personalChats`: chats the caller removed from their own list. Always `{}` for regular users.

Browsers use this to hide or clear their saved history. All of it is stored in SQLite `app_records`, scoped to the WAHA session.

`tests/label-import.test.js` covers project filtering across worksheets and confirms the preview makes no label writes. `tests/label-deletion.test.js` covers the three scopes, membership changes and retrying after a partial deletion.

### Team chat between app users

`src/team-chat.js` runs a WebSocket at `/api/team-chat` on the same HTTP server, so signed-in app users can message each other in real time. This is separate from WhatsApp: nothing goes through WAHA.

**One "online" and a ranked order (8 December 2026).** The report: in an Outsider's realm the Users list said a Manager was online while the team chat said offline. The Users list counted any live sign-in (a session), which lasts after the tab is closed or the computer sleeps, until logout or the idle timeout. The team chat counts only an open app (a team-chat WebSocket). Now both use the team chat's answer:
- `teamChat()` returns `isOnline(userId)`.
- `userProfile()` in `server.js` adds `online` (signed in and `isOnline`; through `appOpen`, set right after the team chat starts).
- `/api/admin/users` summaries give `online` (app open) and `signedIn` (any session).

Order: `directoryOrder` ranks Super Admin, the realm owner (Outsider: Main Admin), admins (Managers), then regular users (Agents) (`rankOf`). Within a rank it puts online first, then signed in, then by name. This applies to a realm's own list and to each Outsider's `members` in the Super Admin's list. Before, an Outsider and their Managers shared the "admin" rank, so a Manager could come first by name or sign-in.

Team-chat contacts and `me` now carry `tier` (`super`, `main`, `manager`, `agent`, `admin`, `user`; `tierOf` in `team-chat.js`) instead of nothing about the account's place. Still only `id, username, name, role, tier`, plus `online`.

Test: `tests/team-presence.test.js` (real server): both lists agree as the app is opened and closed, the order Main Admin > Manager > Agents holds even when the names sort the other way, and only those fields are sent. `tests/realms.test.js` now expects `online:0, signedIn:1` for a sign-in with no app open. 162 tests pass.

**No database.** Messages are never written to SQLite or any file.
- **Online recipients** (at least one open chat socket) get a message immediately.
- **Offline recipients:** the message waits in this backend process's memory, up to 500 per recipient, oldest dropped first, for at most 7 days. When they next connect, it is sent to them after `hello` with `waited:true` and then dropped, so it is handed over only once.
- **The sender, if connected,** then gets a `delivered` frame.
- **What loses waiting messages:** a backend restart. Deleting the account discards its queue.

**Who can message whom.** The server checks every recipient against the account directory, online or not:

| Sender | Can message |
| --- | --- |
| Super user, admin | Any other account. One message to several recipients at once is allowed, but only to regular users. |
| Regular user | Admins, one recipient per message. They also see and can answer the super user, but only in a conversation the super user started with them. |

**Super user conversations.** Regular users' contact lists never include the super user.
- When the super user sends a message to a regular user, directly or in a group, that user is added to the in-memory `opened` set. Their browser gets a fresh `contacts` list that includes the super user, before the message itself.
- When the super user closes the chat window, the client sends `{type:"close", with:userId}`. The server:
  - removes the user from `opened`
  - discards the super user's messages still waiting for them
  - sends them `{type:"conversation-ended", id:superUserId}` and a contacts list without the super user, so their client removes the thread
  - sends `{type:"conversation-ended", id:userId}` to the super user's other tabs so they close the window
- After that, the regular user's sends to the super user get "You can only message admins."
- On reconnect, the super user's `hello` includes `conversations:[userIds]` still open, so they come back as minimised windows and can be closed.
- A backend restart ends all of these conversations.

Banned accounts are left out of the directory. The role comes from the live session (`roleOf`), so a role change, which revokes the session, takes effect on the next connection.

**Connection and authentication.**
- The upgrade request must carry a valid `wa_access` cookie for the current session. Otherwise it gets HTTP 401. An `Origin` header other than `FRONTEND_ORIGIN` gets 403. A missing Origin is allowed, as for HTTP requests. Any other upgrade path gets 404.
- After the upgrade, the socket is tied to the sign-in session through `session.streams`, not to the 15-minute access token. Logout, idle expiry, ban, deletion, rename, password reset or an admin flag change all close it. Close code 4001 means `admin_revoked`, and 4000 means any other session end.
- One account can have several sockets (browser tabs). Messages go to every tab, and a message sent from one tab also appears in the sender's other tabs.
- A ping every 30 seconds drops connections that stop answering. Limits: 64 KB frames, 4,000 characters per message, 500 recipients, and 30 sends per 10 seconds per socket.

**Daily reset at 21:00 Pakistan time.** Every day at 16:00 UTC (PKT is UTC+5 with no daylight saving), a timer in `src/team-chat.js` (`nextReset`) wipes all chat state so the network starts clean:
- messages still waiting for offline users
- open super-user conversations
- read-receipt records

Every connected browser gets `{type:"reset", at}` and a fresh contacts list (so the super user disappears from regular users' lists). The browser clears its conversations, windows and chat notifications. `hello` carries `resetAt`, the time of the last reset, so a tab that was disconnected at 21:00 clears its old conversations when it reconnects. The timer reschedules itself after each run.

`tests/team-chat-reset.test.js` covers:
- the 21:00 PKT timing, including exactly 21:00, after midnight and the year boundary
- a reset dropping waiting messages and conversations
- regular users losing the super user again after a reset

**Message states** shown to the sender:
- **sent:** one tick. The server accepted the message and it is waiting for an offline recipient.
- **delivered:** two grey ticks. It reached the recipient's browser, either at once (`sent.delivered`) or later (`delivered` frame).
- **read:** two blue ticks. The recipient opened it (`read` frame).

For read receipts, the server keeps an in-memory map of message ID to sender and readers still pending, capped at 20,000 entries (oldest dropped). It never keeps the text. So a client can only mark as read messages that were really sent to it, and only once. Receipts are not queued: a receipt for a sender who is offline is dropped, since their conversation view is gone anyway.

**Protocol** (JSON text frames):

| Direction | Frame |
| --- | --- |
| server → client | `{type:"hello", me:{id,username,name,role}, contacts:[{id,username,name,role,online}]}` right after connecting. `contacts` is only the accounts this user may message. |
| server → client | `{type:"presence", id, online}` when a contact opens their first socket or closes their last. |
| client → server | `{type:"roster"}` asks for a fresh list and gets `{type:"contacts", contacts}`. |
| client → server | `{type:"send", clientId, to:[accountId,…], text}` |
| server → sender | `{type:"sent", clientId, id, at, to, delivered:[ids], queued:[ids]}`. `queued` lists offline recipients whose copy is waiting. |
| server → sender | `{type:"delivered", id, to}` when a waiting message reaches recipient `to` on sign-in. |
| client → server | `{type:"read", ids:[messageId,…]}` (up to 500) once the reader has the messages open on screen. |
| server → sender | `{type:"read", ids, by, at}` read receipt. Sent once per message and reader, and only for messages actually sent to that reader. |
| client → server | `{type:"close", with:userId}` from the super user, ending a conversation with a regular user. |
| server → client | `{type:"conversation-ended", id}`. For a regular user, `id` is the super user and the conversation disappears. For the super user's other tabs, `id` is the regular user whose window closes. |
| server → recipients | `{type:"message", id, from:{id,username,name,role}, to, text, at, group, waited?}`. `group` is true when sent to several people. `waited` is true for a message held while they were offline. `at` is the original send time. |
| server → client | `{type:"error", clientId?, error}` for a refused send (permission, empty or too long text, rate limit) or a contacts failure. A refused send delivers to nobody. |

**Limitations.**
- The online map and the waiting messages live in this backend process, so a restart loses waiting messages and the chat assumes the single-process deployment the sessions already require.
- A reverse proxy must forward WebSocket upgrades (`Upgrade`/`Connection` headers) for `/api/team-chat`.
- A display-name change through `PATCH /api/admin/users/:id` applies to that user's later messages straight away, but other users' contact lists update only on their next `roster` request or reconnect.

`tests/team-chat.test.js` runs the real server and real WebSocket clients:
- refusal of unauthenticated and cross-origin upgrades
- role-filtered contact lists and presence
- a group send to two online users and one offline user, which is queued
- queued messages handed over when the offline user signs in (once, not again to a second tab), with `delivered` sent to the sender
- regular users replying to an admin
- regular users not seeing or messaging the super user until the super user writes, then seeing them, and losing them again (`conversation-ended`) when the super user closes the chat
- read receipts sent once, and ignored for unknown message IDs
- the super user's `hello` listing conversations still open
- refusal of regular-to-regular messages (including to offline users), regular multi-sends and group sends that include an admin
- logout closing the socket with 4000

### Assignment notifications

`src/assignment-notices.js`. When an admin or the super user assigns something to a regular user, the user gets a notice in the header bell. The notices are saved, so a user who was signed out finds them at their next sign-in. There are three kinds (`type`):

| Type | Written when | Fields beyond `{id, type, session, campaignPhone, assignedBy:{username,name,role}, at}` |
| --- | --- | --- |
| `contact.assigned` | A customer is assigned on a number (Assign Contacts or the chat's assignee menu). | `phoneNumber` |
| `number.assigned` | The user is granted a WhatsApp number (Assign WA Num). | none |
| `requirement.assigned` | The user is added to a Whatix AI requirement's assignees. | `requirementId`, `name`, `phoneNumber` (the customer); `session` is the number that received it |
| `reminder.shared` | An admin adds, updates, completes or reopens a reminder about one of the user's clients (see [Client progress and reminders](#client-progress-and-reminders-dashboard-kanban-calendar)). | `phoneNumber`, `reminder:{id, change, action, dueDate, dueTime, note}` with `change` one of `added`, `updated`, `done`, `reopened`. One notice per reminder: the latest change replaces the earlier one. Deleting the reminder, or moving it to another client, takes the notice back. Dismissing removes it; it never makes the chat "New". It stays valid only while the reminder exists, is still about that customer, and the user still holds them. |

**Lifecycle.**
- A notice **about a customer** (`contact.assigned`, `requirement.assigned`) has two lives. It shows in the bell until the user dismisses it there; after that it is kept as `hidden:true`. It also shows as the chat's **"New"** tag until the user opens that customer's chat on that number, which removes it for good.
- A `number.assigned` notice is removed when dismissed.
- The same subject assigned again (`noticeSubject`: type, session and requirement ID or phone) replaces its earlier notice, so the list never repeats one subject.
- A notice that no longer holds is dropped when the list is next read (`currentNotices` in `server.js`): the customer was moved or unassigned, the grant was taken away, or the user was removed from the requirement.
- Storage: per username in the `assignment-notices` namespace of `app_records`, as a JSON list, newest first, at most 300 per user.

**Delivery.** Notices belong to the user, not to one number, so every open `/api/incoming-text` stream of that user carries them, whichever number it shows:
- `assignment.snapshot`: the current list, right after the stream connects
- `assignment.added`: a new notice
- `assignment.hidden`: `{ids}` dismissed in the bell (in this tab or another)
- `assignment.removed`: `{ids}` gone for good

| Endpoint | Contract |
| --- | --- |
| `GET /api/assignment-notices` | The caller's own notices that still hold, without dismissed ones: `{notices}` (`no-store`). Used by the bell while no WhatsApp inbox is open (the inbox stream carries them otherwise). Notices are kept per account, so each realm's people read only their own; `tests/realm-isolation.test.js` checks that every notice comes from the account's own realm and numbers. |
| `DELETE /api/assignment-notices/:id` | Dismiss one notice. 204. |
| `DELETE /api/assignment-notices` | Body `{ids:[…]}` (1 to 200 UUIDs) dismisses a group; with no body, all of the caller's notices. 400 for invalid IDs, 503 if it cannot be saved. |
| `POST /api/assignment-notices/opened` | Body `{session, phoneNumber}` (phone as a digit string). The user opened that customer's chat: its "New" tag and bell entry go. 204, 400 for invalid input. |

`tests/assignment-notices.test.js` covers it.

### Personal customer names

`src/contact-aliases.js`. A user can give customers their own names ("Hassan - website") to tell their chats apart. The names are **private to that user**: nobody else sees them, and nothing is sent to WhatsApp or changed for other staff. A customer is the same person on every number, so a name is kept per phone, not per number.
- Storage: per username in the `contact-aliases` namespace of `app_records`, as a JSON object `{phone digits: name}`. Deleting an account (an Outsider's whole realm too) erases its names and its assignment notices (`aliases.forget`, `notices.forget`), so a later account given the same username starts clean; renaming an account moves its names to the new username (`aliases.rename`). At most 2,000 names per user and 60 characters per name. Control characters become spaces and runs of spaces collapse.
- `GET /api/contact-aliases` returns `{aliases}` (`no-store`).
- `PUT /api/contact-aliases/:phone` with body `{name}` saves a name, and an empty name removes it. Returns the full `{aliases}`. 400 for a bad phone or name, 409 at the 2,000 limit, 503 if it cannot be saved.
- The server accepts any signed-in user. The frontend currently uses the names for regular users only: the chat list, the chat header (rename button), Kanban cards and the Calendar's client picker.

`tests/contact-aliases.test.js` covers it.

### Admin chat list in one request

**One shared copy per number (5 December 2026).** `chatList` keeps each number's chat list in memory and keeps it current, so WAHA is read about once per number instead of once per admin, tab, sign-in, scroll and incoming message. The route, its answers and its gates are unchanged.
- **Built once**, in the background, on the first `/api/chat-list` request for the number (not at server start, so a restart does not read every number at once). A server restart starts from nothing and builds again the same way.
- **The build is the only reader (7 December 2026).** Before, pages asked for while the copy was being built were read from WAHA separately (`readPage`). The browser's background loader walked the whole list that way next to the build, and on a busy number each admin read their own pages. So a cold number, which after a restart or deploy is every number at once, was read two or more times. Now:
  - `startBuild` reads the list newest first, a batch at a time: a first batch of 20 (`firstSize`), so the first page of a cold number is quick, then 50 (`pageSize`). A batch is shown only when complete: its notice rows read and its linked IDs looked up.
  - A page asked for meanwhile (`whileBuilding`) is answered from what the build has read so far, by the same rule as later (`pageOf`). If that is not enough it waits for the build to read further, and asks WAHA nothing itself. However many admins and tabs open a cold number together, it is read once.
  - While building, a page looks at no more than 200 rows (`scanLimit`), so a stretch of notice-only chats gives a short page with `next` instead of a long wait.
  - A chat that WAHA returns twice because the order shifted during the read is kept once.
  - If the build fails, waiting requests get the error (502) and the next request starts a new build. If the number is removed or re-paired (`reset`), they are let go at once.
  - A full rebuild behind an existing copy (every 3 hours, or after a large change) is not used for answers until it is finished.
- **Kept current in place**, with no WAHA read:
  - an incoming `message` event moves its chat to the top with the new last message (`observe`);
  - a `message.ack` for a chat's last message updates its ticks;
  - a successful send through the proxy moves the chat up (`sent`, called in `server.js` after `sent.record`).
- **New chats:** a message for a chat the copy does not hold (a new customer, or an ID in another form such as `@s.whatsapp.net`) asks for one check about 2 s later (`settle`), shared by every message meanwhile. Notice rows also ask for a check, since only WAHA knows whether the chat is notice-only.
- **Checks** (`check`, one at a time) read WAHA's newest chats 50 at a time until a page holds nothing new (usually one or two reads) and merge them in front. If the whole list fits in what was read, it replaces the copy, so deleted chats go. A live message placed while a check was reading is kept, since it is newer. An empty answer for a number that had chats (WAHA restarting the session) is not believed. More change than 500 rows asks for a full rebuild instead.
- **When checks run:**
  - after the live WAHA socket opens or reopens (`watch(true)`, from the hub's `onState`);
  - behind the answer, at most once a minute while the list is used (`checkMs`). This catches messages sent from the phone or by broadcasts, which arrive with no live event.
  - before answering, when the socket was closed since the last check (`blind`). Only a check started after the socket closed counts (`closedAt`), and a request shares a check already under way that started after the gap. Right after a reconnect, the first page therefore includes what was missed.
- **Session status:** a `session.status` event now only marks the copy for checking (`recheck`). A phone change is still caught by the account check (`own`), which drops everything.
- **Full rebuild** every 3 hours (`fullMs`), quietly behind the current copy. Messages that arrive during it are caught by a check right after.
- **Slim rows** (`slimChat`, `slimMessage`): only what the browser reads is kept and sent: `id`, `name`, `_chat.t`/`_chat.name`, and the last message without WhatsApp's raw record. The raw record (`_data`) can hold a base64 thumbnail and the full message, several KB per chat. Kept from it: type, times, mimetype, filename, reactions, the quote ID, mentions, author fields and the key. Answers are smaller too. `picture` is dropped; no screen used it.
- **Paged answers from memory** skip what the browser would not show (notice-only and unlisted chats). They look at up to 2,000 rows per page, and `next` is still a position in the list. The whole-list answer (the contact popups) is unchanged and includes those rows, for its counts.
- **Linked IDs (7 December 2026): looked up by the build and the checks, never by a request.** Before, every answer with `?phones=1` waited for its own unresolved lookups, one WAHA call each, the first page included.
  - `resolveLids` runs on each build batch and on the rows a check reads (new chats, and the top of the list). `phonesOf` gives a request what is already known.
  - A linked ID WAHA cannot resolve is not asked again for 10 minutes (`lidMisses`). After that it is asked again only by a check that reads its chat (the newest chats, at most once a minute) or by the 3-hourly rebuild. Until then the chat stays known only by its linked ID.
  - A lookup under way is shared (`lidAsking`). One still running when the number changes is not kept for the new phone.
  - The cache holds 10,000 phones, as many as a number's chats (it was 5,000, so a large number could push its own out).
- **Memory:** one slim row is a few hundred bytes. A number is capped at 10,000 chats, and the notice-row cache at 10,000 chats.
- **Number isolation** is unchanged: the copy belongs to the paired phone (`own(account)`). A removed number's copy is dropped (`reset`, via `app.forget`), and its router with it.
- **The hub** keeps WAHA's socket open 15 s after the last stream leaves (`lingerMs`), so a reload by the only admin online never closes it: no event is missed and no check is needed. `app.shutdown` (a removed number) closes it at once (`close()`).

**Measured** on a throwaway stack with a mock WAHA number of 300 chats:
- **Sign-in:** 8 overview reads (the first page plus the build). The browser then loaded all 300 chats in the background with no further WAHA reads.
- **Reloads, live messages and sends:** 3 reloads, a live message and a send cost 0 reads. Before, every request after a message read WAHA again.
- **Messages with no live event:** a message sent from the phone appeared after the next one-minute check (2 reads). One written while the WAHA socket was down showed in the open page without a reload about 2 s after the socket came back.

The sections below describe the routes. Where they describe pages read straight from WAHA before the copy exists, read "from the build" (see "The build is the only reader" above).

`src/chat-list.js`, served per inbox as `GET /api/chat-list` (and `/api/inboxes/:name/api/chat-list`), admin roles only. The browser used to build the chat list itself: the overview 50 rows at a time, then one request per chat whose newest row is a system notice, then one per linked ID. On a number with about 230 chats that was over 100 requests and about 11 s. The backend now makes the same calls next to WAHA, up to 6 at a time, and answers once:
- `chats`: WAHA's `chats/overview` rows, unchanged (up to 10,000).
- `recent`: for each chat whose newest row is a system notice (`isSystemRow`, the same list as the browser's `waha-history.js`), its newest 10 rows, without media. A chat missing here could not be read, and the browser keeps it.
- `phones` (only with `?phones=1`): linked-ID digits → phone digits for direct chats known only by `@lid`: those already looked up by the build or a check (cached in memory, up to 10,000).

**Caching** (since 5 December 2026: see the shared copy above). Concurrent requests share one build. `?stale=1` (the contact popups, which only need who the contacts are) never waits for a check.

**Paged mode (4 December 2026), used by the chat tab.** With `?limit=N` (1–50) and `?offset=M` (0–10,000; 400 otherwise), the route answers one page, newest first: `{chats, recent, next, phones?}`. The whole-list form above stays for the Assign Contacts popup.
- **Why.** In a demo, four newly paired numbers with long histories took a long time to show their chat list. Nothing appeared until the whole list was built: every overview page in turn, then one message read per notice-only chat. On a mock number with 1,500 chats and 150 ms per WAHA call, that was 19.5 s. The first page now takes 0.9 s, and each further page 0.4–0.7 s.
- **Pages never come up short.** A page holds `limit` chats the browser will show (`shown()`, the same rule as `waha-history.js`); notice-only and unlisted chats are skipped and not sent (`pageOf`; since 7 December 2026 also while the copy is being built). `offset` and `next` are positions in the list, not counts of shown chats. `next` is null at the end. While the copy is being built one request looks at no more than 200 rows (`scanLimit`); a stretch of notice-only chats then returns a short page with `next`, and the browser asks on.
- **Notice checks are remembered** (`noticeRows`, up to 10,000 chats) while a chat's latest row keeps the same ID, because no message has arrived since. The whole-list build uses the same cache. Before this, every rebuild read every such chat again (238 of 255 on TEST_BULK).
- **Sharing.** Every page comes from the one build or the finished copy, so concurrent requests never read WAHA separately. `phones` carries the known phones of the page's own linked IDs.
- **Number isolation.** As for the whole list: the page belongs to the paired phone. `own(account)` drops every page, notice answer and linked-ID phone when the phone changes, and the route still answers 409 if the number was re-paired mid-read.
- **Paging shifts.** WAHA's order changes as messages arrive. A chat that jumps to the top can appear twice across pages (the browser keys chats by ID, so this is harmless). A chat deleted before the cursor can be skipped until the next reload.

`tests/chat-list.test.js` covers short-page filling, `next` and the end, the notice cache, the scan cap, sharing and accounts. `tests/realm-chat-isolation.test.js` covers the paged route across realms and its 400s.

**Number isolation.** A build belongs to the phone the session is paired to and is never answered for another phone. The route checks the paired phone before and after reading. If the number was re-paired meanwhile, the cache is dropped and the route answers 409 "This WhatsApp number changed. Try again." A disconnected number answers 409, and a WAHA failure 502.

`tests/chat-list.test.js` covers it.

### API reference

Signed-in users can create shared WhatsApp Business labels through `POST /api/business-labels` with `{name,color}` (integer color 0–19, default 0). A 201 response contains the WAHA label with a string ID. Use `POST /api/business-labels/:id/contacts` with `{contactId}` once per selected direct chat or international phone number. A 200 response reports `added` or `already_added`. The backend reads and merges existing labels before writing, resolves phone numbers through WAHA check-exists, and serializes additions under the returned chat ID (which can be an @lid). An unregistered phone returns 422. After a write, it rechecks chat labels with short delays and falls back to the label member list before reporting an unconfirmed assignment. WAHA stores the labels. Refresh the existing label and membership endpoints after changes. External edits from another WhatsApp client during the read/write interval can still race.

| Endpoint | Contract |
| --- | --- |
| `GET /api/health` | Public liveness check returning `{"ok":true}`. WAHA readiness is untested by this route. |
| `GET /api/contacts/profile-picture?contactId=...` | Authenticated contact photo lookup using the configured WAHA session. Accepts international digits (optional leading +) or direct chat IDs ending in @c.us, @s.whatsapp.net or @lid. Returns JSON with a temporary HTTPS `profilePictureURL` or null. Invalid IDs return 400 and upstream errors return 502. Answers are remembered per contact for 5 minutes (see "Contact photos remembered" under [Load on WAHA and the database](#load-on-waha-and-the-database)). |
| `POST /api/auth/login` | Accepts a JSON object with a `credentials` string containing Base64-encoded JSON with string `username` and `password`. Each IP has separate limits for the configured super user and for all other login attempts, ten failed attempts per 15 minutes each, plus 30 failed attempts per 15 minutes per account from any address. Success sets access and refresh cookies. **Signing in takes over:** correct credentials from another browser or device end the account's existing session (its tabs are told `signed_in_elsewhere`) and start a new one. A browser already signed in as a *different* account gets 409 "Log out of the current account before switching users." |
| `POST /api/auth/refresh`, `POST /api/auth/logout` | Refresh checks the signed cookie and its in-memory token ID, then replaces both tokens. The previous refresh token stays valid for 30 seconds, so a retry after a lost response still works. Reusing an older, rotated token ends the session (theft protection). A refresh token whose session this process ended by a sign-in elsewhere gets 401 with `reason:"signed_in_elsewhere"` and `takenOverBy:{at,ip,browser}` (when, the client IP and a coarse browser such as "Chrome on Android"), which the sign-in page shows so the owner can tell whether it was them. Takeovers are remembered by the ended session ID for seven days, in memory. Any other dead token (logged out, idle, revoked, or minted by another backend that shares the host and secrets, such as a second local instance on `localhost`) is just expired. When the live stream or team chat reports `signed_in_elsewhere`, the browser confirms with a refresh first: a tab of the same browser that has since signed in again keeps its session. Logout from the owning session revokes its access and refresh tokens, closes its live streams, and clears both cookies. |
| `POST /api/auth/password` | Changes the signed-in user's own password; see [Accounts](#accounts). |
| `POST /api/auth/activity` | Requires access credentials. An empty request reports user activity. At or after the warning, only a JSON body of `{"keepSession":true}` renews the session. Ordinary activity then returns 409 with the current deadlines. Expired sessions return 401. |
| `GET /api/auth/me` | Requires access credentials. Returns the configured username and the remaining access-token lifetime (`expiresIn`) in seconds. |
| `GET /api/admin/username-availability?username=...` | Admin access. Returns `{"available":true}` or false for a valid case-sensitive username. Registration and profile updates also check uniqueness when saving. |
| `POST /api/admin/users` | Admin access. Only the super user may grant admin status. Requires `name`, `username`, `password` and numeric `phoneNumber` (see the field rules under [Accounts](#accounts)); optional boolean `isAdmin` and `banLogin`. Returns 201 with a public profile, 400 naming the first missing or invalid field. |
| `GET /api/admin/users` | Admin access. Lists all accounts as `{users:[...],summary}`, including signed-out and banned ones, super user first, then admins. Paged and filterable; see [Paged grids](#paged-grids). Each profile includes id, name, username, banLogin, dateCreated, userIp, phoneNumber, isAdmin, isSuperUser and nullable sessionId. Password data is private. |
| `GET /api/admin/users/:id` | Returns one directory profile by numeric account ID. Both admin roles can fetch profiles. Update and delete follow the target-account restrictions above. |
| `PATCH /api/admin/users/:id` | Send one or more changed fields from name, username, phoneNumber, password, banLogin and isAdmin. Returns the saved profile. Rename, password reset, admin flag changes and enabling a ban revoke the target session. A rename through this endpoint preserves the existing password unless a replacement is supplied. |
| `DELETE /api/admin/users/:id` | Permanently removes the Excel account and revokes its session. Returns 204. Its ID remains retired. The super user profile is read-only. |
| `POST /api/admin/users/:id/ban` | Admin access for permitted target accounts. Send `{banLogin:true}` to persist a ban and revoke a current session, or false to restore login eligibility. Returns 204. The super user is protected. **Banning an Outsider suspends their whole realm**: every Sub-Admin and user they created is signed out with them and gets 403 at sign-in until the ban is lifted (also via `PATCH` with `banLogin` and "End session and ban"). The suspension is derived, not stored: `BAN_LOGIN` changes on the Outsider's row only, and every account profile carries `realmBanned` (true for a member while their Outsider is banned), so lifting the ban restores each member exactly as they were and a member's own ban stays their own. Suspended members are also left out of team chat and cannot send broadcasts (`barred()` in `server.js`). |
| `GET /api/admin/active-users` | Super user only. Returns `{users:[{sessionId,username,startedAt,lastActiveAt}]}` for signed-in admins and regular users, including those in their idle warning period. Timestamps are Unix milliseconds. Polling leaves idle deadlines unchanged. |
| `POST /api/admin/sessions/:id/end` | Admin access for permitted target accounts. Targets the exact session from the list. Returns 204 on success, 404 if gone, 403 for regular users, and 401 without authentication. Invalidates both tokens and sends a `session-ended` SSE event with reason `admin_revoked` before closing each connected stream. Optional JSON body `{"banLogin":true}` also persists a ban. The default false ends only the selected session. |
| `GET /api/assigned-numbers` (older per-user numbers) | Any signed-in account. Returns `{assignments:[{id,phoneNumber,username}]}`. Regular users get their own manual and requirement-derived numbers. Requirement-only rows have a string ID and `source: "offline_requirement"`. Admin roles get manual assignment rows, optionally filtered by `?username=`. An admin not allotted the main number gets an empty list. |
| `POST /api/admin/assigned-numbers` | Admin access, home realm, and the main number allotted to that admin (403 otherwise). Body `{phoneNumber,username}` (both required, phone as a JSON number). Returns 201 with the row. 400 for invalid fields, 409 for a duplicate number and user pair, 422 for an unknown user or an admin/super-user assignee. |
| `GET`, `PATCH`, `DELETE /api/admin/assigned-numbers/:id` | Admin access, home realm, and the main number allotted to that admin (403 otherwise). GET returns one row. PATCH accepts `phoneNumber` and/or `username` and returns the saved row, with the same 400/409/422 rules. DELETE returns 204. Unknown IDs return 404. |
| `POST /api/sendText`, `sendImage`, `sendVideo`, `sendVoice`, `sendSeen`, `sendFile` (all under `/api`, or `/api/inboxes/:name/api` for another number) | Require access credentials and a body `session` matching that inbox. The backend rebuilds the WAHA request from the fields each route allows (`src/send-body.js`) instead of forwarding the browser's JSON, and downloads media links itself. 120 sends per minute per user per number; more get 429. Regular users can send only to their contacts. |
| `GET` or `HEAD /api/{session}/…` | Allows labels, chats for a label, numeric LID lookup, chat overview, and message list/detail for supported direct-chat IDs; admins also group participants and group messages. Query parameters pass through. For regular users the answers are filtered as described under [WhatsApp numbers](#whatsapp-numbers-and-who-can-use-them). |
| `GET /api/my-campaigns`, `GET /api/admin/whatsapp-numbers`, `/api/inboxes/:name/…`, `…/campaign-grants`, `…/campaign-contacts` | See [WhatsApp numbers and who can use them](#whatsapp-numbers-and-who-can-use-them). |
| `GET /api/inbox-availability` | Any signed-in user, per inbox. Returns `{account}`, an opaque HMAC identifying this number, its phone and the caller's access, or `{account:null}` when the number is not paired. The browser polls it every 5 seconds while visible: a changed value means the number was re-paired (local caches are dropped), and 403 means the user lost access. The phone answer behind it is at most 5 s old and shared by all tabs. |
| `GET` or `HEAD /api/files/…` | Proxies authenticated file requests with path filtering and sandbox headers. Selected image, video and audio types display inline with byte-range playback. Other types are served as attachments. |
| `GET /api/incoming-text` | Opens an authenticated Server-Sent Events (SSE) stream. All streams of an inbox share one upstream WAHA WebSocket (`src/upstream-hub.js`): `ready` is sent once it is open, and a dropped socket ends every stream so browsers reconnect and resync. At most 8 streams per user per inbox: a ninth closes the oldest. For regular users, events are filtered to their contacts. Emits `ready`, incoming direct messages with optional attachment metadata, `receipt` events for outgoing acknowledgements, named `call.received` and `call.ended` notifications, and the waiting-client notifications `client.waiting.snapshot`, `client.waiting` and `client.attended`. Sends heartbeats every 20 seconds and requests a three-second client reconnect delay. There is no replay buffer. |
| `PUT /api/reaction` | Body `{messageId, reaction}`, where `messageId` is a direct-chat WAHA message ID and `reaction` is an emoji of up to 32 characters (an empty string removes it). Regular users can react only in chats they can see (403 otherwise). Returns 204, 400 for invalid input and 502 when WAHA declines or cannot be reached. |
| `GET /api/contacts/name?contactId=…` | `contactId` must be a direct chat ID ending in `@c.us` or `@lid`. Returns `{name}`, the contact's saved or push name, or null. Values that only look like a phone number count as no name. Regular users get 403 for chats they cannot see. 400 for an invalid ID, 502 when the lookup fails. |
| `GET /api/linked-id/:lid` | Admin roles, per inbox, 30 a minute per user. Explains why a card shows "WhatsApp ID": what the saved contacts, the chat list, WAHA's lookup and the chat's 5 newest messages say about one linked ID, the labels on that chat, the phone if any step knows it, and a plain reason if none does. Read-only; no message text. |
| `GET /api/message-store` | Admin roles, per inbox. How the stored copy of this number is doing: `{enabled, queued, messages, contacts, written, receipts, dropped, failed, lastWriteAt, lastError}`. No message content. |
| `GET /api/label-chats/:label` | Any signed-in user who may open the inbox and the label. One label's chats, newest activity first, `?limit=` (1–50, default 20) and `?offset=`; `?all=1` gives every member key. From the board's and chat list's shared copies, never WAHA per page. A regular user gets their own customers only; 403 for a label outside their grant. See [A campaign's chats a page at a time](#whatsapp-business-labels). |
| `GET /api/label-board` | Any signed-in user who may open the inbox. The number's business labels with the customers carrying each, from one shared copy kept 30 s; a regular user gets their own labels and customers only. 409 when the number is not connected or changed while reading, 502 when WAHA could not be read. See [WhatsApp Business labels](#whatsapp-business-labels). |
| `POST /api/business-labels/chat-labels` | Any signed-in user of the inbox; a regular user only for their own customer and their grant's labels. `{contactId, add, remove}`: adds and removes labels of one customer, keeping the rest. |
| `PUT /api/campaign-contacts/self` | Admin roles. `{phoneNumber}`: the caller takes the customer themselves. |
| `GET /api/chat-ids/:phone` | Admin roles only, per inbox. `{ids}`: the chat IDs this customer's messages may be under, from the chat list's memory. 400 for anything but 6 to 20 digits. |
| `GET /api/chat-list` | Admin roles only, per inbox. The whole chat list in one answer, or with `?limit=&offset=` one page of it and `next`; see [Admin chat list in one request](#admin-chat-list-in-one-request). |
| `GET /api/history-accounts` | Any signed-in user. The device-history account IDs still valid for the caller; see [When a number leaves](#when-a-number-leaves). |
| `/api/assignment-notices…`, `/api/contact-aliases…` | See [Assignment notifications](#assignment-notifications) and [Personal customer names](#personal-customer-names). |
| `POST /api/admin/users/:id/impersonate`, `/api/auth/impersonation/claim`, `/api/auth/impersonation/stop`, `GET /api/admin/impersonation-log` | See [Impersonation](#impersonation-super-admin-only). |
| `GET /api/session-identity` | Admin roles only. Returns `{session, number, lid}` for the connected WhatsApp account: the WAHA session name, its number as `+digits` (or null) and its linked ID ending in `@lid` (or null, looked up from the number when WAHA does not report it). 502 when WAHA is unavailable. |
| `DELETE /api/chats/:id/from-my-list` | Admin roles only. Hides a direct chat from the caller's own chat list without touching WhatsApp. `:id` and an optional body `alias` (the same chat's other ID) must match `digits@c.us` or `digits@lid`. The removal is stored per account and session and is returned to browsers as `personalChats` by the history-changes endpoint. Returns `{personalChats:{chatId:timestamp}}`, 400 for other IDs and 503 if it cannot be saved. |
| `POST /api/business-labels/import-preview`, `GET /api/business-labels/history-changes`, `GET /api/business-labels/:id/deletion-preview`, `DELETE /api/business-labels/:id` | See [WhatsApp Business labels](#whatsapp-business-labels). |
| `GET /api/team-chat` (WebSocket upgrade) | Real-time chat between signed-in app users. Requires the access cookie, closes with the sign-in session, and never writes messages to the database. Messages for offline users wait in memory until they sign in. See [Team chat between app users](#team-chat-between-app-users) for rules and frames. |

Login, refresh, and identity responses include the server-assigned `role` (`super_user`, `admin`, or `user`) and `name`, the account's full name from the `NAME` column. `name` falls back to the username when the column is blank. It is held on the live session, and an admin's display-name change through `PATCH /api/admin/users/:id` updates it for that signed-in user straight away. The backend signs HS256 tokens with issuer `wa-bulk`. Access tokens last 15 minutes and are accepted via cookie or Bearer header. Refresh tokens last seven days and are accepted only via the refresh cookie scoped to `/api/auth`. Both cookies are HttpOnly and SameSite Strict. Tabs sharing cookies use the same login, so **one browser holds one Whatix account at a time**: if a second tab signs in as another account, the first tab notices on its next identity check, reloads as that account and shows a notice. To use two accounts side by side, use separate browser profiles or a private window. A sign-in from a different browser takes over the account's session, as described for login above. Login and accepted activity start a five-minute idle interval followed by a two-minute warning. Activity in a Super Admin impersonation tab (bearer session `imp <uuid>`) also counts for the Super Admin session that opened it, so that session does not idle out while they work in the other tab; a later sign-in of the Super Admin is not extended. The Super Admin tab re-reads `/api/auth/me` just before its warning is due and adopts the moved deadline instead of showing the warning. At seven minutes the server closes live streams, revokes both tokens and releases the account even if the browser is closed. Login, refresh, identity lookup, and activity responses include `serverNow`, `idleWarningAt`, and `idleExpiresAt` as Unix timestamps in milliseconds. Refresh and identity lookup preserve the idle deadline, as do messaging and SSE traffic. The backend keeps one session per username and its current refresh token ID in memory. Different accounts can use the shared WAHA chat session concurrently. Restarting releases the reservation and invalidates all existing tokens. This design assumes a single backend process. A multi-instance deployment needs a shared session store with atomic acquisition. Live streams close on logout or access-token expiry, and an authenticated browser can reconnect.

The HTTP proxy streams upstream responses, copies their content type, and applies a 120-second timeout. Upstream authorization failures and connection failures become 502 responses. Invalid client authentication returns 401. Unsupported proxy routes return 404. The browser origin check rejects foreign origins for state-changing requests and allows requests with no Origin header.

## Security hardening

A full security, architecture, database and performance audit ran on 27 November 2026; its reports are in `audit/` (summary PDF `audit/Whatix-Technical-Audit-2026-11-27.pdf`, fixes in `audit/16-REMEDIATION-LOG.md`). The Critical, High and Medium findings were fixed without changing features. What is in place now:

- **Request bodies:** JSON is limited to 1 MB. Only media sends and broadcasts accept up to 52 MB, and those large bodies are read only after the access cookie checks out (401 first otherwise).
- **WAHA requests:** every backend call to WAHA uses `redirect:'error'`, so the API key can never follow a redirect elsewhere. Send bodies are rebuilt from an allowlist per route (`src/send-body.js`).
- **Media links (SSRF):** `src/media-fetch.js` downloads "media link" attachments itself, never WAHA: public addresses only, ports 80 and 443, redirects re-checked, the address actually connected to checked (no DNS rebinding), at most 37 MB.
- **Headers:** helmet on every response; API responses carry a deny-everything Content-Security-Policy (except the proxied WAHA dashboard under `/api/admin/waha-ui`). The built frontend carries its own CSP meta tag. `deploy/reference/Caddyfile` adds `nosniff`, framing protection (`frame-ancestors 'self'`, `X-Frame-Options`) and the other edge headers, and caps request bodies at 60 MB.
- **Origins:** state-changing requests from a foreign `Origin` get 403.
- **Rate limits:** login per IP and per account; 10 password changes per 15 minutes; 120 sends and 60 label additions per minute per user per number; 3 active broadcasts per user, 30 recipients each, and a daily limit of distinct bulk recipients per number (`BULK_DAILY_LIMIT_PER_NUMBER`, default 100; see [Background broadcasts](#background-broadcasts)); 8 live streams per user per inbox. The password, send and label limits use `windowLimiter` in `src/rate-limits.js`, an in-memory sliding window per key that also computes `Retry-After`. It is in memory because the backend is a single process.
- **Sign-in limits (2 December 2026 QA pass, `src/login-trust.js`):** failed sign-ins count per IPv4 address and per IPv6 /64 (`networkOf`), so one IPv6 host cannot rotate addresses for fresh attempts. The per-account limit (30 failures in 15 minutes) no longer lets a stranger lock an owner out: a network the account signed in from successfully within 30 days skips it (`knownNetworks`, in memory, so after a restart a network becomes known again at the next successful sign-in). New addresses are still refused (429) once an account is over the limit. An unknown username runs the same scrypt as a wrong password (`accounts.login`), so the response time does not reveal which usernames exist.
- **Uploaded workbooks (`src/xlsx-guard.js`):** before ExcelJS sees an Excel import, every zip entry is actually unpacked with a hard output cap (50 MB in total, at most 2,000 entries, no ZIP64), whatever sizes the zip claims. A "zip bomb" gets 413 instead of exhausting the server's memory; an unreadable file gets 422.
- **Upstream errors:** a WAHA API-key rejection is logged with its setup hint (`WAHA_API_KEY`, `WAHA_URL`); the user sees only that the WhatsApp service is unavailable.
- **Sessions:** refresh-token rotation with replay detection, a 30-second grace for lost responses, sign-in takeover, and sessions ended on password change, ban, rename or admin-flag change.
- **Regular users:** default deny on every inbox; see [WhatsApp numbers](#whatsapp-numbers-and-who-can-use-them).

**Remaining risks.**
- **Secrets:** before exposing the service, replace the bootstrap password and both JWT secrets with private random values. Production refuses the literal default password.
- **Single process:** sessions, grants caches, team chat and waiting notifications live in memory. Run exactly one backend process; a restart signs everyone out and drops queued team-chat messages.
- **Upstream load:** addressed on 28 November 2026; see [Load on WAHA and the database](#load-on-waha-and-the-database).

## Load on WAHA and the database

Changes from 28 November 2026 that cut repeated work without changing what users see:

- **One WAHA socket per inbox** (`src/upstream-hub.js`, audit PERF-02). Every `/api/incoming-text` stream of an inbox shares one WebSocket, opened with the first stream and closed 15 s after the last (5 Dec: a reload keeps it; `onState` tells the chat list when it opens and closes; `close()` on a removed number). Each event is parsed once; session-status cache clearing and call tracking run once per event. A regular user's stream copies the event before adding its own media proof. A dropped socket still ends every stream (the browser reconnects and resyncs, as before); failed connection attempts back off 1 s, 2 s, 4 s … up to 30 s however many tabs retry, and a connection that worked and dropped is retried after 1 s. The 8-streams-per-user cap is unchanged.
- **scrypt outside the database queue** (`src/accounts.js`, PERF-01). Sign-in, password change and the password check read the row, hash outside the queue, then re-read it and give up if it changed meanwhile (renamed, deleted or re-passworded). Creating accounts and admin resets hash before the transaction.
- **Assigned-requirement numbers cached** (`numbersFor` in `src/offline-requirements.js`, PERF-03). Every write through the requirement store clears the cache, and an answer read while a write was in flight is not kept. Editing the table directly (support) needs a backend restart, as for grants.
- **Availability probe** (PERF-04). `/api/inbox-availability` accepts a phone answer at most 5 s old (`maxAgeMs` in `src/session-phones.js`), shared by every tab, so WAHA gets one session lookup per number per 5 s instead of one per tab, and a re-paired number is still noticed on about the next probe. A session-status event clears it at once.
- **Session list cached for 5 s** (`directory()` in `src/numbers.js`), with concurrent callers sharing one WAHA call. The Add Number dashboard asks fresh, and its pairing actions and session-status events clear the cache.
- **`/api/session-identity` cached for 30 s** per inbox, cleared on session-status events.
- **Contact photos remembered for 5 minutes** (7 December 2026, `src/profile-photos.js`, one per inbox). Every avatar row that scrolls into view asks `/api/contacts/profile-picture`, and a browser asks again every 2 minutes while the row stays on screen. Each of those was one WAHA call, per admin and per tab; scrolling the Assign Contacts popup on a large number made one per row.
  - WAHA is now asked once per contact per 5 minutes, whoever asks. Requests arriving together share one lookup. "No photo" is remembered like a photo. A failed lookup (502) is not remembered.
  - At most 5,000 contacts per number, oldest answer dropped first. Only the photo's address is kept, in memory.
  - **Number isolation:** the answers belong to the phone the session is paired to (`access.identity`, at most 5 s old). Another phone on the session name, a `session.status` event or a removed number (`app.forget`) drops them all, and a lookup still running for the old phone is not kept. A number that is not paired is asked directly and nothing is kept.
  - A regular user is still checked by the number gate before the route, for every request.
  - **Trade-off:** a contact's new or removed photo shows up to 5 minutes late.

See also [Load test (1000 people at once)](#load-test-1000-people-at-once) (2 December 2026).

Still open from the audit, all low: PERF-05 (Excel parsing on the event loop), PERF-06 (broadcast state rewrites), PERF-07 (remaining N+1 lookups) and PERF-08 (unbounded responder maps; the AI responders are off).

## Load test (1000 people at once)

`load/run.mjs` runs a load test on this computer only, never against a server.
- **What it runs:** a mock WAHA server (40 ms per answer, `/ws` event socket included, 20 customer messages a second pushed through it) and the real backend behind `load/server-wrapper.mjs`, with a fresh temporary database. The wrapper reports the event-loop delay, CPU, memory, a CPU profile (`--profile`) and the time of every SQL statement; the server code itself is unchanged.
- **What it seeds:** three realms (the Super Admin's organisation with 2 numbers, 10 admins and 700 users, and two Outsiders with 2 admins and 150 users each). Each user gets their number, 10 customers, CRM projects and campaigns, and a task.
- **Who plays the people:** `load/worker.mjs`, 4 processes. Each person signs in during a one-minute ramp, opens the app as the browser does, and keeps live events (SSE) and team chat (WebSocket) open. They report activity every 15–20 s, as the browser does. Every 3–8 s (steady phase, 3 minutes) or 0.5–2 s (peak, 2 minutes) they act. The actions are the chat list, reading, sending and marking messages seen, the CRM board, dashboard and calendar, due reminders, adding reminders, follow-ups, stage moves, tasks, notifications, personal names and team chat, plus for admins the admin chat list, users, assignments and requirements.
- **What it writes:** `load/results/<time>.md` and `.json`, ignored by git. `node load/profile-summary.mjs <file.cpuprofile>` lists the costliest functions.
- **Commands:** `node load/run.mjs` (defaults: `--users 1000 --ramp 60 --steady 180 --peak 120 --workers 4 --latency 40 --incoming 20`). A quick check: `node load/run.mjs --users 40 --ramp 10 --steady 20 --peak 15 --workers 2`.

**Findings of 2 December 2026, all fixed:**
- **Sign-in limiter refused simultaneous good sign-ins (`src/login-trust.js` `failureLimiter`).** express-rate-limit counted every attempt as it started and took successes back off only when they finished. So the 11th of 11 people signing in at once from one address got "Too many failed login attempts" with no failure at all, as would an office behind one connection at 9 am, or everyone at once if the proxy hop is not trusted. Now only finished, failed attempts count, with the same limits (10 per network, the main admin separately, 30 per account). `express-rate-limit` is no longer imported (the package is still listed).
- **Token checks (`ACCESS_KEY`, `REFRESH_KEY` in `server.js`).** jsonwebtoken, given a string secret, first tries to parse it as a public key on every verify, which throws. The keys are now built once with `crypto.createSecretKey`, five times faster per check; existing tokens stay valid.
- **SQLite in WAL mode with `synchronous=NORMAL` (`src/sqlite.js`, file databases only).** Commits were the costliest database work. The nightly `VACUUM INTO` backup works unchanged; the `-wal`/`-shm` files sit beside the database (git-ignored by `*.db-*`).
- **Thread pool of 16 (`UV_THREADPOOL_SIZE` in `backend/Dockerfile`).** sqlite3 and scrypt share Node's 4-thread pool, so a burst of sign-ins held every query behind the hashing.
- **Chat coverage (`coverageFor` in `server.js`).** It was rebuilt on every sign-in for every online person on every number, three queries each. Now only people who can open the number count (also the correct rule), and each person's numbers are cached until an assignment changes. The stamp is the campaign store's and the legacy `assigned-numbers.js` store's `version()`, and the requirements cache.
- **Live events.** Each stream used to copy every incoming event (`structuredClone`) before checking access. It now copies only for people who may see it, and only to rewrite a media link. `campaign-access.js` `load` reuses its built access object while the grant and requirement numbers are unchanged.
- **Account list cached (`accounts.js`).** `list()` read all accounts for every team-chat message and every admin record check. It is now kept in memory, cleared by every write (`add`, `update`, `remove`, `login`, `changePassword`, `ban`), and callers get copies. `accounts.version()` counts the writes.
- **Assignments cached (`crmStore(db,{assignmentVersion})` `assignments()`).** The calendar, the bell's due reminders, saving a reminder and a regular user's follow-ups only need which customers on which number are the person's. That is now a light query, cached per person until the campaign or account store changes, and at most a minute. The board and dashboard still read the full, current client rows. Where one person has the same customer on two numbers, the reminder takes the most recently assigned one.
- **Admin chat list (`src/chat-list.js`).** Every incoming message forced the next request to wait for a whole rebuild (the overview paged 50 at a time). A build younger than `ttlMs` (15 s) is now answered at once while a fresh one is made behind it; new messages reach the browser live meanwhile. The browser keeps the newer activity time when the list arrives (`waha-history.js`).
- **Tests:** `tests/qa-hardening.test.js` (the limiter, the caches never stale after a write) and `tests/chat-list.test.js` (the recent-list answer).

**Results.** All three runs had 1014 accounts signed in, with 1014 live streams and 1014 team-chat sockets open the whole time; none dropped. Peak figures are over all requests; the server's CPU is a share of one core.

| Run | Sign-in storm p95 | Steady p95 | Peak load | Peak p95 | Peak p99 | Errors | Server CPU at peak | Memory at peak |
|---|---|---|---|---|---|---|---|---|
| Before | 475 ms | 57 ms | 527 req/s | 5.1 s | 8.1 s | 24 | 92% | 530 MB |
| After the first fixes | 50 ms | 61 ms | 571 req/s | 3.3 s | 4.1 s | 0 | 98% | 488 MB |
| Final | 56 ms | 52 ms | **839 req/s** | **53 ms** | **75 ms** | **0** | **50%** | **327 MB** |

At the final peak, every action's p95 was under 100 ms, except the admin chat list (p95 180 ms, slowest 1.5 s, while a rebuild ran). The event loop stayed under 26 ms (p99).

- **What it means:** 1000 people working at the same time, each acting every 0.5 to 2 s, is handled by one backend process at about half of one core.
- **Limits of the test:** it ran on the development computer (16 cores) with a mock WAHA at 40 ms per answer. The real WAHA (one browser per number) and the VPS will set their own limits, so a check on the server itself is still worth doing once these changes are deployed. The first run's admin chat list also served 10,000 chats per number from the mock; later runs served each number's own customers.

## Verification and coverage

**7 December 2026, later still: label changes and self-assign.** `npm test` passed all 132 tests: new `tests/chat-labels.test.js` (3: move keeps unnamed labels and writes once, several labels, linked-ID removal, bad requests write nothing), self-assign cases in `tests/crm.test.js` (admin takes, regular user 403, not listed as holder, moves both ways with progress kept), `idsOf` in `tests/label-board.test.js`. Also run against the real backend with a mock WAHA: a label on a linked-ID chat was removed when the customer moved.

**7 December 2026, later: Labels board and pop-up chats.** `npm test` passed all 129 tests, including the new `tests/label-board.test.js` (6 tests): one read shared and reused for 30 s, WhatsApp's own filters and groups left out, linked IDs merged with their phone and looked up once, a failed label marked while the others show, nothing kept across phones, members bounded with the full count, and a regular user seeing only their labels and customers. On a throwaway stack a regular user got 200 with only their own customers from `/api/label-board`, and 403 from another customer's messages, from `sendText` to them and from `/api/chat-ids`. No test covers the two routes through the full server (the 409 paths, `stale()` after a label write). Since 7 December 2026 (last) `tests/label-board-numbers.test.js` runs the real server with two numbers that have different labels and one shared label ID: each number's board holds only its own labels and customers, in any order and at once, and WAHA is asked about that number alone (written after a report of labels mixed between numbers on the Board; not reproduced, see the frontend document).

**7 December 2026, later: contact photos remembered.** `npm test` passed all 123 tests, including the new `tests/profile-photos.test.js` (5 tests): one lookup shared by requests arriving together and reused for 5 minutes, "no photo" remembered, a failure not remembered, nothing kept across phones or after a reset, a late answer for the old phone dropped, and the size cap. The route's existing checks in `tests/single-session.test.js` and `tests/realm-chat-isolation.test.js` pass unchanged. Mock WAHA only; not checked against the live server.

**7 December 2026, the build as the only reader, and linked IDs looked up by the build.** `npm test` passed all 118 tests. `tests/chat-list.test.js` now has 22 tests. New or rewritten:
- three requests for a cold number share one first batch, a page past what was read waits and asks WAHA nothing, and the whole list costs one pass;
- the `limit` and `scanLimit` rules while building;
- a chat WAHA returns twice is kept once;
- waiting requests are told when the build fails or the number is reset;
- linked IDs: looked up by the build, never by a request, retried by a check only after 10 minutes, a new chat's looked up by the check that finds it, and a late answer for the old phone not kept.

Checked with the unit tests and the full suite against the mock WAHA only. Not timed on a throwaway stack, and nothing was checked in a browser, against the live server or a real WAHA.

**5 December 2026, shared chat list.** `npm test` passed all 114 tests:
- `tests/chat-list.test.js`, rewritten (18 tests): built once, then every page from memory; in-place updates for messages, receipts and sends; one check for a new chat; checks that stop at an unchanged page; blind requests wait for a check; the first request after a reconnect gets what was missed; deleted chats dropped; an empty answer ignored; rebuilds for large change and every few hours; a live message not undone by a check; paging from memory; accounts never crossed; linked-ID misses not asked again; failures.
- `tests/upstream-hub.test.js`, 3 new: the open and closed reports, the linger, `close()`.

Checked in headless Chrome on the throwaway stack (see "Measured" under the admin chat list). Nothing was checked against the live server or a real WAHA.

**5 December 2026, CRM number lookup and unassigned contacts.** `npm test` passed all 104 tests, including the new `tests/crm-numbers.test.js`. It uses three numbers: two at home and one Outsider's, an admin allotted only the main number, and a regular user on both home numbers. It covers:
- clients, figures and reminders narrowed per number, combined with `?user=`;
- the reminder rules: tied, untied about a client, a note with no client, a phone nobody holds, shared;
- 400 for every role asking for another realm's number, or for a home number not allotted to them, on all three routes.

The "Unassigned contacts" popup in the chat needed no server change: it reads the chat list and campaign contacts and assigns through `campaign-contacts/reassign`, all already behind the number gate. Both features were checked in headless Chrome on a throwaway stack on 127.0.0.1 (see the frontend document). Nothing was checked against the live server.

**4 December 2026, paged chat list.** `npm test` passed all 103 tests, including 4 new ones in `tests/chat-list.test.js` and the paged route in `tests/realm-chat-isolation.test.js` (728 cross-realm attempts refused). Timed on a throwaway stack on 127.0.0.1: a mock WAHA with 1,500 chats on TEST_BULK, a quarter of them notice-only, 150 ms per call. The first page took 883 ms and the whole list 19,535 ms. The screens were checked in Chrome (see the frontend document). Nothing was checked against the live server.

**4 December 2026, later: at most 30 per bulk send.** `BULK_MAX` lowered from 50 to 30 on both sides. `npm test` passed all 99 tests; `tests/broadcasts.test.js` and the broadcast part of `tests/security-hardening.test.js` (3 unfinished jobs of 30) were adjusted.

**4 December 2026, safer bulk sends, number-health alert and WAHA login backups.** `npm test` passed all 99 tests. New and changed tests:
- `tests/broadcasts.test.js`: gaps of 10–15 minutes, a 30-recipient job in 2–3 chunks, 31 recipients refused (400), and the daily limit. That test sets a limit of 60 and checks: the counting across owners, overlaps counted once, 429 with `remaining`, and the window sliding after 24 hours.
- `tests/recipient-history.test.js` (new): no probe for chats that do not exist, the last-message shortcut, linked ids, the "has written" cache, `unknown` on read errors and `recipientKey`.
- `tests/number-health.test.js` (new): see [Number health alert](#number-health-alert-super-admin).

The screens were checked in Chrome on a throwaway stack on 127.0.0.1 against a mock WAHA: a 70-person campaign, 30 of the chosen 50 never-messaged, and a failed HOPE1 (see the frontend document). `deploy/backup.sh` passed `bash -n`, and the `Singleton` exclusion was tried with Alpine's tar. Nothing was checked against the live server.

**2 December 2026, campaigns and projects assigned to users (schema 17).** `npm test` passed all 81 tests. `tests/crm.test.js` covers assigning (admins only, own realm, 404 across realms), a user's lists holding only their items, filing within them and the 403s outside them. `tests/realm-isolation.test.js` covers assignment across realms.

**2 December 2026, a regular user's reminder takes its client's tags.** `npm test` passed all 81 tests. `tests/crm.test.js` checks: a user's reminder shows the client's project and follows when an admin files the client under a campaign; a user sending a project or campaign gets 403; a reminder with no client has none; an admin's reminder keeps the tags they chose; filters and the per-project counts follow the same rule. `tests/realm-isolation.test.js` checks it in every realm.

**2 December 2026, campaign and project are admin-only.** `npm test` passed all 81 tests. `tests/crm.test.js` checks that a regular user gets 403 for a campaign or project on their own client and 404 on someone else's, while admins file clients as before. `tests/realm-isolation.test.js` now files clients as the realm's owner.

**2 December 2026, follow-up info required.** `npm test` passed all 81 tests; `tests/crm.test.js` now checks that a follow-up without what happened is refused (400).

**2 December 2026, shared reminders (schema 16).** `npm test` passed all 81 tests, including the new `tests/reminder-sharing.test.js`. It covers added, updated, re-announced, done, reopened, moved to another client and deleted; the Super Admin and an Outsider as writers; per-person seen; nothing crossing realms; and a user's own reminder staying private. Checked in Chrome on the throwaway stack (see the frontend document).

**2 December 2026, realm isolation.** `npm test` passed all 80 tests, including the new `tests/realm-isolation.test.js`. Before the `accountName` fix it failed on the two impersonation checks described under Impersonation (verified by running it against the old code).

**2 December 2026, later: projects, reminder tags and follow-ups (schema 15).** `npm test` passed all 79 tests; `tests/crm.test.js` grew to cover the new endpoints. The schema steps 8 to 15 were also applied to a copy of the local development database (then at schema 7): integrity and foreign-key checks passed, and the rebuilt triggers filed and restored a client's project. The screens were checked in Chrome on a throwaway stack (see the frontend document). Nothing was checked against the live server.

**2 December 2026.** `npm test` passed all 79 tests (28 test files). Files not described elsewhere in this section: `tests/impersonation.test.js`, `tests/assignment-notices.test.js`, `tests/contact-aliases.test.js`, `tests/chat-list.test.js` and `tests/number-retirement.test.js`. Each is listed with its feature above. All of them run against a mock WAHA.

**30 November 2026.** `npm test` passed all 78 tests. `tests/auto-replies.test.js` (new) checks the per-number automatic replies: at the store, that one number's intake does not adopt another realm's requirement for the same phone and that new requirements carry the right session, receiving phone and realm; and with the real server, a mock WAHA event socket and `BUSY_REPLIES_ENABLED=true`, that both numbers listen without being opened, that with only an Outsider signed in their number sends the holding reply (from itself) while the main number stays silent, and the reverse with only the Super Admin signed in. The AI intake itself was not run against a model for this change; `tests/away-intent.test.js` still covers its conversation logic with a fake model.

**30 November 2026 (later the same day).** `npm test` passed all 76 tests. Added or extended since the 74-test run below:
- `tests/crm.test.js`: client visibility per user and realm, stages, the summary, campaign codes, reminders and the bell. It also covers progress outliving the assignment: a number taken from a user and given back with the same clients restores each stage and campaign code, a client unassigned from one user and assigned to another carries them, two clients swapped between users in Assign Contacts keep their own, an assignment edited to another customer does not hand over the old one's progress, and reminders are untouched throughout.
- `tests/tasks.test.js` (new): only admins create tasks, only for regular users of their own realm; who sees which tasks; the bell (`unseen`, `seen`); what the assignee may change (status, one checklist item) and may not; comments; an admin editing and reassigning; deletion; a task going with its assignee's account.
- `tests/realms.test.js`: the Super Admin cannot ban, update, sign out, delete or allot numbers to the people an Outsider created (403), while the Outsider can; banning the Outsider still suspends the realm.

All of these run the real server against a mock WAHA. Nothing here was checked against the live server.

**30 November 2026.** `npm test` passed all 74 tests. New: `tests/realms.test.js` runs the real server against a mock WAHA with three numbers and checks: an admin opening no number until one is allotted, and only those allotted; registering an Outsider (validation, the number taken by another Outsider, the Super Admin-only rules); that the Outsider, their user, their Sub-Admins, home admins and the super user each reach only their own numbers, users and requirements; what a Sub-Admin may and may not manage; that grants cannot cross realms; moving the Outsider to another number; and deleting the Outsider, after which the database holds no account, requirement, grant or allotment of the realm. A second test covers the team-chat rule. Existing tests that need an admin with numbers now register it with `sessions`. `tests/single-session.test.js` also checks that an admin is refused the Add Number dashboard.

The latest `npm test` run on 28 November 2026 passed all 53 tests, including `tests/upstream-hub.test.js` (one socket for many streams, ready for late joiners, back-off) and `tests/requirements-cache.test.js` (every write shows in the next `numbersFor` answer). Test files added since 24 November:
- `tests/campaigns.test.js`: the grant store (grants, labels, customers, moving a customer to one user, constraints and cascades), upgrading a version 1 database, and the shared session-phone cache
- `tests/paging.test.js`: server-side paging of users, campaign customers and requirements, including the second number's "Received by" value
- `tests/requirements-admin.test.js`: adding, editing and deleting requirements by hand, with the receiving number
- `tests/security-hardening.test.js`: media links reaching only public addresses; send-body allowlists, limits, refresh grace and replay, password change and the stream cap

`tests/single-session.test.js` now also covers sign-in takeover (`signed_in_elsewhere` with `takenOverBy`, and a logged-out token never reported as one) and the first-sign-in password rule: a new account and an admin-reset account are flagged, blocked from other routes (`password_change_required`) while `/auth/me` still works, must pick a different password, and are unblocked after the change. Tests that only need a working account created through the admin API call `completePasswordSetup` from `tests/test-database.js`. The directory leak check now looks for password fields and sealed or scrypt verifiers rather than the word "password", which the boolean flag contains. It also covers an admin being refused the Add Number dashboard pages and API (403) while still listing numbers, and deleting a number from the Add Number gateway (401/403 for others, the main number refused before anything reaches WAHA, WAHA's empty 200 passed through) and re-pairing: with a stream open, WAHA's `session.status` event clears the shared phone answer before the browser hears `inbox-status`, so the immediate re-check returns the new account key with no clock advance; the test fails if that clearing is removed.

Earlier files, as recorded on 24 November:
- `tests/team-chat.test.js` and `tests/team-chat-reset.test.js`, described under team chat
- `tests/database-migration.test.js`, which checks the one-time workbook import:
  - an unreadable credential rolls the whole import back and leaves an empty database
  - account and assignment IDs and their high-water marks are preserved, so new rows continue the old numbering
  - migrated passwords still sign in
  - the database reopens without the source workbooks
- `tests/single-session.test.js`, which covers one active session per account, explicit renewal after the idle warning and automatic sign-out
- `tests/coverage.test.js`, which covers who covers which chats and the matching notification visibility

Beyond these, `tests/away-intent.test.js` exercises name-first intake and the saved preview, salaam, withdrawal and clarification, repeat/echo handling, confirmed edits with `OLD:`/`NEW:` tagging, confirmed callback edits, chat ownership, separate and duplicate new projects, and restart recovery.

Replays on 21 November 2026 used the installed qwen3:4b, a temporary workbook and simulated WhatsApp delivery, through a harness kept outside the repository. They covered:
- name-first intake for new and returning customers, including a returning row whose saved name was `You`
- web3, NFT marketplace, AI chatbot and smart-contract requests, each saved with an exact preview
- consecutive edits that stacked `OLD:` lines, and repeated ERP requests that did not create a duplicate row
- the "Alex" name correction, a correction given as a bare name after "The name", and a name that already matched
- "OK" receiving no reply, and "What?" receiving fixed wording

A 23 November 2026 evaluation with qwen3:4b ran 15 name answers and 12 requirement answers in fresh chats:
- **Names:** every genuine name was accepted (Talha Javed, Muhammad Ali, Ayesha, Wei Chen, John Smith, Bilal Ahmed Qureshi). Every non-name was rejected (Batman, Pizza, asdfgh, Website, Mickey Mouse, Test, Xyzzz, "Your mom", "I dont want to tell").
- **Requirements:** genuine requests were saved, including "a website", a smart contract and Instagram marketing. Illegal, off-topic, vague and gibberish answers got the matching fixed reply.

A follow-up evaluation ran 62 real names through the full live flow twice and accepted all of them both times:
- 18 Pakistani, including "M Talha", "Syed Muhammad Ali Raza Naqvi" and "Abdus Salam"
- 12 Indian, including Sikh names
- 12 American, including "Hope Williams", "Mary-Kate Olsen" and "Connor O'Brien"
- 20 from elsewhere, including Vietnamese, Japanese, German, Spanish, Nigerian, Turkish, Russian and Polish names, Arabic "bin" and Dutch "van" particles, and Urdu, Hindi and Chinese scripts

It rejected all 14 non-names in both runs, including Spider Man, Laptop, "No name" and "Qwerty". After the `unsure` verdict was added, all 62 real names were still accepted without a confirmation question. Sunny, Sky, Prince, King Khan and "Tlha Javd" got the confirmation question. Live flows were checked for yes, no then a re-write, "What?" then haan, a second confirmation, and bilkul. Qwen can vary on borderline single words; "Moon", a Korean surname, was accepted in one run and rejected in another. "Elon Musk" was accepted as a real person's name. `tests/away-intent.test.js` covers the validation with a mocked model and the worldwide name forms with the code rules. One draft in the earlier runs hit the 60-second Ollama timeout. The live `data/offline requirements.xlsx` still contains test rows with junk names and requirements written by earlier versions (IDs 1, 4, 5 and 6). They have not been cleaned up. `tests/broadcasts.test.js` covers progress, deduplication, uncertain sends, the 30-recipient example across simulated chunk deadlines and the daily limit per number.

A separate replay used the installed local Qwen model, a disposable Excel workbook and simulated WhatsApp delivery. It exercised repeated interest, withdrawal, a subsequent acknowledgment and clarification, and a confirmed callback-number change. Actual handset behavior and live outbound delivery were outside that replay.

The server passed Node's syntax check. A local HTTP smoke check using disposable credentials verified health, rejection of anonymous identity requests, login, identity lookup, refresh, logout, and rejection of the revoked refresh cookie. The check confirmed the application requested port 8080 and exercised the routes on an ephemeral loopback port because a Node process already held 8080.

Run `npm test` for the SQLite and mock-WAHA integration suite. It covers login and idle expiry, role restrictions, profile management, username availability, contact photo lookup, voice messages, and sender-only deletion. `tests/assigned-numbers.test.js` covers assigned-number permissions, validation, per-user visibility, updates after account renames and deletions, ID retention and the on-disk columns. The deletion tests exercise personal hiding, rejected upstream requests, and concurrent retries. The earlier production dependency audit reported zero known vulnerabilities in the locked dependency tree at review time. Live WAHA delivery, attachment transfers, and upstream WebSocket traffic were outside the smoke check.

A subsequent live check traced label and history HTTP 502 responses to an outdated backend WAHA key. After synchronizing the local credential and reloading the backend, authenticated requests through port 8080 returned HTTP 200 for labels, chat overview, and a direct chat message page. The configured WAHA session reported WORKING.

## Maintaining this document

Update the affected sections alongside changes to backend behavior, permissions, configuration, storage, API contracts, and test coverage. After this section come "Client progress and reminders" and "Tasks", then one dated section per later change, oldest first; the newest is at the end of the file. When a later change replaces an earlier contract, say so in the earlier section and link the new one. Impersonation follows "Outsiders and realms"; "When a number leaves" is under "WhatsApp numbers"; assignment notifications, personal customer names and the admin chat list come just before the API reference. When you add a schema version, add its row to the table under "SQLite storage" and update `SCHEMA_VERSION` there. Distinguish mock tests from live checks and keep credentials and message contents out of examples.

## Client progress and reminders (Dashboard, Kanban, Calendar)

`backend/src/crm.js`, mounted at `/api/crm` (global routes, not per inbox). Schema versions 10 to 12 and 15.

- A **client** is an assigned customer, a `campaign_contacts` row. It carries `stage` (`new`, `interested`, `closed`, `waste`; `new` by default) and `stage_at`, and can be filed under one campaign code and one project. A client moved to another user from the chat list (`reassign`) keeps its stage, campaign and project. **Progress outlives the assignment.** When a client is unassigned (Assign Contacts, the chat's assignee menu) or the user loses the number (grant revoked, account deleted), the stage, campaign code and project are filed in `crm_progress` under the session, its phone and the customer, by database triggers, so every path is covered. A client never moved from New and under no code or project files nothing. While filed, the progress is invisible: it is on nobody's board and in no dashboard count. The next assignment of that customer on that number, to the same user or another, takes it back (a code only when it belongs to the new holder's realm). A client given to another user (the chat's assignee menu, or editing the user in Assign Contacts, as when two users' clients are swapped) carries its stage and code. Editing an assignment to a different customer replaces the row, so the old customer's progress is filed and not handed to the new one. Reminders are not touched by any of this: they stay with the user who wrote them. All of it is erased only when the number itself leaves Whatix or is paired to another phone (`campaigns.retire`, `crm.forgetNumber`), or changes realm (`realms.js`).
- **Campaign codes and projects** are two lists admins keep for their realm (Add Campaign and Add Project tabs). They are built from one definition, `LISTS` in `crm.js`: a campaign has a `code` (up to 40 letters, digits, spaces or `. _ - / #`), a project a `name` (up to 60, also `& ( ) + , '`). Both are unique per realm whatever the case, take an optional description of up to 200 characters, and are erased with an Outsider's realm (`crm.removeRealm`). Removing one leaves its clients and reminders under none (`ON DELETE SET NULL`).
- **Assigned to regular users** (2 December 2026, schema 17). An admin assigns each campaign code and project to any number of regular users of their realm. A regular user's lists (`GET /api/crm/campaigns`, `/projects`) hold only the items assigned to them, and they may file **their own** clients under those, or under none. They may not file under anything else, nor move a client out of an item that is not theirs (403). Admins are unaffected.
- A **follow-up** (`crm_followups`) is one contact made with a client: `action` (`call`, `message`, `meeting`, `other`), a **required** note saying what happened (up to 500 characters), who logged it and when. The reminder window copies that note into the reminder's note (frontend only; see the frontend document). Follow-ups are counted per client: per customer on one of our numbers (`session`, the `campaign_phone` it is paired to, and the customer's phone), whoever holds the client, so the count survives reassignment. Anyone who can see the client reads and logs them; each person removes only their own. They are erased with the number (retirement, realm change) and with an Outsider's realm. Each `/clients` row carries `followUps`, the count.
- A **reminder** (`reminders` table) is one user's own sticky note for a date: `phone_number` (optional client), `client_details`, `action` (`call`, `message`, `other`), `note`, `due_date` (`YYYY-MM-DD`), `due_time` (`HH:MM`, optional), `done`, `seen`. When the client number is one of the user's own clients, `session` records that client's WhatsApp number, and the reminder is erased when that number leaves Whatix (`crm.forgetNumber`, called from the number-retirement `forget`). Reminders go with their account (`ON DELETE CASCADE`), so deleting an Outsider removes the realm's reminders too.
- **Reminders shared with the client's users** (2 December 2026). A reminder written by an **admin** (Super Admin, Admin, Outsider, Sub-Admin) about a client is shared with every regular user that client is assigned to, in the writer's realm, on numbers the writer may open. A regular user's own reminders stay private. Each such user:
  - is told at once, in the bell, who added, updated, completed or reopened it (`reminder.shared` notices; the route waits for them to be saved, and a failure never undoes the change);
  - sees it on their calendar, read-only (`mine:false`, `shared:true`, the writer's `name`), next to their own;
  - gets it in their bell when it comes due, like its writer. Each person marks it seen for themselves (`reminder_seen`). A new date or time, or reopening it, announces it again to everyone. A change to its note alone does not.
  Only the writer edits, completes or deletes it. Implemented by `onReminder` in `crmRoutes` and `reminderShared` in `server.js`. Tests: `tests/reminder-sharing.test.js`.
- **One WhatsApp number at a time** (5 December 2026; `number`, `clientNumbers` and `onNumber` in `crmRoutes`). `/clients`, `/summary` and `/reminders` take `?session=NAME`, the number lookup on the Dashboard, Board and Calendar.
  - **Which numbers:** it must be a number the caller may open (`me.opens`: their own realm, and for an admin or Sub-Admin one allotted to them). Anything else, a malformed name or another realm's number, is 400 "Choose a WhatsApp number from the list.", never an empty answer that would confirm the number exists. An unknown name belongs to home (as everywhere in `realms.js`), so for the Super Admin it simply answers nothing.
  - **What it narrows:** only rows the caller could already see, so it can never widen access. Clients and figures: the client's `session`.
  - **Reminders:** a reminder tied to a number (a regular user's own client, `reminders.session`) belongs to that number. One tied to none (an admin's, which is also what is shared with users) belongs to every number its phone is a client on, among the clients the caller sees (`store.clientNumbers`, a light query). A note about no client, or about a phone that is nobody's client, belongs to no number and is listed under every one, so it never seems lost.
  - The bell (`/reminders/due`) and follow-ups are not narrowed.
- **Who sees what** (`viewer` in `server.js`): a regular user works with their own clients and reminders, plus the reminders shared with them; `?user=` is ignored for them. An admin (Super Admin, Admin, Outsider, Sub-Admin) sees the people of their own realm that the Users tab shows them (so a Sub-Admin never sees the Outsider's, and no admin sees the Super Admin's), limited to clients on WhatsApp numbers they may open. `?user=ID` narrows to one person; an ID outside that set is 400. Nothing crosses realms: another realm's client or reminder answers 404.

| Endpoint | Contract |
|---|---|
| `GET /api/crm/clients[?user=ID][&campaign=ID\|none][&project=ID\|none][&session=NAME]` | `{clients:[{id,phoneNumber,stage,stageAt,assignedAt,session,campaignPhone,userId,username,name,campaignId,campaignCode,projectId,projectName,followUps}],users?}`. `campaign` and `project` keep the clients filed under that item (`none`: under none); 400 for anything else. `users` (admins only) are the regular users for the filter. |
| `GET /api/crm/summary[?user=ID][&campaign=ID\|none][&project=ID\|none][&session=NAME]` | `{totals:{total,new,interested,closed,waste},byUser:[{userId,username,name,...counts}],byNumber:[{session,phone,...counts}],users?}`, largest first. |
| `PATCH /api/crm/clients/:id` | Body: any of `{stage}`, `{campaignId}`, `{projectId}` (an item of the caller's realm, or null for none). The client's own user, or an admin who may see it. A regular user may send a campaign or project only within the items assigned to them (or null), and only when the client's current one is also theirs or none; otherwise 403. Returns `{id,stage,stageAt,campaignId,campaignCode,projectId,projectName}`; 400 for an unknown stage or a malformed ID, 422 for an item that does not exist in this realm, 404 when the client is not theirs. |
| `GET /api/crm/campaigns`, `GET /api/crm/projects` | `{campaigns:[{id,code,description,createdAt,createdBy,clients,reminders,users?}]}` or `{projects:[{id,name,…same}]}`. Admins get every item of their realm, each with `users:[{id,username,name}]` (who it is assigned to). A regular user gets only the items assigned to them, without `users`. `clients` and `reminders` count what is filed under each. |
| `PUT /api/crm/campaigns/:id/users`, `PUT /api/crm/projects/:id/users` | Admins only (403). Body `{userIds:[…]}`, the full list (duplicates ignored, at most 500): regular users of the caller's realm that they may see (400 otherwise). Returns the item with its `users`. 404 for another realm's item. |
| `PATCH /api/crm/campaigns/:id`, `PATCH /api/crm/projects/:id` | Admins only (403 otherwise). Body: any of `{code}` (or `{name}`) and `{description}`, with the same rules as adding (400, 409 when taken). Renames the item, or changes its description. Clients and reminders stay filed under it, because they point at its ID. Returns the item with its `users`. 404 for another realm's item. (9 December 2026) |
| `POST /api/crm/campaigns`, `POST /api/crm/projects` | Admins only (403 otherwise). Body `{code,description?}` or `{name,description?}` (rules above; 400 when broken, 409 when taken). Returns the new item (201). |
| `DELETE /api/crm/campaigns/:id`, `DELETE /api/crm/projects/:id` | Admins only. Removes the item; its clients and reminders stay, under none. 404 for another realm's item. |
| `GET /api/crm/reminders?from=&to=[&user=ID][&project=ID\|none][&campaign=ID\|none][&session=NAME]` | Reminders due in the range (at most 100 days), each with `mine`, `projectId`, `projectName`, `campaignId` and `campaignCode`; `project` and `campaign` filter by the reminder's own tags. `users` for admins (everyone they may see, admins included). Someone else's reminder tied to a WhatsApp number the admin may not open is left out (their own, and notes tied to no number, always show). |
| `GET /api/crm/reminders/client?phone=digits` | The caller's own reminders about one client, whatever their date: open ones first, soonest first, at most 20 (the reminder window opened from a board card). |
| `POST /api/crm/reminders`, `PATCH /api/crm/reminders/:id`, `DELETE /api/crm/reminders/:id` | **Who may change one:** its writer, at any time, done or past. Since 9 December 2026 the head of the realm may also change anyone's reminder in it (the Super Admin at home, an Outsider in theirs), and their list marks those rows `editable:true` (`mine` stays false). Any other admin reads other people's reminders but cannot change them (404). An edit by the head keeps the reminder the writer's: its client is looked up among the writer's clients, a regular user's reminder still takes its client's project and campaign (a `projectId`/`campaignId` the head sends is ignored), and an admin's is shared only with the client's users on numbers that admin may open (`opensAs` in `recordViewer`). A reminder needs a `dueDate` and at least one of client number, client details or note. **Project and campaign:** an admin may send `projectId` and `campaignId` (an item of the caller's realm, or null; 422 when gone). A regular user may not (403). Their reminder always reads its client's project and campaign, worked out on every read (`reminderTag` in `crm.js`), so it follows when an admin changes the client. With no client of theirs it has none. The Add Project and Add Campaign counts and the calendar filters use the same rule. Changing the date or time, or reopening a done reminder, clears `seen` so it is announced again. |
| `GET /api/crm/reminders/due?at=YYYY-MM-DDTHH:MM` | The caller's own reminders, and those shared with them, that have come due on their own clock (`at` must be within 36 hours of the server's) and are neither done nor seen by them: what the notification bell shows. |
| `POST /api/crm/reminders/:id/seen` | Marks it looked at (opened or dismissed in the bell) for the caller: their own reminder, or one shared with them (404 otherwise). It stays on the calendar. |
| `GET /api/crm/followups?session=&phone=` | The follow-ups with one client the caller can see: `{count, followUps:[{id,action,note,at,mine,by:{id,username,name}\|null}]}`, newest first, at most 200 (`count` is the full number). 404 when the caller cannot see that client. |
| `POST /api/crm/followups` | Body `{session, phoneNumber, action, note}`. `note` (what happened) is required. Logs one and returns the same shape as GET (201). 400 for a bad action, or a note that is missing, blank or over 500 characters; 404 as above. |
| `DELETE /api/crm/followups/:id` | The person who logged it only (404 otherwise). 204. |

Tests: `backend/tests/crm.test.js` (projects, filters, reminder tags, the client-reminders list and follow-ups were added on 2 December 2026).

## Tasks

`backend/src/tasks.js`, mounted at `/api/tasks` (global routes, not per inbox). Schema version 13 (`taskSchema`). It uses the same `viewer` as the client records (`recordViewer` in `src/server.js`).

- An **admin** (the Super Admin, an admin, an Outsider, a Sub-Admin) creates, edits and deletes tasks for the **regular users** of their own realm, and sees the tasks of the regular users they may see. A **regular user** sees only the tasks assigned to them.
- A task has a title, description, status (`todo`, `in_progress`, `done`), priority (`urgent`, `high`, `normal`, `low`), optional due date (`YYYY-MM-DD`), an assignee, a checklist and comments. `done_at` is set while the status is `done`.
- `seen` is whether the assignee has looked at the task. It is cleared when the task is given to someone else. Unseen tasks that are not done show in the assignee's notification bell.

| Request | Who | Notes |
|---|---|---|
| `GET /api/tasks[?user=ID]` | everyone | `{tasks, users}`; `users` (the regular users of the realm) and `?user` are for admins. Each task carries `assignee {id, username, name}`, `createdBy`, `checklist`, `comments` (a count) and `seen`. |
| `POST /api/tasks` | admins | `{title, assigneeId, description?, priority?, dueDate?, status?, checklist?:[{text, done?}]}`. 422 when the assignee is not a regular user of the realm. |
| `GET /api/tasks/:id` | whoever sees it | The task with `thread:[{id, body, createdAt, author, mine}]`. 404 otherwise. |
| `PATCH /api/tasks/:id` | whoever sees it | An admin sends any field. The assignee may send only `status` and `check:{id, done}` (one checklist item); anything else is 403. |
| `DELETE /api/tasks/:id` | admins | Removes the task with its comments. |
| `POST /api/tasks/:id/comments` | whoever sees it | `{body}` up to 2000 characters. |
| `GET /api/tasks/unseen` | everyone | The bell: this user's tasks not looked at yet (empty for admins). |
| `POST /api/tasks/seen` | everyone | `{id}` marks one of this user's tasks as looked at; without `id`, all of them. |

Tests: `tests/tasks.test.js`.

## Message forwarding and pinned chats (8 December 2026)

| Endpoint (per inbox) | Contract |
| --- | --- |
| `POST /api/forwardMessage` | `{session, chatId, messageId}`. Forwards one existing message to one chat of the same number. 400 for a malformed chat or message ID, 502 when WhatsApp refuses or cannot find the message. Answers `{id, chatId}` (`id` is null when WAHA confirms without returning the message). |
| `GET /api/pinned-chats` | `{pinned:[chat keys]}`: this account's pins in this number, newest first, `no-store`. A regular user only gets pins that are still their customers. |
| `PUT /api/pinned-chats/:id` | `{pinned:boolean}`. Answers the new list. 400 invalid chat key, 409 at 20 pins. |

**Forwarding** (inbox router, `src/server.js`). The browser asks once per destination; the server rebuilds the body and calls WAHA `POST /api/forwardMessage {session, chatId, messageId}`, so the copy arrives marked "Forwarded" and media is forwarded without being uploaded again.
- **Validation:** the session must be the router's own; `chatId` a direct chat or a group; `messageId` a real WAHA ID (`true|false_<chat>_<id>`) whose embedded chat is well formed. Nothing else from the request reaches WAHA.
- **Limits:** every forward takes one unit of `sendLimit` (120 a minute per user per number), like any send. The browser offers at most 5 destinations per forward. Forwards are **not** counted toward the daily bulk limit, the same known gap as direct sends.
- **Regular users** (`campaign-access.js` `gate`): the message's own chat and the destination must both be customers assigned to them, otherwise 403. So a user cannot forward out of, or into, a chat that is not theirs, and cannot forward to groups.
- **Afterwards:** the copy is recorded in `sent` (the sender can delete it like any message they sent), and the shared chat list and message store are updated (`chats.sent`, `store.saw`); when WAHA returns no message the chat list is rechecked (`chats.recheck`).

**Pinned chats** (`src/pinned-chats.js`). A pin keeps a chat first in **that person's own** list of one number. Nothing is sent to WhatsApp; the phone's own pins are untouched.
- **Storage:** `app_records`, namespace `pins:<hash of the session>`, key = account ID, value = JSON list of chat keys (phone digits, `digits@lid`, or a group ID), newest pin first. No new table.
- **Rules:** at most `PIN_MAX` = 20 per person per number (409 beyond); changes by one account are applied one after another; an empty list deletes the row.
- **Regular users:** may pin only a customer assigned to them (403 otherwise); unpinning is always allowed; the list they read is filtered to their current customers.
- **Erasure:** the namespace is in `sessionNamespaces`, so it is erased when the number leaves (number isolation); deleting an account deletes its rows in every `pins:` namespace.

**Labels from the chat list** need no new route: the row menu uses the existing `GET /api/label-board` and `POST /api/business-labels/chat-labels`, with their existing permission checks.

**Since 10 December 2026:** admins' Forward dialog also lists every group of the number (`GET /api/chat-groups`), and the chat rows carry WhatsApp's own pins. See [the 10 December section](#per-number-prime-managers-assigning-to-managers-groups-in-forward-phone-pins-own-realm-dashboard-10-december-2026).

Tests: `tests/forward-pins.test.js` (the pin store; and against a mock WAHA: admin forward, 400/401/502 answers, regular-user 403s for source and destination, ownership of the forwarded copy, pin rules and the cap of 20). Full suite: 145 pass.

## CRM user filter follows the hierarchy (8 December 2026)

The `users` list that `GET /api/crm/clients` and `GET /api/crm/summary` return (the "Show clients of" filter on the Dashboard and the CRM board) used to hold the caller and the regular users only, so the head of a realm could not pick an admin under them. It now lists, in order: the caller ("(me)"); **for the head of a realm** (the Super Admin at home, an Outsider in theirs; `owner` on `recordViewer`, from `isOwner`) every other admin of the realm, marked `isAdmin:true`; then the regular users. An admin who is not the head (a home admin, a Sub-Admin) still gets only themselves and the regular users. `?user=` already accepted any account the caller may see, and the realm rules are unchanged: nobody is offered an account of another realm, and a Sub-Admin is never offered their Outsider. The Tasks filter is unchanged (tasks go to regular users only). Tests: `tests/crm.test.js`, `tests/realm-isolation.test.js`.

## Tasks follow the hierarchy (8 December 2026)

This replaces the rule in "Tasks" above that only regular users are given tasks. No schema change. `src/tasks.js`, `reports(me)`:
- **The head of a realm** (Super Admin at home, an Outsider in theirs; `owner` on `recordViewer`) gives tasks to the admins under them (home admins, Sub-Admins) and to the regular users.
- **Any other admin** (a home admin, a Sub-Admin) gives tasks to the regular users only.
- Nobody gives a task to themselves, to the head, to a fellow admin (unless they are the head) or outside their realm: 422.
- **Managing** a task (edit any field, reassign, delete) needs the assignee to be one of the caller's reports. **The assignee**, user or admin, sees it, changes `status` and `check`, and comments; any other field or a delete answers 403.
- `GET /api/tasks` for an admin returns their reports' tasks plus those given to themselves; `?user=` accepts a report or their own ID. `users` lists, for an admin who is not the head, themselves first (`self:true`, "(me)", a filter choice only), then admins (`isAdmin:true`, head only), then regular users.
- Every task carries `mine` (given to the caller). `GET /api/tasks/unseen` now answers for admins too, so a task from the head rings the admin's bell.
- A Sub-Admin or home admin does not see tasks the head gave to another admin. They still see all regular users' tasks, whoever created them, as before.

Tests: `tests/tasks.test.js` (both realms: head to admin, the admin working on it, 403 on edit and delete, 422 for upward, sideways, self and cross-realm assignment, 404 across realms). Full suite: 145 pass.

## Subscriptions of the Outsiders (8 December 2026)

`src/subscriptions.js`, wired in `src/server.js`. Whatix is sold to Outsiders; this is how the Super Admin runs what each one has paid for. **Only the Super Admin sees or changes any of it** (`superUserOnly`); the home realm has no subscription.

- **Demo:** registering an Outsider saves a demo of `DEMO_DAYS` = 15 days in the same transaction as the account (`subscriptions.startIn`).
- **Monthly:** payment is taken outside Whatix. The Super Admin records it by renewing for 1 to 24 calendar months, with an optional amount and note. The months are added to the end of whatever is still running (demo days already given are kept), or from now when it is over.
- **When the period is over:** nobody of that realm (the Outsider, Sub-Admins, users) can sign in. `accounts.login` answers 403 "Your subscription has ended. Contact your provider to renew it." only after the password was right (the `REALM_ENDS` column in `ROW`). Whoever is signed in is signed out: `endLapsedRealms` runs every minute over the in-memory `realmEnds` map (no database read) and at once after a change, ending sessions with `admin_revoked`. `barred()` also counts an ended realm, so its queued broadcasts stop and its people leave the team-chat directory. Nothing is erased; renewing gives everything back.
- **Not affected:** the Super Admin's impersonation of an account in an ended realm (he can still look in), and the home realm.
- **A realm with no row** is not limited. None should exist (new Outsiders get the row in their transaction, old ones in the schema step).
- **Ban and subscription are separate:** a banned Outsider stays banned after a renewal.

| Endpoint (Super Admin only) | Contract |
| --- | --- |
| `GET /api/admin/subscriptions` | `{subscriptions:[{id,username,name,banned,registeredAt,users,plan,status,startedAt,endsAt,daysLeft,endingSoon}],demoDays,warnDays,summary:{total,demo,active,expired,endingSoon}}`, soonest to end first. `status`: `demo`, `active`, `expired` or `none`. `endingSoon`: 5 days or fewer left. |
| `GET /api/admin/subscriptions/:id` | One Outsider, plus `history` (newest first, up to 100): `{id,kind,months,days,amount,note,endsAt,actor,createdAt}`, kind `demo_started`, `demo_extended`, `renewed` or `ended`. 404 for anyone who is not an Outsider. |
| `POST /api/admin/subscriptions/:id/renew` | `{months:1..24, amount?≤40, note?≤300}`. The plan becomes `monthly`. |
| `POST /api/admin/subscriptions/:id/demo` | `{days:1..90, note?}` adds demo days. 409 once the Outsider has been on a monthly subscription. |
| `POST /api/admin/subscriptions/:id/end` | `{note?}` ends it now and signs the realm out. 409 when already over. |

Every change is one transaction (read, write, history row) and answers the Outsider's row with its history. Tests: `tests/subscriptions.test.js` (the store with a fixed clock: demo, month arithmetic, extending, renewing during and after, ending, cascade; and against the real server: 403 for every other role of both realms, validation, the realm signed out and refused at sign-in with the right password only, home untouched, access back after renewal). Full suite: 147 pass.

**Not built:** an online payment gateway, automatic reminders to the Outsider, and any notice inside the Outsider's own screens that the end is near (they learn at sign-in). The time of the last minute before the end is not tested with a real clock; the every-minute sign-out uses the same function the tests exercise through "End now".

## "Our own" realms (8 December 2026)

An Outsider's realm can be tagged as the provider's own (`subscriptions.own`): a realm the Super Admin's organisation runs itself. It is **outside the subscription**: it never ends (`REALM_ENDS` is null for it, and `realmEnds` skips it), and renew, demo and end answer 409 while it carries the tag. `POST /api/admin/subscriptions/:id/own` with `{own:boolean, note?}` (Super Admin only; 400 unless boolean, 409 when nothing would change) sets or removes it and is recorded in the history (`own_set`, `own_cleared`). Tagging a realm whose period is over lets its people sign in again at once. Removing the tag puts the realm back on what it had; when that period ran out meanwhile, a fresh 15-day demo starts instead of an instant cut-off. Rows report `status:'own'`, `own:true`, `endsAt:null`; `summary.own` counts them and they sort last. Tests: `tests/subscriptions.test.js`.

## Subscription ending: notice to the realm, bell and grid (8 December 2026)

`NOTICE_DAYS` = 2 in `src/subscriptions.js`. `state()` now also returns `due`: not over, not our own, and 2 days or less left (`daysLeft` rounds up, so up to 48 hours).
- **The realm is told at sign-in.** The login, refresh and `/api/auth/me` answers carry `subscription` and `signedInAt`. `subscription` is null, or `{plan:'demo'|'monthly', endsAt, daysLeft}` when that account's realm ends within 2 days (`subscriptionNotice(session)` in `server.js`). It is computed from memory: `realmEnds` plus the new `realmPlans`, both filled by `loadRealmEnds`, with no database read. Everyone of the realm gets it: the Outsider, Sub-Admins and users. It is never sent for the home realm, a realm of our own, an ended realm (nobody of it is signed in) or an impersonation session. `signedInAt` is stamped on every successful password sign-in (`owner.signedInAt`), so the browser can show the notice once per sign-in. A refresh (every ~15 min) carries the notice too, so someone who stays signed in into the window gets it then.
- **Super Admin:** `GET /api/admin/subscriptions` adds `due` per row, `noticeDays`, and `summary.due`. The Super Admin's bell reads this list (no new route).
- **Outsiders grid:** `GET /api/admin/users?scope=outsiders` (Super Admin only, as before) adds `subscription` (the `state()` object) to each Outsider's row, not to their members. It costs one read of the `subscriptions` table per page. Nobody else's directory carries it.
- **Security:** a realm learns only its own end date, which it is meant to know. The grid field is behind the existing Super Admin check on `scope=outsiders`. No new route and no new table.
- Tests (`tests/subscriptions.test.js`): `due` at 12, 13 and 14.5 days into a 15-day demo; the grid field (Outsider rows only, absent from an Outsider's own directory); no notice with 15 days left; with 36 hours left the Outsider, Sub-Admin and user all get `{plan:'demo', daysLeft:2}` at sign-in and on `/me`, while the Super Admin and home admin and user get null; and `summary.due`. Full suite: 147 pass.

## Chat Campaign/Project pickers and quick replies (8 December 2026)
- **`GET /api/crm/clients?phone=<digits>`** (crm.js `customer()`): narrows the rows the caller already sees to one customer (7–15 digits, no leading 0; anything else → 400). Used with `session=` by the chat's Campaign/Project pickers. It only filters `visible()` rows, so realm, hierarchy and the regular-user "own clients only" rules are unchanged: another realm's customer gives `[]`, never an error that confirms it exists. Filing still goes through `PATCH /api/crm/clients/:id` (`{campaignId}` / `{projectId}`), one call per client row (one row per user holding the customer).
- **Quick replies** (`src/quick-replies.js`): Whatix's own list per WhatsApp number, typed after "/" in the chat. WAHA has no API for the WhatsApp Business app's quick replies (none in the WAHA docs or the WEBJS engine), so they cannot be imported; admins re-enter them once per number.
  - Routes on each inbox router (main number unprefixed, others under `/api/inboxes/:name/api`): `GET /api/quick-replies` → `{replies:[{id,shortcut,message,by,updatedAt}]}` (no-store, sorted by shortcut); `POST` (201), `PUT /:id`, `DELETE /:id` (204) behind `adminAccess`. campaign-access.js lets a regular user who holds the number through on GET only; writes stay admin-only (403).
  - Rules: shortcut = letters/digits/`_`/`-` in any script, 1–25, a leading "/" is dropped, unique per number ignoring case (409); message 1–2000 characters, trimmed; at most 100 per number (409); ids are 16 hex characters (anything else → 404). Writes are serialised per number so two admins saving the same shortcut at once get one row.
  - Storage: `app_records`, namespace `quick:<session key>`, key = id, value = JSON `{shortcut,message,by,updatedAt}` (`by` = the account's display name). No new table, no migration. `records().entries()` was added to sqlite.js to read a namespace in one query (≤100 rows).
  - Erasure: `quick:` is in `sessionNamespaces`, so a number deleted, re-paired or moved to another realm loses its quick replies with its other data (the DELETE builds its `IN (...)` list from that array).
- **Security / load:** nothing new reaches WAHA; reads are one indexed query of at most 100 small rows, and the frontend caches them for a minute per number and reads only when "/" is first typed. Messages are stored as plain text and rendered by React (no HTML). Tests: `tests/quick-replies.test.js` (store rules, gate, per-number lists, erasure on number deletion) and the `?phone=` cases in `tests/crm-numbers.test.js`; 149 tests pass.

## Owner's subscription page and per-person unread counts (8 December 2026)
- **`GET /api/my-subscription`** (server.js, after `loadRealmEnds`): only the owner of an Outsider's realm (`isOwner && not the Super Admin`), else 403; 401 signed out. Answers `{subscription:null}` for a realm marked as our own (no subscription), else `{subscription:{...state(row), history}, noticeDays}`.
  - The history is renewals, demo starts/extensions and endings with months, days, amount and dates. It never includes the Super Admin's note, the actor, or `own_set`/`own_cleared` (the provider's bookkeeping).
  - `subscriptionTab` (boolean) is sent by sign-in, refresh, `/api/auth/me` and the impersonation identity: `subscriptionTab(username)` = realm owner whose realm is in `realmEnds` (memory; own realms are not in it).
- **Per-person unread counts** (`src/chat-reads.js`, schema **v21**):
  - **Why:** WhatsApp has one read state per chat, so one person opening a chat cleared it for everyone. Whatix now keeps one per person per number.
  - **Table and index:** `chat_reads(session, account, user_id → users ON DELETE CASCADE, chat_id, read_ts seconds, marked)`, primary key `(session,account,user_id,chat_id)`, WITHOUT ROWID. The row `chat_id='*'` is the person's starting point in that number: messages before it are never counted, so there is no backlog at rollout or for someone given the number later. A partial index `wa_messages_incoming(session,account,ts) WHERE from_me=0` serves the count.
  - **Counts:** `unread(userId)` = incoming messages in the message store newer than max(starting point, now − 14 days) and newer than that person's `read_ts` for the chat. WhatsApp system rows are left out: `kind` in e2e_notification, gp2, call_log, revoked, ciphertext, etc. `message-store.js` now fills `kind` from `msg.type || msg._data.type`, since WEBJS puts it in `_data`. Linked-ID chats whose phone is in `wa_contacts` are counted, read and marked under `phone@c.us`.
  - **Answer:** `{enabled, chats:{key:{count,last(ms),marked?}}}`, where the key is digits for a phone, else the ID. At most 5000 chats. Cached 4 s per person; a read or mark clears that person's cache.
  - **Writes:** `read(userId, chatId, upTo ms)` never moves backwards, is capped at now, and clears `marked`. `markUnread` sets `marked=1`.
  - **Load:** all of it runs on the store's own connection (`storeDb`), never the main one. The query plan is a range scan of `wa_messages_incoming` plus primary-key lookups.
  - **Routes** (each inbox router): `GET /api/chat-reads` (no-store; for a regular user filtered to `req.campaign.numbers`), `POST /api/chat-reads/read {chatId, upTo}` and `POST /api/chat-reads/unread {chatId}`, which answer 204, 400 for a bad chat, and 403 through the number gate for someone else's customer, a group or an unknown linked ID. While the Super Admin is impersonating, the POSTs are a no-op 204, so viewing someone's account never changes their unread state.
  - **Limits:** only messages in the store are counted. Since 9 December 2026 the store keeps listening with nobody signed in and reads back what came during a gap (restart, WAHA down); see [Always listening and catch-up](#always-listening-and-catch-up-9-december-2026). A chat with more than 100 messages in one gap counts only the newest 100. `MESSAGE_STORE=off` answers `enabled:false` and the browser falls back to its old per-browser count.
  - **Erasure:** `store.erase()` deletes the session's `chat_reads`. `numberRetirement.forget` also deletes `chat_reads WHERE session=?`, for numbers whose router never opened. Account deletion cascades. A re-paired phone starts fresh, because rows carry `account`.
  - **Customer side unchanged:** reading in Whatix never sends blue ticks; that is still only the chat's "Allow messages to be read".
- Tests: `tests/chat-reads.test.js` (per-person counts, starting point, reading forwards only, marks, linked IDs, phone change, erasure, cache) and new checks in `forward-pins.test.js` (gate) and `subscriptions.test.js` (owner page, other roles 403, own realm null, no notes, no tag events). `tests/test-database.js` now also builds `messageStoreSchema` and `chatReadSchema`. 152 tests pass.

## Users per realm: limit, owner's request, Super Admin's answer (8 December 2026)
- An Outsider's realm (not "our own", not the home realm) may have `DEFAULT_USERS` people, the owner included: 20 unless `REALM_USER_LIMIT` is set in the environment. Per-realm override in `subscriptions.user_limit`; NULL means the default. Schema v22 (`userLimitSchema` in sqlite.js): `user_limit`, `users_requested_at`, `users_request_tries`. `subscription_events` is rebuilt to allow kind `users_limit`, with the new limit in a new `users` column.
- Enforced in `POST /api/admin/users`. The insert runs first, then `subscriptions.usersCheckIn(s,realm)` inside the same `accounts.add` transaction. It counts `users WHERE REALM=?` (index `users_realm`) and throws 409 `code:'user_limit'` when the count is over the limit, which rolls the account back. Two registrations at once cannot both take the last place (tested).
  - The owner gets "contact your Whatix provider", and `requestUsers(realm)` records or refreshes one open request (it keeps the first time and counts the tries).
  - A Manager gets "contact your admin".
  - The Super Admin impersonating gets "raise it on the Subscriptions tab", and no request is recorded.
  - The answer carries `{code,limit,used,owner,requested}`.
- An own realm has no limit. A realm that goes back to the subscription keeps its old limit. People already over a lowered limit are never removed; nobody new can be added until the realm is below the limit.
- `GET /api/admin/user-limit` (any admin): `{limit,used}`, or `{limit:null}` when there is no limit. Used by Register user.
- Super Admin routes (subscriptionRoutes, behind superUserOnly):
  - `POST /:id/users {limit 1–10000, amount?, note?}`: sets the limit, records `users_limit` and clears the request. Refused (409) for an own realm or a realm with no row.
  - `DELETE /:id/users-request`: dismisses the request without changing the limit.
- The list rows and the dialog carry `userLimit`, `usedUsers` (Outsider plus the people they created) and `usersRequest {at,tries}`. The summary has `usersRequests`, and the list has `defaultUsers`. `/api/my-subscription` adds `users:{limit,used}` and includes `users_limit` history entries, without note or actor.

## Renewal requests, chat CRM row, message replies (8 December 2026)
- **Renewal requests** (schema v23, `renewalRequestSchema`): `subscriptions.renewal_requested_at`, `renewal_request_tries` and `renewal_note`.
  - `state()` adds `renewable` (expired, or ends within WARN_DAYS=5) and `renewalRequest {at,tries,note}`. The request is shown only while the realm is renewable.
  - `store.requestRenewal(realm,{note})`: 409 unless renewable. Asking again keeps the first time, counts the try and replaces the note if a new one is sent.
  - `renew`, `extendDemo` and `setOwn(true)` clear the request (`answerRenewal`). So does `DELETE /api/admin/subscriptions/:id/renewal-request` (the Super Admin dismisses it). The summary gains `renewalRequests`.
  - Owner, signed in: `POST /api/my-subscription/renewal-request {note?}` (note up to 300 characters). It returns the same body as GET. It is refused for Managers, Agents and the Super Admin, and while the Super Admin is looking in as the owner. GET and POST share `mySubscription()`.
  - Owner whose subscription has ended (cannot sign in):
    - `accounts.login` returns `ended:{owner,realm}`, and the login route answers 403 `code:'subscription_ended'`. For the owner only (password already checked) it adds `renewalTicket`.
    - The ticket is random, kept in memory for 15 minutes, good for 3 uses, and at most 1000 are kept.
    - `POST /api/auth/renewal-request {ticket,note?}` (no session): limited to 10 per 15 minutes per IP. It answers 204, or 401 for a bad or used-up ticket.
- **Replies**:
  - `send-body.js` already took `reply_to`. For a regular user, a quote from another chat is still refused, except the same customer's linked-ID chat (`…@lid`). That chat is checked through `sameChat` → `senderPhone` (the WAHA lids lookup).
  - `chat-list.js slimReplyTo` keeps only `{id, participant, body≤500}` of `msg.replyTo`, and drops a base64 thumbnail sent in place of text. `slimMessage` applies it, so the message store and chat list keep it.
  - Live incoming events carry `quotedId` and `quoteText`.
- Tests: subscriptions.test.js (renewal flow, sign-in ticket) and the new send-body.test.js (reply rules, quote slimming). 154 pass.

## Payment receipts (8 December 2026, schema v24)
- `receiptSchema`:
  - `subscriptions.renewal_kind` ('renewal' = a paid period, 'demo' = more demo days).
  - Table `subscription_receipts(realm, event_id, mime, size, width, height, data BLOB, uploaded_by, created_at)`:
    - `event_id` NULL means the open request's receipt; the partial unique index allows at most one per realm.
    - `event_id` is UNIQUE and points to a history entry; deleting the entry deletes its receipt.
    - Both foreign keys use ON DELETE CASCADE, so receipts go with the Outsider.
- **receipts.js**:
  - `imageInfo` recognises JPEG, PNG and WebP by their first bytes and reads the size from the header without decoding.
  - `receiptImage` refuses:
    - anything else (SVG, HTML, PDF);
    - more than MAX_BYTES (1.5 MB, 413);
    - more than MAX_SIDE (6000 px) either way, which would be a decompression bomb for the viewer's browser.
  - `receiptBody`: `express.raw`, on the receipt routes only. The body is raw bytes, not base64, and is read only after the caller is checked.
  - `sendReceipt`: `private, no-store`, `Cross-Origin-Resource-Policy: same-origin`, nosniff, inline.
- **subscriptions.js**:
  - `requestRenewal(realm,{note,kind})`:
    - 'demo' is refused (409) for a realm that has paid.
    - Switching the request to 'demo' deletes its receipt.
  - `attachRequestReceipt` needs an open 'renewal' request and replaces any receipt already there.
  - `renew` files the request's receipt under the new 'renewed' entry. `answerRenewal` (demo days, the "our own" tag, a dismissal) deletes any receipt still waiting.
  - `attachEventReceipt` / `removeEventReceipt` work on PAID_KINDS (renewed, users_limit) of that realm only.
  - `history()` carries `receiptId`; `state().renewalRequest` carries `kind` and `receipt:{id}`. The image data is never read for lists.
  - Super Admin routes:
    - `GET /:id/receipts/:receiptId`
    - `PUT` and `DELETE /:id/events/:eventId/receipt`
- **server.js**:
  - Owner routes:
    - `PUT /api/my-subscription/renewal-request/receipt`: owner only, not while the Super Admin is looking in as the owner, 20 per 15 minutes per owner.
    - `GET /api/my-subscription/receipts/:id`: that realm's receipts only.
  - The owner's history adds `receiptId` for paid entries.
  - Sign-in screen:
    - `PUT /api/auth/renewal-request/receipt` with the `X-Renewal-Ticket` header. The ticket is checked before the body is read, and the route shares the 10-per-15-minutes IP limit.
    - Tickets now allow 6 uses.
  - The refused sign-in adds `renewalPlan`, and both request routes take `kind`.
- Tests: receipts.test.js (format and size checks, the store flow, cascade) and receipt routes in subscriptions.test.js. 156 pass.

## Always listening and catch-up (9 December 2026)

**The report.** Customers wrote overnight; in the morning the phone's WhatsApp showed them unread (even after the phone's away message answered them), but Whatix's chat list showed no unread counts at all.

**Cause.** The per-person unread counts (`chat-reads.js`) count from Whatix's own copy of messages (`message-store.js`). That copy was fed only by the WAHA event socket (`upstream-hub.js`), which opened with the first browser stream (`/api/incoming-text`) and closed 15 s after the last. Overnight nobody had Whatix open (and the 7-minute idle sign-out closes streams anyway), so the night's messages never reached the copy and counted as nothing. A server restart or deploy, or WAHA going down, made the same kind of gap.

**Fix (`LISTEN_ALWAYS` in `server.js`, `WAHA_ALWAYS_LISTEN`).**
- **Always listening.** Each inbox router subscribes a server-side subscriber of its own to its hub, so the socket opens at start and reconnects with the hub's usual back-off, with or without browsers. Every connected number gets its inbox at startup and on a check every minute (`startInboxes`, which before ran only with automatic replies on), so a number nobody has opened is heard too. Automatic replies stay off; nothing is sent. Cost: one WebSocket to WAHA per connected number, and the per-event bookkeeping that already ran while anyone was signed in.
- **Catch-up after a gap** (`src/message-catchup.js`, one per inbox, driven by the hub's `onState`). When the socket opens:
  1. **Where the gap starts:** when the socket last closed (in memory). After a restart, the newest customer message kept for the paired phone before the socket opened (`store.latest`, one step of `wa_messages_incoming`). Nothing kept: nothing to catch up. Never more than 14 days back. Reads start 120 s early; rows are upserts, so the overlap costs nothing.
  2. **Which chats:** WAHA's `chats/overview`, newest first, 50 a page. It keeps the chats active since then and stops at the first page with none (at most 10 pages and 200 chats). Only chats WAHA lists are read, so no phantom chat is ever created.
  3. **Their messages since then:** `GET /chats/:id/messages?limit=100&downloadMedia=false&filter.timestamp.gte=…`, 3 chats at a time with a 15 s limit each. They go to `store.backfill(chatId, messages, phone)`, one chat at a time with a flush after each, so the store's bounded queue never fills and live events are never pushed out. These reads include messages sent from the phone in the gap.
  - **Number isolation:** after each read the paired phone is checked again; if it changed, the run stops. Each backfilled row also carries the phone it was read for (`expect`), and `write` drops it if the session is paired to another phone by then. `app.forget` resets the catch-up.
  - **Failures:** a chat that fails is counted (`failedChats`) and the others go on. A run that fails (overview unreadable, number not connected) keeps the gap and is retried every minute while the socket is open. The gap is forgotten only after a run that had the socket open throughout. One run at a time per number.
  - **Status:** `GET /api/message-store` (admin roles, per inbox) adds `catchup:{runs,chats,messages,failedChats,lastRunAt,lastFrom,lastError,gapFrom,running}`.
- **Not changed:** blue ticks (reading in Whatix still never tells the customer), the counts' starting point per person, the browser.

**Load.** Catch-up reads WAHA only after a gap, mostly once per restart per number: a page or two of the overview plus one message read per chat active in the gap (at most 200). Listening adds no reads.

Tests: `tests/message-catchup.test.js` (5: messages from the gap counted as unread and the phone's away message not counted; a gap read from when the socket closed and only once; retry after a failed run, with a failing chat not stopping the others; a re-pair during the read files nothing under the new phone; the chat and page bounds). `tests/always-listen.test.js` runs the real server against a mock WAHA, with `WAHA_ALWAYS_LISTEN=on` and nobody signed in. The socket opens with no browser. A live message, and two more plus another customer's message written while the server was down, all show as unread for the Super Admin after the restart. 169 tests pass. Not run against the real WAHA. In particular, `filter.timestamp.gte` on WEBJS message reads is assumed from WAHA's API.

## Prime manager, CRM renaming, reminders, quick-reply media (9 December 2026)

**Prime manager** (`src/prime-managers.js`, schema 25 `prime_managers`).
- **Who.** A realm's managers are its admins under the owner: the Super Admin's admins at home, an Outsider's Sub-Admins ("Managers") in theirs. Until the owner chooses, the prime manager is the oldest manager who is not banned, so the first one ever created is prime from the start. When the chosen one is banned, deleted or loses admin status, the oldest manager left is prime. `prime_managers` has a row only once the owner has chosen (`realm` 0 is home; `user_id` cascades with the account).
- **New chats.** `primeAssign` in the inbox router runs for every message from a customer: live (the hub's `onEvent`, so it depends on always listening, `WAHA_ALWAYS_LISTEN`) and read back after a gap (`messageCatchup`'s `onIncoming`).
  - **Which messages:** direct chats only (`@c.us`, `@s.whatsapp.net`, or `@lid` resolved to a phone; never groups, broadcasts or our own messages).
  - **When it assigns:** when nobody on that number holds the customer, they are given to the prime manager. This happens only if the number is allotted to them (`opens`) and they are not barred.
  - **How:** `campaigns.claimIfFree` checks and assigns in one transaction, so an assignment made meanwhile is never undone. It uses the prime manager's own grant (`adminGrant`, as "take it myself" does), with `assigned_by` NULL (automatic). No bell notice is written.
  - **Unassigned customers:** a customer an admin unassigns is given to the prime manager again at their next message.
  - **Cost:** a chat already decided is not looked at again until an assignment or account changes (in memory, at most 5,000 chats per number). The prime manager is cached per realm until accounts change, and at most a minute.
- **Replaced on 10 December 2026 by one prime manager per number** (schema 27): the routes below no longer exist. See [Per-number prime managers…](#per-number-prime-managers-assigning-to-managers-groups-in-forward-phone-pins-own-realm-dashboard-10-december-2026). What follows is the earlier, realm-wide contract.
- **Routes** (owner only, `isOwner`; anyone else gets 403 and is never told who it is):

| Endpoint | Contract |
| --- | --- |
| `GET /api/admin/prime-manager` | `{prime:{id,username,name,chosen}\|null}` for the caller's realm (`no-store`). |
| `PUT /api/admin/prime-manager` | Body `{userId}`: that manager becomes prime. In one transaction, the previous prime manager's customers (every number; the rows themselves move, with stage, campaign and project) go to the new one, and so do their WhatsApp numbers (`admin_numbers`), so every moved customer can be opened. A customer the new one already held stays theirs. Returns `{prime, previous\|null, moved, numbers:[{session,phone}]}` (the numbers newly allotted). 422 for anyone who is not a non-banned manager of the realm (the owner, a regular user, another realm's admin), 400 for a bad ID. |
| `GET /api/admin/users` | For the owner only, the prime manager's row carries `prime:true`. Not in the Super Admin's Outsiders view. |

**CRM renaming and reminders.** See the `PATCH /api/crm/campaigns/:id` and reminder rows in [Client progress and reminders](#client-progress-and-reminders-dashboard-kanban-calendar). The server never refused editing a done or past reminder; the frontends now offer it everywhere too.

**Quick replies with a photo or video** (`src/quick-replies.js`, schema 25 `quick_reply_media`).
- **What a reply carries:** one file per reply, keyed by the number's quick-reply namespace and the reply ID. Lists add `media:{kind,mime,size,filename}|null`; the bytes are read only when someone picks the reply.
- **Text optional:** `message` may now be empty when the reply has media. To create one, POST `{shortcut,message:'',withMedia:true}`, then upload the file. Removing the media from a reply with no text is refused (409).
- **Accepted files:** recognised by their first bytes, never by the claimed type.
  - Photos: JPEG, PNG and WebP (`receipts.imageInfo`) and GIF, at most 5 MB and 6,000 px each way.
  - Videos: MP4 (an `ftyp` box of any brand but QuickTime's), at most 16 MB.
  - At most 200 MB per number.
- **Routes** (each inbox router):
  - `PUT /api/quick-replies/:id/media` (admins): raw bytes, any `Content-Type`, `X-File-Name` URI-encoded. The name is cleaned and cut to 120 characters. `mediaBody` refuses a body over 16 MB before reading it in full (413), and only after the role check.
  - `DELETE /api/quick-replies/:id/media` (admins).
  - `GET /api/quick-replies/:id/media`: anyone who may open the number; `campaign-access.js` lets a regular user holding it through. Served `private, no-store`, `attachment`, nosniff, same-origin.
- **Erasure:** deleting a reply deletes its file. The number's files go with it (`quickNamespace` in the number-retirement `forget`), like the replies.
- **Writes:** serialised per number with the replies' other changes.

**Tests:** `tests/prime-manager.test.js` (2).
- **Rules:** the oldest manager by default, `claimIfFree`, who may be chosen, the title moving customers with their stage and the numbers, and the fallback when banned or deleted. Deleting an Outsider takes the row.
- **End to end:** a real server and mock WAHA with always listening. A new customer goes to the prime manager, while a held one, a group and our own message change nothing. Only the owner sees and moves the title (a manager gets 403, and `prime` is absent from their user list). After the move, the customers and the number go to the new prime manager, and the next new customer does too.

**Other tests:**
- `tests/crm.test.js`: renaming, and the head of the realm editing a user's reminder that is done and past.
- `tests/quick-replies.test.js`: media checks, the cap, detach rules, removal with the reply, HTTP routes and roles, headers, the 413 limit, and erasure with the number.

172 tests pass. Not checked against the real WAHA: `@lid` senders depend on the linked-ID lookup already used by the chat list.

## Several photos and videos per quick reply (9 December 2026)

`src/quick-replies.js`, schema 26 (`quickMediaFilesSchema`). This replaces the earlier rule of one file per reply.
- **What a reply carries:** up to `MEDIA_PER_REPLY` (10) photos and videos, kept in the order they were added (`position`). Each file has its own random `file_id` (16 hex characters). The per-file checks are unchanged: JPEG, PNG, WebP or GIF up to 5 MB and 6,000 px a side, MP4 up to 16 MB, recognised by their first bytes. So is the cap of 200 MB per number across all replies.
- **Lists:** each reply carries `files:[{id,kind,mime,size,filename}]`. It also keeps `media`, the first file without its ID, or null, so clients written for one file keep working (the mobile app until it is updated).
- **Routes** (each inbox router):

| Route | Who | Contract |
| --- | --- | --- |
| `POST /api/quick-replies/:id/media` | admins | Raw bytes plus `X-File-Name`. Adds one file after the others and answers the reply (201). 409 at 10 files, or when the number's 200 MB would be passed. |
| `PUT /api/quick-replies/:id/media` | admins | Unchanged route, but now **replaces all** of the reply's files with this one (what single-file clients mean). |
| `DELETE /api/quick-replies/:id/media/:fileId` | admins | Removes one file. 404 if it is not on the reply. A reply with no text keeps its last file (409). |
| `DELETE /api/quick-replies/:id/media` | admins | Removes all files (409 when the reply has no text). |
| `GET /api/quick-replies/:id/media/:fileId` | anyone who may open the number | One file, with the same headers as before. Without `:fileId`, the first. `campaign-access.js` lets a regular user who holds the number reach both forms. |

- **Storage and cost:** one row per file. Every query is a range of the primary key. Listing never selects `data`, which is the last column, so a list reads no file bytes. Writes stay serialised per number.
- **Erasure:** unchanged. Deleting a reply deletes all its files, and a number leaving deletes its namespace.
- **Tests:** `tests/quick-replies.test.js` covers order, IDs, fetching by ID, removing one, the cap of 10, the last file of a reply with no text, PUT replacing all, the per-number total, deletion with the reply, the schema 26 upgrade keeping an old file as the first, and the HTTP routes and roles (POST, GET by ID, DELETE by ID, 403 for a regular user writing and for someone without the number). 174 tests pass.

## Per-number prime managers, assigning to managers, groups in Forward, phone pins, own-realm Dashboard (10 December 2026)

**A prime manager per number** (`src/prime-managers.js`, schema 27). An owner with several numbers has one prime manager for each.
- **Who:** for each number of the realm, the manager the owner chose for it while they stay a non-banned manager of the realm; otherwise the oldest non-banned manager **allotted that number** (`admin_numbers`). A number no manager has has none, and new chats on it stay unassigned.
- **Storage:** `prime_managers(realm, session, user_id, set_by, set_at)`, key `(realm, session)`, `user_id` cascading with the account. Rows go when the number moves to another realm (`realms.clearOthers`), is forgotten (`realms.forget`) or is retired (the number-retirement `forget` in `server.js`), so no title outlives a number.
- **Cache:** `primes.current(realm, session)` is cached per `realm|session` (at most 5,000 entries, one minute), cleared by `touch()` on any account or realm change. `primeAssign` asks for the current inbox's number.
- **Routes** (the realm's owner only, `isOwner`; anyone else 403):

| Endpoint | Contract |
| --- | --- |
| `GET /api/admin/prime-managers` | `{numbers:[{session,status,phone,main,prime:{id,username,name,chosen}\|null}]}`, the realm's numbers with the main number first (`no-store`). With WAHA unreachable, the numbers known in the database stand in (`status:'MISSING'`, `phone:null`). |
| `PUT /api/admin/prime-managers/:session` | Body `{userId}`. 400 for a bad session name or ID, 404 when the number is not the realm's, 422 for anyone who is not a non-banned manager of the realm. In one transaction: the choice is saved; the number is allotted to them if it was not (`allotted:true`); the previous prime manager's customers **on that number only** move to them with their CRM progress. Returns `{session, phone, prime, previous\|null, moved, allotted}`. |
| `GET /api/admin/users` | For the owner, each prime manager's row carries `prime:true` and `primeOf:[sessions]`. |

**Assigning a customer to a manager** (`src/campaigns.js`). The head of a realm and its managers can give a customer of the open number to another manager who has that number.
- `GET /api/campaign-contacts/managers` (admins): `{managers:[{id,name,username}]}`, the realm's non-banned managers (never the owner, the Super Admin or the caller) who may open this number, oldest first.
- `PUT /api/campaign-contacts/manager` (admins, `X-Campaign-Phone`), body `{phoneNumber,userId}`. 400 for a bad ID; 422 unless `userId` is in that list. `store.toManager` moves the customer into the manager's own grant (`adminGrant`, as "take it myself"), with the row's CRM progress, in one transaction. It answers like `/reassign` (`{id, username, removedFrom, fresh}`), and a fresh assignment writes the manager's bell notice (`contact.assigned`, `assignedBy`).
- Regular users still go through `/reassign`, the caller through `/self`.

**Groups in the Forward dialog.** The browser's Forward list was the chat list as far as it had paged, and only the campaign's chats under a campaign filter, so a group further down could not be chosen.
- `chats.groups()` in `chat-list.js` returns every group of the shared copy that the list would show (not notice-only ones), with its name.
- `GET /api/chat-groups` (admins, per inbox) answers `{groups:[{id,name}]}` from the copy, with no WAHA request once the copy is built. It gives 409 if the number is not connected or changed meanwhile, and 502 on failure.
- Regular users never see groups, and the forward route still refuses them (403).

**Chats pinned on the phone.** WAHA cannot pin a chat, so Whatix pins stay personal (`pins:<hash>`). WhatsApp's own pins are now shown, read only.
- `slimChat` keeps `_chat.pin` (WEBJS: the time it was pinned) and `_chat.pinned` (other engines). `phonePin(row)` reads either.
- A minute check counts a changed pin as a change, so a pin made on the phone with no new message is seen at the next check (about a minute while someone has the list open). A row kept for a newer live message takes the fresh pin.
- The first page (`offset` 0) of `GET /api/chat-list?limit=` also carries `pinnedChats`: the shown rows pinned on the phone that are not on that page, at most `PHONE_PINS` (10; WhatsApp allows 3), with their `recent` rows and phones. One pass over the copy in memory.
- Not checked against the real WAHA: the field name `pin` is WEBJS's, so other engines may report it differently.

**The Super Admin's Dashboard on his own realms.** Realms tagged as our own (`subscriptions.own`) are kept in the `ownRealms` set, rebuilt with `realmEnds` by `loadRealmEnds`.
- `GET /api/admin/own-realms` (Super Admin only) answers `{realms:[{id,name,username,numbers:[{session,status,phone}]}]}`, sorted by name.
- **`recordViewer` with `?realm=<ID>`** (`ownRealmView`): read only. It is allowed only for the Super Admin himself, so an impersonation tab, which carries the target's role, gets 403. Only GET of `/api/crm/clients`, `/summary`, `/campaigns` and `/projects` is allowed; anything else is 403. Only a realm in `ownRealms` is allowed, otherwise 404, as if it did not exist. He then reads that realm as its owner would: its people and its numbers (`?session=` must be one of them, else 400).
- **Labels:** the inbox gate also lets the Super Admin `GET /label-board` (only that) on a number of an own realm. Every other route of that number stays 403 to him, including chats, assignments, reads, label chats and label changes.
- Untagging a realm closes all of it again at once.

**Tests:**
- `tests/prime-manager.test.js` (3): per-number rules and fallback, the title moving one number's customers only, `list`, the schema 27 upgrade, and end to end the new routes plus assigning to managers (the owner to a manager, a manager to another, refusals, the bell notice).
- `tests/own-realm-dashboard.test.js`: everything above for `?realm=` and the label board, including untagging.
- `tests/chat-list.test.js`: pins kept, a pin noticed by a check, `pinnedChats` on the first page, `groups()`.
- `tests/forward-pins.test.js`: `GET /api/chat-groups` for an admin, 403 for a regular user.

179 tests pass. Also checked by hand in Chrome against a mock WAHA on 127.0.0.1: a pin made on the phone listed first with its mark, assigning to a manager from the row menu, a group not yet paged in forwarded from the dialog, the per-number prime manager strip and dialog, and the Dashboard's Organisation lookup (one realm with its labels, and all realms).

## Telling people a deploy signed them out (10 December 2026)

Sign-ins live in memory (`sessions` in `src/server.js`), so restarting the backend, which a deploy does when its image changed, signs everyone out. Before this change, the apps then said "Your session has expired", which was misleading.
- `STARTED_AT` is the time this process started. `staleRefresh` verifies the refresh cookie's signature and expiry first. A genuine token whose `iat` falls in a whole second before the start, and that has no takeover record, is `{restarted:true}`.
- **Where the reason is given:**
  - `POST /api/auth/refresh` answers 401 `{error:'Session expired', reason:'server_updated'}`.
  - `GET /api/auth/me` answers 401 `{error:'Authentication required', refreshable:false, reason:'server_updated'}`, so a page opened after the deploy can say it too.
- **Everyone else** is refused exactly as before, with no reason: no cookie, a malformed, forged or expired token, a sign-in made since the restart and then ended, or a token replayed in the same session.
- **Unchanged:** sign-out behaviour, tokens, cookies and expiry. No sign-in survives a restart. Nothing is stored. The only thing disclosed is "the server restarted after you signed in", and only to the holder of a genuine sign-in.
- **Known behaviour:** the old cookie is not cleared, so the sign-in page shows the message on every visit until the person signs in again (or the 7-day refresh token expires). A frontend-only deploy, where the backend image is unchanged, restarts nothing and signs nobody out.
- **Tests:** `tests/server-updated.test.js` (sign in, restart with the same database and secrets, the reason on refresh and on `/me`, and none for each of the cases above). 180 tests pass. Also checked by hand in Chrome on 127.0.0.1: an open tab showed the message within seconds of the restart, and so did a reload.

## Forwarding photos, videos, files and voice notes (checked 10 December 2026)
- **One path for every type:** `POST /api/forwardMessage` sends WhatsApp only `{session, chatId, messageId}`. Photos, videos, documents and voice notes therefore forward exactly like text, to contacts (`@c.us`, `@lid`) and groups (`@g.us`). Messages inside a group have the author at the end of their ID (`false_<group>@g.us_<id>_<author>`); `forwardSource` accepts that.
- **WAHA's answer:** WAHA WEBJS (`session.webjs.core.ts`) builds a stub message from the ID and calls wwebjs `forward()`. That has no type or group check and answers `{sent: …}`, not the new message. The server treats a reply without an ID as success: `{id:null}` plus `chats.recheck()`.
- **Open risk, real gateway only:** WAHA does not look the message up first. A message WhatsApp Web no longer holds (old, deleted, view-once) may fail with an error, or may report success while nothing arrives. This has not been seen on the real number yet.
- **Tests:** `tests/forward-pins.test.js` covers group-author IDs (phone and linked ID, our own and received) sent to contacts and groups. It also covers the `{sent:false}`, `{sent:true}` and `{}` answers, and checks that only the ID reaches WhatsApp.
- **Browser check** on the 127.0.0.1 mock: Forward shows on photo, video, file and voice-note bubbles. A contact's video went to a group and a contact in one go. A group member's photo went to a contact.

## Bulk albums as one job (16 December 2026)

**The problem.** A bulk message (11–30 people) with several photos or videos reached people with only the first photo. The browser made one server job per attachment, and jobs run first-in, first-out, so the second photo started only after the first job's whole run (10–15 minutes between batches, up to about 30 minutes). A fourth attachment was refused outright by the 3-unfinished-jobs limit.

**Now (`src/broadcasts.js`):**
- **The request.** `POST /api/broadcasts` accepts `parts:[{kind,text,file,convert}, …]`, 1–10 parts (`MAX_PARTS`), each checked like the old single body by `normalizePart`. Text is at most 64 KB (`MAX_TEXT`), and file names and mimetypes at most 255 characters. The old single body (`kind`, `text`, `file`, `convert`) still works unchanged, so the mobile app and open tabs keep working.
- **One job per album.** A job of several parts has `kind:'album'` and `parts:<n>`, and its payload is `{parts}`. A one-part request is stored exactly as before, so its digest, and the duplicate-request check, are unchanged.
- **Sending.** For each person the worker sends every part in order, with 0.8–2 s between parts (`nextPartGap`). The caption travels with the first part only; the browser puts it there.
  - After each part, the parts done so far are saved on the job (`partial`). A restart in the middle of an album records that person as `Delivery unconfirmed after interruption`, keeps the parts already sent, and never resends to them.
  - If WhatsApp asks for a pause (`retryAt`), the album stops for that person and the job pauses, as a single message does.
- **Results.** A person counts as reached only if every part was sent: `{number,ok,parts:[{ok,id,ack,error}, …]}`. When a part failed, the error reads `"2 of 3 parts sent · <first error>"`.
- **The limits that keep numbers safe are unchanged.** The whole album is one job toward the 3 unfinished jobs per user, and each person counts once toward the daily limit per number, whatever the number of parts. Each part is still one WhatsApp message.
- **`broadcastSender`** now takes the part's kind: `send(job, number, body, kind)`, so a single job can mix images, videos and files. `server.js` passes it through.
- **Media links:** `resolveBroadcastMedia` (`src/send-body.js`) downloads a link in a part as before. An album may carry at most one media link (400 "A bulk message can carry at most one media link."), so one request never makes the server download many outside addresses.

**Security and load.** Nothing new reaches WAHA beyond the messages themselves, and there is still one SQLite write per person and part. The request body limit is unchanged (52 MB). The browser stops a queued album whose files together pass 49 MB once Base64-encoded, so one album never holds more memory than a single large file did.

**Tests:** `tests/broadcasts.test.js` gains 2:
- An album is one job. 11 parts give 400, a bad part 400 and an empty list 400. The same ID sent again gives 202 and a different album 409. Each person gets the 3 parts in order, with the caption only on the first. A failed middle part reads "2 of 3 parts sent". A restart in the middle of an album does not resend.
- An album may carry at most one media link.

182 tests pass. Also checked in Chrome on 127.0.0.1 against a mock WAHA, with a 12-person campaign: 3 photos reached every person in order, with the caption only on the first, and a reload during the run kept the album's order, caption and progress.

## Sending API for another application (16 December 2026, schema v28)

Another server sends WhatsApp messages through **one** number, the session in `EXTERNAL_API_SESSION` (for the client, `Hope_club_ads`), with an API key instead of a Whatix sign-in. The integrator's guide is [EXTERNAL_API.md](EXTERNAL_API.md). The code is `src/external-api.js` and the tests are `tests/external-api.test.js`.

**Endpoints.**
- `POST /api/external/v1/messages`: a text, or up to 10 attachments (PDF, JPEG/PNG/WebP, MP4) with captions, to one phone number.
- `GET /api/external/v1/status`: whether the number is connected, and the limits used.

**Wiring in `server.js`.** For every `/api/external/` path, `external.guard` runs in place of the body parsers, before anything else reads the request. The router is mounted before `/api/inboxes`. Any other `/api/external` path answers 404.

**Settings.**
- **Required:**
  - `EXTERNAL_API_SESSION`;
  - `EXTERNAL_API_KEY_SHA256`: one to five SHA-256 hex digests, from `npm run api-key` (`scripts/external-api-key.mjs`).
- **Recommended:**
  - `EXTERNAL_API_PHONE`: sends only while the session is paired to that phone;
  - `EXTERNAL_API_ALLOWED_IPS`: addresses or CIDR ranges, checked against `req.ip` (behind Caddy with `TRUST_PROXY=1`).
- **Limits:** `EXTERNAL_API_DAILY_LIMIT` (distinct people per 24 h, 100, at most 1,000), `EXTERNAL_API_PER_RECIPIENT_DAILY` (5, at most 50) and `EXTERNAL_API_PER_MINUTE` (20, at most 120).
- **Errors turn it off.** Any invalid value turns the API off and logs why. The key itself pasted in place of its digest is refused.
- **Where they are set.** `deploy/compose.override.yaml` and `deploy/reference/compose.yaml` pass them from `/opt/whatix/.env`.

**Security, in request order.**
1. Every path answers 404 while the API is off.
2. A request with an `Origin` header (a browser) gets 403.
3. The address must be on the allowlist, when one is set.
4. Wrong keys are limited per network (`failureLimiter`: 20 in 15 minutes, then everything from that network is refused, the right key included).
5. The key is checked as `Bearer wxk_<43 base64url characters>`: its SHA-256 digest is compared in constant time against every stored digest. The key is never stored or logged. A key is named by the first 12 hex digits of its digest.
6. **Only then** is the body read (`application/json`, at most 50 MB). At most 4 bodies are read at once, and at most 3 requests wait their turn, so memory stays bounded.
7. The input is strict (`readMessage`):
   - unknown fields are refused, including `session` and any URL, so the number cannot be changed and the server never downloads anything;
   - `to` must be one phone number;
   - each file is base64, and its first bytes must match its type (`%PDF-`, JPEG, PNG and WebP signatures, MP4 `ftyp`);
   - size limits: photo 5 MB, video 16 MB, PDF 30 MB, 37 MB in all;
   - file names are cleaned.
8. **Idempotency-Key (required).** The same key and request body replay the stored answer; a different body gets 422; a request still sending gets 409. Two identical requests at once send once.
9. Limits are checked, and the request recorded, in one transaction, and sends are made one request at a time. A request that delivered nothing does not count toward the limits.
10. The number must be connected and, when `EXTERNAL_API_PHONE` is set, still on that phone. The recipient may not be the number itself.
11. Each part's WAHA body is built field by field (`wahaSender`, `redirect:'error'`). Parts go in order, 0.8–2 s apart, and the first failure stops the rest (`partial`).
12. Answers never carry WAHA errors, session names, the number's phone or file data. `Cache-Control: no-store` applies, and no CORS headers are sent for foreign origins.
13. Nothing else of Whatix accepts the key. A Whatix sign-in cookie does not open this API.

**Records** (`external_api_requests`, schema v28):
- **What is kept:** the key's 12-digit ID, the Idempotency-Key, the session, the recipient, the request's digest, the state, whether anything was delivered, the answer, the caller's network and the time. Never the texts or files.
- **How long:** 30 days (an hourly sweep).
- **With the number:** erased when it is removed (number isolation, `external.forget` in the number retirement).
- **After a restart:** a request still "sending" becomes `unconfirmed` (502) and is never sent again.

**Not done.** The Super Admin has no screen for these records or for the keys; keys are managed through the server settings. API sends do not count toward the bulk daily limit of the Whatix screens (`BULK_DAILY_LIMIT_PER_NUMBER`), and the API has its own. Their messages show in the number's chats in Whatix like any message sent from the phone.

**Tests:** `tests/external-api.test.js` (9):
- settings;
- strict input;
- access: no key, a wrong key, a browser, the failed-key limit, the allowlist;
- a PDF, photos and a video in order, from the configured number, with captions and no stored content;
- idempotency, including two identical requests at once;
- each limit;
- a disconnected number, a re-paired number, the number itself as recipient, and a partial send;
- restart recovery, and erasure with the number;
- end to end with the real server and a mock WAHA with two numbers: only `Hope_club_ads` is sent from, a sign-in cookie is not a key, a 40 MB body without a key gets 401 before it is read, and other routes and versions refuse the key.

191 tests pass.

**Local database note:** while this was built, the development database `backend/data/whatix.db` was upgraded to v28 by an accidental start of the server. The v27 copy is beside it (`whatix.db.pre-v28-2026-12-16T08-30-56-057Z.bak`).

## Forwarded messages can be deleted (16 December 2026)

A forwarded copy is the forwarder's own message, deletable like any message they sent (`sent.record`). However, WAHA's WEBJS engine answers `POST /api/forwardMessage` with `{sent:true}` rather than the new message, so the copy was never recorded and never showed Delete.

**Fix in `/api/forwardMessage` (`server.js`).** When the answer has no ID and the destination is a one-to-one chat (`@c.us`/`@lid`; group sends are not deletable, as with other sends), `forwardedCopy` looks for the copy. It lists the chat's own messages since the forward began (`filter.fromMe=true`, `filter.timestamp.gte` = start − 5 s, `downloadMedia=false`), trying up to 4 times, 0.7 s apart. It takes the newest message that meets all of these:
- its ID is `true_<chat>_…`;
- it is not marked unforwarded (`isForwarded` / `_data.isForwarded` not `false`);
- nobody has recorded it yet (`sent.known`, new in `sent-messages.js`).

That copy is recorded as the forwarder's, put in the chat list and message store, and its ID is returned.

**One forward per chat at a time.** Forwards to one chat run one at a time (`forwardTurn`), so two forwards to the same chat never take each other's copy. If no copy is found, the forward still succeeds with `id:null`, and the chat list rechecks, as before.

**Not fixed retroactively.** Forwards made before this change stay undeletable, because nothing recorded who made them.

**Tests:** `tests/forward-pins.test.js` covers a WEBJS-style answer. The copy becomes the forwarder's only. Passed over are an older forwarded message, a message typed on the phone, and a copy someone else already owns. A forward whose copy never appears still succeeds with no ID. 191 tests pass.

## A manager's first message takes an unassigned customer (18 December 2026)

**The request.** When a Manager (an Outsider's realm) or an Admin (the main realm) messages a customer nobody holds, for example from New chat, that customer becomes theirs. Before, the customer stayed unassigned until they replied, and then went to the number's prime manager, whoever had written to them.

**Rule (`senderClaim` in the inbox router, `src/server.js`).** After WhatsApp accepts a message, the sender takes the customer when all of these hold:
- the sender is an admin who is **not the head of the realm**: the Super Admin's admins at home, an Outsider's Managers. The Super Admin's and an Outsider's own messages leave the customer unassigned (the owner's choice, 18 December 2026); the prime manager still gets them if they reply;
- the sender is not barred and may open the number (`opens`);
- the chat is one customer (`@c.us`, `@s.whatsapp.net`, or `@lid` resolved to a phone), never a group;
- nobody on that number holds the customer. `campaigns.claimIfFree(session, phone, customer, userId, actor)` checks and assigns in one transaction, so a customer somebody holds is never taken. `actor` (new, optional) is recorded as `assigned_by`: the sender's own ID here, still NULL for the prime manager's automatic pick-up.

**Where it runs.** Every way a person sends: the send proxy (`sendText`, `sendImage`, `sendVideo`, `sendVoice`, `sendFile`; not `sendSeen`), `POST /api/forwardMessage`, and each person reached by a bulk message (the broadcast worker, for the job's owner). Not the sending API for other applications, which has no person behind it.

**What it does not change.** A regular user can only message their own customers, so nothing applies to them. A customer's own first message still goes to the prime manager when nobody holds them. The assignment is the sender's own grant (`adminGrant`), like "take it myself", so CRM progress filed for that customer comes back with it. No bell notice is written for one's own pick-up.

**Cost and safety.** It runs after the send and is never awaited by it, so a failure changes nothing for the message. A chat already decided is skipped from memory until an assignment or account changes (`senderChecked`, at most 5,000 chats per number). The account comes from the cached account list. It can never cross realms: the sender has already passed the number gate, and `opens` is checked again.

**Tests:** `tests/prime-manager.test.js`, end to end with a mock WAHA: a manager's message takes a free customer; the Super Admin's does not; a customer another manager holds stays theirs; a manager without the number is refused the send (403); the manager who writes after the head takes the customer; a second manager's message changes nothing; no bell notice. 191 tests pass. Not checked in a browser or against the real WAHA.

## Forwarded messages still had no Delete on the real gateway (18 December 2026)

**The report.** After the 16 December fix was live, a message forwarded from Whatix into a contact's chat still had no Delete, while a plain message did. The fix had only ever run against the mock. The real WAHA was not reachable from the development machine, so the cause was not observed; `forwardedCopy` in `src/server.js` was hardened against the three ways it can miss:
- **The copy's ID names the chat in its other form.** The lookup required `true_<chatId>_…`. WhatsApp keeps many customers' chats under a linked ID, so a forward addressed to `<phone>@c.us` gets a copy whose ID is `true_<lid>@lid_…` (and the reverse). The messages read are that chat's own, so any one-to-one ID (`true_<digits>@c.us|lid|s.whatsapp.net_…`) is now accepted. This is the likeliest cause.
- **The filters.** If WAHA refuses `filter.fromMe` / `filter.timestamp.gte`, or (after the first try) answers them with nothing, the chat's newest 20 messages are read without filters and checked here. A message's time is `timestamp`, else `_data.t`.
- **The copy shows late.** In the request it is looked for 3 times over about 1.4 s (`forwardWaits`), so a forward is not held up. If it is not there, the forward answers `id:null` as before and the lookup goes on behind the answer for about 30 s (`forwardLate`: after 2, 5, 10, 18 and 30 s). A copy found then is recorded as the forwarder's (`sent.record`) and put in the chat list and message store. The window now starts 20 s before the forward (was 5).

Unchanged: only a copy marked forwarded (not `isForwarded:false`), sent by this number, in the window and not yet anyone's is taken; forwards to one chat run one at a time in the request. The late lookup runs outside that turn; two people forwarding to the same chat within seconds, both late, could get each other's copy (each still gets one).

**Deleting it** is the existing `DELETE /api/messages/:id` with `scope:'everyone'`, which revokes the forwarded copy on WhatsApp like any sent message.

**Tests:** `tests/forward-pins.test.js` adds: a copy whose ID is under a linked ID, a gateway that refuses the filters (the copy has only `_data.t`), and a copy that appears after the answer and becomes the forwarder's. 191 tests pass. **Still not run against the real WAHA.** If Delete is still missing after this is deployed, `GET /api/<session>/chats/<chat>/messages?limit=5&filter.fromMe=true` on the server right after a forward will show what the gateway returns for the copy.

## The "Needy" label archives the chat on WhatsApp (18 December 2026)

**The request.** Applying the "Needy" label to a chat also moves that chat to WhatsApp's Archived chats.

**How (`src/business-labels.js`).** `archivesChat(label)` matches the label's name against `ARCHIVING_LABELS` (`['needy']`, trimmed, any letter case), on every number; a number with no label of that name is unaffected. Both routes that put a label on a customer do it, so the chat header's and the chat row's label pickers, the CRM board and a label import are all covered:
- `POST /api/business-labels/chat-labels`: after WhatsApp confirms the change, when a Needy label was newly put on a chat, that chat (the one the label went on, which may be the linked-ID chat) is archived.
- `POST /api/business-labels/:id/contacts`: when the status is `added`.

The call is `POST /api/<session>/chats/<chatId>/archive` on WAHA (10 s limit). The answer gains `archived: true|false` only when archiving was tried. The label is already on by then, so a failed archive never fails the label change; it is logged and reported as `archived:false`.

**What it does not do.**
- A chat that already carried Needy is not archived again; removing Needy does not unarchive.
- A label applied on the phone itself is not seen by the server, so nothing is archived (the phone user can archive there).
- WhatsApp itself brings an archived chat back when a new message arrives, unless "Keep chats archived" is on in the phone's settings.
- Whatix's own chat list has no Archived section: the chat stays in the list here.

**Security and cost.** No new route and no new input: the chat ID is the one the label change already validated and that the caller was already allowed to label (the number gate and, for regular users, their own customers and the 60-a-minute label limit). One extra gateway call, only for this label.

**Tests:** `tests/chat-labels.test.js`, "the Needy label archives the chat on WhatsApp": other labels archive nothing; Needy archives once; already-Needy and removal do not; a move on the linked-ID chat archives that chat; the single-label route; a refused archive still labels (`archived:false`); an unconfirmed label change archives nothing. 192 tests pass. **Not run against the real WAHA**; the archive path is WAHA's documented one and was not observed on the WEBJS engine here.

## "Needy" did not archive on the live number; the Archive filter (18 December 2026, later)

**The report.** With the section above deployed, a chat given the Needy label stayed out of WhatsApp's Archived chats. The owner also asked for an "Archive" choice in the Chat tab's campaign filter that lists the archived contacts.

**What was checked.** The route the pickers call and the WAHA call (`POST /api/<session>/chats/<id>/archive`, no body) are right: read in WAHA's source at the deployed version. Two things in that source explain a silent failure, and the first version had no defence against either:
- WAHA (WEBJS) answers `true` as soon as the command is handed to WhatsApp Web. It never looks whether the chat became archived.
- It does not look the chat up either. Given an ID WhatsApp does not keep the chat under (the label goes on `<phone>@c.us`, the chat is under a linked ID), the command acts on no real chat.

The real gateway was not reachable from the development machine, so which of these happened was not observed.

**Archiving now (`src/chat-archive.js`, used by `business-labels.js`).**
1. The customer's real chat is found first: the ID the label went on, the IDs `idsFor` knows and WhatsApp's own phone-to-linked-ID answer (`/lids/pn/<phone>`) are asked for in one `chats/overview?ids=` read. That read only filters existing chats; it never creates one. The chats found are archived; none found (or unreadable): the given ID.
2. The result is read back (`_chat.archived`) after 0.4, 1.2 and 2.5 s, and the call is made once more if WhatsApp still shows the chat unarchived.
3. `archived:true` is answered only when WhatsApp shows the chat archived, or when it could not be read back and WAHA accepted the call. A chat already archived counts as archived and nothing is sent.
4. Anything short of a confirmed archive is logged in one line: `Archiving a labelled chat: NOT archived (chat IDs tried …, chat found …, WAHA HTTP …, read back …)`. No phone numbers are in it.

The label match is now the word at the start of the name (`archivesChat`: "Needy", "NEEDY 🙏", "Needy clients"; not "Not needy").

**The Archive filter: `GET /api/archived-chats?offset=&limit=`** (1-50, default 20), in the inbox router. The customers whose chat WhatsApp keeps under Archived, newest activity first, in the shape of `/api/label-chats` (`{members, chats, recent, phones, total, count, next, activityPending}`).
- **Source:** the shared chat list in memory. `slimChat` now keeps `_chat.archived`, which WAHA's overview carries for every chat (`chat-list.js`: `isArchived`, `archived(account)`, `setArchived`). WhatsApp is not asked per request.
- **Freshness:** a chat archived through Whatix is marked at once. One archived or unarchived on the phone shows when WAHA sends `chat.archive` (the upstream socket now subscribes to it), otherwise at the list's next check (about a minute for recently active chats, the 3-hourly rebuild for old ones).
- **What is listed:** direct chats only, one entry per customer (a linked-ID chat under its phone when known, from the chat list or the label board, `board.phoneOf`).
- **Who sees what:** a regular user gets only their own customers (`req.campaign.numbers`); `/archived-chats` is on the regular-user gate's list in `campaign-access.js`. The number gate applies as to every inbox route.

**Limits.** If WAHA's `_chat` is missing from the overview (its issue #1744 says this can happen), nothing is listed and archiving is reported as accepted, not confirmed. WhatsApp itself un-archives a chat on a new message unless "Keep chats archived" is on in the phone. WAHA issue #1128 reports archives made through WhatsApp Web not showing on the phone for some accounts; if the log line says the read-back was `true` and the phone still shows the chat, that is this, and no code here changes it.

**Tests:** `tests/chat-labels.test.js` (the chat under a linked ID is the one archived; accepted but not done is retried; never done is `archived:false`; already archived sends nothing; which names archive) and `tests/label-chats.test.js` (the archived list: order, paging, linked ID under its phone, no group, WhatsApp not asked, bad input 400, a regular user's own only, 401 signed out). 194 tests pass. **Not run against the real WAHA.**

## Archived chats leave the normal chat list (18 December 2026, later still)

**The request.** Archiving now works on the live number. An archived contact must no longer show in the normal chat list, only when "Archive" is chosen in the campaign filter.

**Server.**
- `chat-list.js` `pageOf` (the pages of `GET /api/chat-list`) skips a chat WhatsApp keeps under Archived, and so does the first page's phone-pinned extra. `rowsOf` does not, so `/api/archived-chats` and `/api/label-chats` still answer those rows. `get()` (the whole list, for Assign Contacts and Unassigned contacts) is unchanged: those are lists of contacts, not of chats.
- `GET /api/archived-chats?all=1` answers `{members, total}`: every archived customer's key (a regular user's own only). The browser needs it because a chat can also be listed from the browser's own history or a live message, not only from the server's pages.
- A customer's message into an archived chat asks for a check of the list in a moment (`place` → `settle`), since WhatsApp takes such a chat out of Archived.

**Decisions.** A campaign filter still lists its members when their chat is archived (choosing "Needy" would otherwise always be empty); only the unfiltered list hides them. If the phone has "Keep chats archived" on, a new message does not bring the chat back, here as on WhatsApp.

**Tests:** `tests/label-chats.test.js`: `?all=1` (admin and regular user), and the chat list's pages hold none of the archived chats. 194 tests pass. Not run against the real WAHA.

## "Waste" archives too; labels bring a chat back out of Archived (18 December 2026, last)

**The request.** The "Waste" label archives the chat as "Needy" does. Taking the Needy / Waste label off a contact, or giving the contact another label, moves the chat out of Archived automatically, so it shows in the normal chat list again.

**Rules (`src/business-labels.js`, both label routes).** `archivesChat` matches a name starting with the word "needy" or "waste". After a label change WhatsApp confirmed:
1. An archiving label was newly put on: the chat is archived (as before), whatever else changed.
2. Otherwise, another label was newly put on: the chat is unarchived, **also when Needy / Waste is still on it** (the owner's wording: a contact assigned another label moves out of the archive). The Needy / Waste label itself is left on.
3. Otherwise, an archiving label was taken off and none is left on any of the customer's chat IDs: the chat is unarchived. Taking one of two off keeps it archived.
4. Taking off an ordinary label changes nothing.

Rule 2 applies to any archived chat, including one archived on the phone without such a label. `POST /:id/contacts` follows rules 1 and 2.

**How (`src/chat-archive.js`, `archive(chatId, false)`).** The same lookup and read-back as archiving, with `POST …/unarchive`. Only chats WhatsApp shows archived are sent the call; when none is, or the chat cannot be read, nothing is sent and the answer carries no field. The chat list in memory is asked first (`chats.archivedNow`). For rule 2 WhatsApp is asked only when that list shows one of the customer's chats archived, so an ordinary label change (and a label import) never costs a gateway request; a chat archived on the phone in the last minute, or a change made before the list is built after a restart, is therefore not brought out by rule 2. For rule 3 WhatsApp is asked unless the list knows the chat is not archived. The answer gains `unarchived: true|false` only when it was tried. The chat list's copy is marked (`setArchived(id,false)`), so the chat is back in `GET /api/chat-list` pages at once.

**Tests:** `tests/chat-labels.test.js`, "Waste archives; removing it or giving another label unarchives": each rule above, the phone-archived case, an unarchive WhatsApp ignores (`unarchived:false`), the single-label route, and when WhatsApp is and is not asked. 196 tests pass. Not run against the real WAHA.
