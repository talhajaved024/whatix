import {campaignRoutes,campaignStore,campaignPhone} from './campaigns.js';
import {sessionPhones} from './session-phones.js';
import {badPage,pageMeta,pageRequest,searchTerm} from './paging.js';
import {campaignAccess,AVAILABILITY_MAX_AGE_MS} from './campaign-access.js';
import { mountNumberManagement, dashboardUpgrade, validInboxName } from './numbers.js';
import { upstreamHub } from './upstream-hub.js';
import { chatList, slimReplyTo } from './chat-list.js';
import { profilePhotos } from './profile-photos.js';
import { assignmentNotices } from './assignment-notices.js';
import { contactAliases } from './contact-aliases.js';
import { intakeRequirements, requirementStore, requirementRange, senderPhone, linkedPhone, peerPhone, receivedDate } from './offline-requirements.js';
import 'dotenv/config';
import { dirname, join, resolve } from 'node:path';
import { sentMessages, validMessageId } from './sent-messages.js';
import { businessLabelRoutes } from './business-labels.js';
import { labelBoard, boardView } from './label-board.js';
import { messageStore } from './message-store.js';
import { messageCatchup } from './message-catchup.js';
import { connectDatabase } from './sqlite.js';
import { labelDeletionRoutes } from './label-deletion.js';
import { personalChats } from './personal-chats.js';
import { pinnedChats } from './pinned-chats.js';
import { quickReplies, quickMediaStore, mediaBody } from './quick-replies.js';
import { chatReads } from './chat-reads.js';
import { primeManagers } from './prime-managers.js';
import { callEvents, createCalls } from './calls.js';
import { broadcastQueue, broadcastSender, BULK_MAX, dailyLimitFromEnv } from './broadcasts.js';
import { recipientHistory, recipientKey } from './recipient-history.js';
import { numberHealth } from './number-health.js';
import { awayResponder, intakeModel, listenForAwayMessages } from './away-replies.js';
import { busyResponder } from './busy-replies.js';
import { chatCoverage } from './coverage.js';
import { numberRetirement } from './number-retirement.js';
import { waitingAlerts } from './waiting-alerts.js';
import { teamChat } from './team-chat.js';
import { openWhatix } from './whatix.js';
import { realmStore, HOME } from './realms.js';
import { crmRoutes, crmStore } from './crm.js';
import { taskRoutes, taskStore } from './tasks.js';
import { accountStore } from './accounts.js';
import { receiptBody, receiptImage, sendReceipt } from './receipts.js';
import { subscriptionRoutes, subscriptionStore, PAID_KINDS, expired as subscriptionOver, state as subscriptionState, NOTICE_DAYS } from './subscriptions.js';
import { impersonationLog } from './impersonation.js';
import { records, replyMarkers } from './sqlite.js';
import { assignmentStore } from './assigned-numbers.js';
import { wahaSendBody, resolveBroadcastMedia } from './send-body.js';
import { windowLimiter } from './rate-limits.js';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { failureLimiter, knownNetworks, networkOf } from './login-trust.js';
import { externalApi, externalApiConfig, wahaSender } from './external-api.js';
import jwt from 'jsonwebtoken';
import { WebSocket } from 'ws';

const required = ['JWT_ACCESS_SECRET','JWT_REFRESH_SECRET','WAHA_API_KEY'];
for (const k of required) if (!process.env[k]) throw new Error(`Missing ${k} in backend environment`);
if (process.env.JWT_ACCESS_SECRET.length < 32 || process.env.JWT_REFRESH_SECRET.length < 32 || process.env.JWT_ACCESS_SECRET === process.env.JWT_REFRESH_SECRET) throw new Error('Use distinct random JWT secrets at least 32 chars long');
const production = process.env.NODE_ENV === 'production';
if (production && process.env.ADMIN_PASSWORD === 'admin' && process.env.ALLOW_INSECURE_DEMO_CREDENTIALS !== 'true') throw new Error('Default admin password blocked in production. Change ADMIN_PASSWORD before deploying.');
const USERNAME = process.env.ADMIN_USERNAME || 'admin';
const roleOf = username => sessions.get(username)?.isAdmin ? (username===USERNAME ? 'super_user' : 'admin') : 'user';
// The realm of a signed-in account (realms.js): HOME for the Super Admin's own
// organisation, otherwise the Outsider it belongs to. An Outsider has the admin
// role inside their own realm.
const realmOf = username => sessions.get(username)?.realm ?? HOME;
const ACCESS_SECRET = process.env.JWT_ACCESS_SECRET;
const REFRESH_SECRET = process.env.JWT_REFRESH_SECRET;
// Token keys built once: given a plain string, jsonwebtoken first tries to parse
// it as a public key on every verify (a thrown error each time), which the load
// test showed among the costliest work per request. Tokens stay the same.
const ACCESS_KEY = crypto.createSecretKey(Buffer.from(ACCESS_SECRET));
const REFRESH_KEY = crypto.createSecretKey(Buffer.from(REFRESH_SECRET));
const WAHA = (process.env.WAHA_URL || 'http://127.0.0.1:3000').replace(/\/$/,'');
const SESSION = process.env.WAHA_SESSION || 'TEST_BULK';
const usersPath=resolve(process.env.USER_WORKBOOK_PATH || 'data/users.xlsx');
const dataDir=dirname(usersPath);
const {db,cipher}=await openWhatix({
  path:resolve(process.env.WHATIX_DB_PATH || join(dataDir,'whatix.db')),usersPath,
  assignedPath:resolve(process.env.ASSIGNED_NUMBERS_PATH || join(dataDir,'assigned_numbers.xlsx')),
  admin:USERNAME,bootstrapPassword:process.env.ADMIN_PASSWORD,legacyJson:process.env.APP_USERS_JSON,
  secret:process.env.WHATIX_PASSWORD_SECRET || ACCESS_SECRET
});
// Whatix's own copy of messages and contacts (message-store.js) writes on a
// connection of its own, so a batch of messages never queues in front of a
// sign-in or a send on the main one. MESSAGE_STORE=off switches the copy off.
const storePath=resolve(process.env.WHATIX_DB_PATH || join(dataDir,'whatix.db'));
const storeDb=process.env.WHATIX_DB_PATH===':memory:'?db:await connectDatabase(storePath);
const STORE_MESSAGES=process.env.MESSAGE_STORE!=='off';
// Every connected number keeps its WAHA event socket open, with or without anyone
// signed in, and reads back what it missed after a gap (message-catchup.js), so the
// message copy and the unread counts built on it are complete. WAHA_ALWAYS_LISTEN=off
// switches it off; off in tests (NODE_ENV=test), whose mock WAHAs count requests.
const LISTEN_ALWAYS=STORE_MESSAGES && (process.env.WAHA_ALWAYS_LISTEN ?? (process.env.NODE_ENV==='test'?'off':'on'))!=='off';
const accounts=accountStore(db,USERNAME,cipher);
// What each Outsider's realm runs on: a demo, then a monthly subscription (subscriptions.js).
const subscriptions=subscriptionStore(db);
// ADMIN_PASSWORD only seeds a new database, so the check above cannot see a
// default password that is already stored. Warn loudly instead of refusing to
// start, which would take production down.
if(production)accounts.passwordMatches(USERNAME,'admin').then(weak=>{
  if(weak)console.warn('SECURITY WARNING: the super user still has the default password. Change it under "Password" after signing in.');
}).catch(()=>{});
const assigned=assignmentStore(db);
const impLog=impersonationLog(db);
const campaignStoreDb=campaignStore(db);
// Assignment lookups are cached until customers are assigned or accounts change.
const crm=crmStore(db,{assignmentVersion:()=>campaignStoreDb.version()+'|'+accounts.version()});
const realms=await realmStore(db,{onMoved:()=>{campaignStoreDb.touch();primes.touch();}});
// The prime manager of each number (prime-managers.js): new customer chats on it go to them.
const primes=primeManagers(db,{superUser:USERNAME,version:()=>accounts.version(),onChanged:()=>realms.refresh()});
// May this account open this WhatsApp number at all (realms.js)?
// - Only inside its own realm. The Super Admin belongs to HOME here, so an
//   Outsider's chats are the Outsider's alone.
// - The owner of the realm (the Super Admin, an Outsider) holds all its numbers.
// - Any other admin needs the number allotted to them by that owner: a number
//   never reaches an admin on its own.
// - Regular users pass here and are limited by their grants (campaign-access.js).
// account: {id, realm, isAdmin, username}.
const opens=(account,session)=>{
  if(!account || realms.of(session)!==(account.realm??HOME))return false;
  if(account.username===USERNAME || !account.isAdmin || account.realm===account.id)return true;
  return realms.authorized(account.id,session);
};
const liveAccount=username=>{const session=sessions.get(username);return session && {id:session.userId,realm:session.realm??HOME,isAdmin:!!session.isAdmin,username};};
const canOpen=(username,session)=>opens(liveAccount(username),session);
// The owner of a realm: the Super Admin for HOME, an Outsider for their own.
const isOwner=username=>{const account=liveAccount(username);return !!account && (username===USERNAME?!!account.isAdmin:account.realm!==HOME && account.realm===account.id);};
// Business phone of each WAHA session, cached and shared (see session-phones.js).
// Set once the database is ready (below). Every connected number is reported to
// it first, so one that replaced another has the old one's data erased.
let numberState=null;
const phones=sessionPhones({base:WAHA,headers:()=>wahaHeaders(),
  onPhone:(name,phone)=>Promise.resolve(numberState?.observe(name,phone)).catch(()=>{console.error('Could not erase the data of a replaced WhatsApp number; it is retried');})});
const requirements=requirementStore(db);
// (The AI intake of each number reaches it through intakeRequirements, below.)

// Which chats signed-in staff can see: admins and the super user see all,
// regular users see their manually assigned numbers and assigned requirements.
// Each WhatsApp number has its own coverage: its chats are covered only by
// people who can open that number (an Outsider's number never by the Super
// Admin's people, and the other way round).
const coverages=new Map();   // session -> chatCoverage
function coverageFor(name){
  if(coverages.has(name))return coverages.get(name);
  const main=name===SESSION;
  const memberNumbers=new Map(); // userId -> {stamp, fromRequirements, username, numbers}
  const made=chatCoverage({
    onlineStaff:()=>[...sessions.keys()].map(username=>currentSession(username)).filter(Boolean)
      // An impersonation session is the Super Admin watching as someone else; it
      // never changes who covers a number or how auto-replies behave. The target's
      // own session, if they are online, already stands for them here.
      .filter(session=>!session.impersonator)
      // Only people who can open this number cover its chats (a regular user of
      // another realm never does): with many people online, loading everyone's
      // numbers for every number was the costliest database work at sign-in.
      .filter(session=>canOpen(session.username,name))
      // Only admins who hold this number cover its chats.
      .map(session=>({username:session.username,userId:session.userId,isAdmin:session.username===USERNAME || !!session.isAdmin})),
    numbersFor:async member=>{
      const phone=await phones.phone(name).catch(()=>null);
      const fromRequirements=await requirements.numbersFor(member.userId,name,main);
      // Kept per person until an assignment changes (store versions): a refresh
      // after one sign-in then reads only the people whose numbers may differ.
      const stamp=phone+'|'+campaignStoreDb.version()+'|'+assigned.version();
      const hit=memberNumbers.get(member.userId);
      if(hit && hit.stamp===stamp && hit.fromRequirements===fromRequirements && hit.username===member.username)return hit.numbers;
      const grant=phone && await campaignStoreDb.get(name,phone,member.userId);
      // Legacy assigned numbers belong to the main number only.
      const numbers=[...(main?(await assigned.list(member.username)).map(row=>row.phoneNumber):[]),
        ...(grant?grant.contacts.map(contact=>contact.phoneNumber):[]),...fromRequirements];
      if(stamp===phone+'|'+campaignStoreDb.version()+'|'+assigned.version())memberNumbers.set(member.userId,{stamp,fromRequirements,username:member.username,numbers});
      return numbers;
    },
    phoneFor:chatId=>senderPhone(chatId,WAHA,name,wahaHeaders)
  });
  coverages.set(name,made);
  return made;
}
coverageFor(SESSION);
// Sign-ins, sign-outs and assignment changes are told to every number's coverage.
const coverage={changed:()=>Promise.all([...coverages.values()].map(one=>one.changed())).then(()=>{})};
// "+92… is waiting for your reply" notifications for the header bell.
const defaultAlerts=waitingAlerts();
const PORT = Number(process.env.PORT || 8080);
const COOKIE_SECURE = production;
const sessions = new Map(); // One active session per username on this backend process.
// When this process started. Sign-ins live in memory, so a restart (a deploy) signs
// everyone out; a refresh token issued before this moment is told why (staleRefresh).
const STARTED_AT=Date.now();
const idleWarningMs = 5 * 60_000;
const idleGraceMs = 2 * 60_000;
const allowedOrigin = process.env.FRONTEND_ORIGIN || 'http://localhost:5173';
// Outside production, also accept any localhost/127.0.0.1 port so local testing isn't blocked.
const localOrigin = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const isAllowedOrigin = origin => origin === allowedOrigin || (!production && localOrigin.test(origin || ''));
const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
app.use(helmet({contentSecurityPolicy:false,crossOriginResourcePolicy:{policy:'cross-origin'}}));
// API responses are data, never pages: nothing may run in or frame them. The
// WAHA dashboard pages proxied under /api/admin/waha-ui keep their own rules.
const apiPolicy=helmet.contentSecurityPolicy({useDefaults:false,directives:{defaultSrc:["'none'"],frameAncestors:["'none'"],baseUri:["'none'"],formAction:["'none'"]}});
app.use((req,res,next)=>req.path.startsWith('/api/admin/waha-ui')?next():apiPolicy(req,res,next));
app.use(cookieParser());
// Request bodies stay small, except media sends and broadcasts, which carry
// base64 attachments. Those large bodies are only read for a signed-in user.
const smallJson=express.json({limit:'1mb'}), largeJson=express.json({limit:'52mb'});
const largeBodyRoute=/^(?:\/api\/inboxes\/[^/]+)?\/api\/(?:sendImage|sendVideo|sendFile|sendVoice|broadcasts)$/;
// The sending API for another application (external-api.js): one WhatsApp number, an
// API key instead of a sign-in. The key is checked before its body is read.
const externalConfig=externalApiConfig();
if(externalConfig.problems.length)console.error('Sending API is off: '+externalConfig.problems.join('; '));
else if(externalConfig.enabled)console.log('Sending API is on for one WhatsApp number'+(externalConfig.allow?', from allowed addresses only':''));
const external=externalApi({db,config:externalConfig,phoneOf:name=>phones.phone(name,{maxAgeMs:5000}),
  send:wahaSender({base:WAHA,headers:()=>wahaHeaders()})});
app.use((req,res,next)=>{
  if(req.path==='/api/external' || req.path.startsWith('/api/external/'))return external.guard(req,res,next);
  if(req.method!=='POST' || !largeBodyRoute.test(req.path))return smallJson(req,res,next);
  if(!accessClaims(req))return res.status(401).json({error:'Authentication required',refreshable:false});
  largeJson(req,res,next);
});
app.use((req,res,next)=>{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Vary','Origin');
  if (isAllowedOrigin(req.headers.origin)) {
    res.setHeader('Access-Control-Allow-Origin',req.headers.origin);
    res.setHeader('Access-Control-Allow-Credentials','true');
    res.setHeader('Access-Control-Allow-Headers','Content-Type');
    res.setHeader('Access-Control-Allow-Methods','GET,POST,PATCH,DELETE,OPTIONS');
  }
  if(req.method==='OPTIONS') return res.sendStatus(isAllowedOrigin(req.headers.origin) ? 204:403);
  if(!['GET','HEAD','OPTIONS'].includes(req.method) && req.headers.origin && !isAllowedOrigin(req.headers.origin)) return res.status(403).json({error:'Origin not allowed'});
  next();
});
// Only failed login attempts count; normal refreshes must never lock out sign-in.
// Failed sign-ins are limited per network (an IPv6 host's whole /64) and per
// account, counting only attempts that finished and failed (login-trust.js): 10
// per network in 15 minutes (the configured admin's sign-ins have an allowance of
// their own), and 30 per account from anywhere. A network the account signed in
// from recently is exempt from the account limit, so failures sent from elsewhere
// cannot lock the owner out. Successful sign-ins never count, however many people
// sign in at once from one address.
const LOGIN_WINDOW_MS=15*60*1000;
const adminLoginFailures=failureLimiter({limit:10,windowMs:LOGIN_WINDOW_MS});
const regularLoginFailures=failureLimiter({limit:10,windowMs:LOGIN_WINDOW_MS});
const accountLoginFailures=failureLimiter({limit:30,windowMs:LOGIN_WINDOW_MS});
const signedInFrom=knownNetworks();
function limitLogin(req,res,next){
  const encoded=req.body?.credentials;
  if(typeof encoded==='string' && encoded.length<=4096 && /^[A-Za-z0-9+/]+={0,2}$/.test(encoded)){
    try{req.loginCredentials=JSON.parse(Buffer.from(encoded,'base64').toString('utf8'));}catch{}
  }
  const username=req.loginCredentials?.username;
  const network='ip:'+networkOf(req.ip),perNetwork=username===USERNAME?adminLoginFailures:regularLoginFailures;
  const account=typeof username==='string'?'account:'+username.trim().toLowerCase().slice(0,128):null;
  const trusted=account!==null && signedInFrom.has(username,req.ip);
  let wait=perNetwork.blocked(network),message='Too many failed login attempts. Try again in 15 minutes.';
  if(!wait && account && !trusted){wait=accountLoginFailures.blocked(account);if(wait)message='Too many failed login attempts for this account. Try again in 15 minutes.';}
  if(wait){res.set('Retry-After',String(wait));return res.status(429).json({error:message});}
  res.on('finish',()=>{
    // 409 (log out of the other account first) is not a wrong password.
    if(res.statusCode<400 || res.statusCode===409)return;
    perNetwork.fail(network);
    if(account && !trusted)accountLoginFailures.fail(account);
  });
  next();
}
const cookieBase={httpOnly:true,secure:COOKIE_SECURE,sameSite:'strict',path:'/'};
const tokenCookie={...cookieBase,maxAge:15*60*1000};
const refreshCookie={...cookieBase,path:'/api/auth',maxAge:7*24*60*60*1000};
function endSession(session,reason){
  if(sessions.get(session.username)!==session) return;
  sessions.delete(session.username);
  // Stamp the end of an impersonation's audit record as its session closes.
  if(session.impersonator)impLog.close(session.logId);
  coverage.changed().catch(()=>{});
  clearTimeout(session.idleTimer);
  for(const close of session.streams) close(reason);
}
function currentSession(username,now=Date.now()){
  const session=sessions.get(username);
  if(session && Math.min(session.expiresAt,session.idleExpiresAt)<=now){
    endSession(session);
    return null;
  }
  return session;
}
function recordActivity(session,now){
  session.lastActiveAt=now;
  session.idleWarningAt=now+idleWarningMs;
  session.idleExpiresAt=session.idleWarningAt+idleGraceMs;
  clearTimeout(session.idleTimer);
  session.idleTimer=setTimeout(()=>{
    endSession(session);
  },idleWarningMs+idleGraceMs);
  session.idleTimer.unref();
}
function idleStatus(session){
  return {serverNow:Date.now(),idleWarningAt:session.idleWarningAt,idleExpiresAt:session.idleExpiresAt};
}
// A refresh response can be lost (sleep, network drop). The token it replaced
// stays valid this long, so the browser's retry gets the current session
// instead of being signed out while its session lives on and blocks sign-in.
const REFRESH_GRACE_MS=30_000;
function issue(res,user,session){
  const jti=crypto.randomUUID();
  if(session.jti){session.prevJti=session.jti;session.rotatedAt=Date.now();}
  const sid=session.id;
  const access=jwt.sign({sub:user,typ:'access',sid},ACCESS_KEY,{algorithm:'HS256',expiresIn:'15m',issuer:'wa-bulk'});
  const refresh=jwt.sign({sub:user,typ:'refresh',sid,jti},REFRESH_KEY,{algorithm:'HS256',expiresIn:'7d',issuer:'wa-bulk'});
  session.jti=jti;
  session.expiresAt=jwt.decode(refresh).exp*1000;
  sessions.set(user,session);
  res.cookie('wa_access',access,tokenCookie);
  res.cookie('wa_refresh',refresh,refreshCookie);
  return {username:user,name:session.name||user,role:roleOf(user),realm:session.realm??HOME,realmOwner:isOwner(user) && user!==USERNAME,subscriptionTab:subscriptionTab(user),mustChangePassword:!!session.mustChangePassword,expiresIn:900,...idleStatus(session),...subscriptionFields(session)};
}
function clear(res){res.clearCookie('wa_access',cookieBase);res.clearCookie('wa_refresh',{...cookieBase,path:'/api/auth'});}
// Impersonation (the Super Admin opens an account as that user).
//
// An impersonation session is an ordinary entry in `sessions`, so every idle,
// activity and sign-out mechanism applies to it unchanged. It is keyed by a
// sentinel that holds a space — which accountFields.username forbids — so it can
// never collide with a real account, yet roleOf/realmOf/canOpen/isOwner all read
// it through sessions.get and resolve to the IMPERSONATED user's realm and
// privileges (never the Super Admin's). The target's own session, if they are
// signed in, is a separate entry and is never touched: they keep working.
//
// It carries no cookies. The one new tab holds a bearer access token in its own
// sessionStorage and sends it without credentials, so it cannot disturb the
// Super Admin's own cookie session in the same browser. The token lives 30
// minutes with the usual idle timeout and is not silently refreshed: an
// impersonation session is meant to be short, and ends on its own.
const IMP_ACCESS_SECONDS=30*60;
const handoffs=new Map(); // one-time code -> {key, expiresAt}
const impKey=()=>'imp '+crypto.randomUUID();
const isImpersonation=username=>typeof username==='string' && username.startsWith('imp ');
function sweepHandoffs(now){for(const [code,entry] of handoffs)if(now>entry.expiresAt)handoffs.delete(code);}
function impAccessToken(key,session){
  return jwt.sign({sub:key,typ:'access',sid:session.id,imp:true},ACCESS_KEY,{algorithm:'HS256',expiresIn:IMP_ACCESS_SECONDS,issuer:'wa-bulk'});
}
// The identity a /me or claim reports for an impersonation session: the real
// target, flagged so the app can show its "viewing as" bar (only the Super Admin
// in that tab ever sees it; the impersonated user is told nothing).
function impIdentity(key,session,expiresIn){
  return {username:session.realName,name:session.name||session.realName,role:roleOf(key),realm:realmOf(key),
    realmOwner:isOwner(key),subscriptionTab:subscriptionTab(key),mustChangePassword:false,impersonating:true,actor:session.impersonator,
    expiresIn,...idleStatus(session)};
}
// Create the impersonation session and the one-time handoff code the new tab
// exchanges for its bearer token. target: an account {id,name,username,isAdmin,realm}.
async function beginImpersonation({actor,actorId,target,ip}){
  const now=Date.now();
  sweepHandoffs(now);
  const key=impKey();
  const session={userId:target.id,isAdmin:!!target.isAdmin,realm:target.realm??HOME,username:key,
    realName:target.username,name:(typeof target.name==='string' && target.name.trim())?target.name.trim():target.username,
    impersonator:actor,impersonatorId:actorId,impersonatorSession:sessions.get(actor)?.id||null,
    id:crypto.randomUUID(),listId:crypto.randomUUID(),
    startedAt:now,streams:new Set(),mustChangePassword:false};
  session.logId=await impLog.open({actorId,actorName:actor,targetId:target.id,targetName:target.username,targetRealm:target.realm??HOME,ip});
  recordActivity(session,now);
  sessions.set(key,session);
  const code=crypto.randomBytes(32).toString('base64url');
  handoffs.set(code,{key,expiresAt:now+30_000});
  return {code};
}
// Exchange a one-time code (single use, 30 s) for the live impersonation session.
function claimImpersonation(code){
  const entry=typeof code==='string' && handoffs.get(code);
  if(!entry)return null;
  handoffs.delete(code);
  if(Date.now()>entry.expiresAt)return null;
  const session=currentSession(entry.key);
  if(!session || !session.impersonator)return null;
  return {key:entry.key,session};
}
function sessionClaims(token,secret,type){
  if(!token) return null;
  try {
    const claims=jwt.verify(token,secret,{algorithms:['HS256'],issuer:'wa-bulk'});
    const session=currentSession(claims.sub);
    if(!session || claims.typ!==type || claims.sid!==session.id) return null;
    if(type==='refresh' && claims.jti!==session.jti &&
      !(claims.jti===session.prevJti && Date.now()-session.rotatedAt<=REFRESH_GRACE_MS)) return null;
    return claims;
  }catch{return null;}
}
// Sessions this process ended because the account signed in again from another
// browser, keyed by the ended session's ID: when, from which address and browser.
// Only these are reported as "signed in elsewhere". A cookie this process never
// took over (one minted by another backend sharing the host and secrets, or a
// session that ended any other way) is simply expired.
const takeovers=new Map();
const TAKEOVER_MEMORY_MS=7*24*60*60*1000;
function browserOf(agent){
  const ua=String(agent||'');
  const name=/Edg\//.test(ua)?'Edge':/OPR\/|Opera/.test(ua)?'Opera':/SamsungBrowser/.test(ua)?'Samsung Internet':
    /Firefox\//.test(ua)?'Firefox':/Chrome\//.test(ua)?'Chrome':/Safari\//.test(ua)?'Safari':'';
  const os=/Android/.test(ua)?'Android':/iPhone|iPad|iPod/.test(ua)?'iOS':/Windows/.test(ua)?'Windows':
    /Mac OS X|Macintosh/.test(ua)?'macOS':/Linux/.test(ua)?'Linux':'';
  return name && os ? name+' on '+os : name || os || 'an unknown browser';
}
function rememberTakeover(session,req){
  const now=Date.now();
  for(const [sid,entry] of takeovers)if(now-entry.at>TAKEOVER_MEMORY_MS)takeovers.delete(sid);
  if(takeovers.size>=1000)takeovers.delete(takeovers.keys().next().value);
  takeovers.set(session.id,{at:now,ip:String(req.ip||''),browser:browserOf(req.headers['user-agent'])});
}
// A genuine refresh token that no longer works:
// - replayed: it belongs to the live session but was already rotated (a copy
//   was stolen, or this browser missed a refresh long ago). That ends the session.
// - replaced: this process ended its session when the account signed in elsewhere.
function staleRefresh(req){
  try{
    const claims=jwt.verify(req.cookies?.wa_refresh,REFRESH_KEY,{algorithms:['HS256'],issuer:'wa-bulk'});
    if(claims.typ!=='refresh')return null;
    const session=currentSession(claims.sub);
    if(session && claims.sid===session.id)return {replayed:session};
    const takeover=takeovers.get(claims.sid);
    if(takeover)return {replaced:takeover};
    // Genuine (signature and expiry checked above) and issued before this process
    // started: its sign-in was lost when the server restarted for a new version.
    // A token issued since then and refused is ended for its own reason: no reason given.
    // Token times are whole seconds: only one from a second before the start counts.
    return Number.isInteger(claims.iat) && claims.iat<Math.floor(STARTED_AT/1000) ? {restarted:true} : null;
  }catch{return null;}
}
function refreshClaims(req){return sessionClaims(req.cookies?.wa_refresh,REFRESH_KEY,'refresh');}
function accessClaims(req){
  const token=req.cookies?.wa_access || (/^Bearer (.+)$/.exec(req.headers.authorization || '')||[])[1];
  return sessionClaims(token,ACCESS_KEY,'access');
}
function protectedRoute(req,res,next){
  const claims=accessClaims(req);
  if(!claims) {
    const me=req.originalUrl.split('?')[0]==='/api/auth/me',refreshable=me && Boolean(refreshClaims(req));
    // A page opened after a deploy: its sign-in from before the restart is gone; say why
    // (the same check as a refused refresh, staleRefresh), on /api/auth/me only.
    const updated=me && !refreshable && staleRefresh(req)?.restarted===true;
    return res.status(401).json({error:'Authentication required',refreshable,...(updated?{reason:'server_updated'}:{})});
  }
  req.auth=claims;
  const session=sessions.get(claims.sub);
  req.userId=session.userId;
  // For an impersonation session, the real target's username (for attribution and
  // display); otherwise the username is the token subject itself. req.impersonator
  // names the Super Admin behind an impersonation session, else null.
  req.username=session.realName||claims.sub;
  req.impersonator=session.impersonator||null;
  // An account whose password an admin set must choose its own first. Until
  // then it can only read its identity, report activity and change the password.
  if(session.mustChangePassword && !PASSWORD_SETUP_ROUTES.has(req.originalUrl.split('?')[0]))
    return res.status(403).json({error:'Choose a new password before continuing.',reason:'password_change_required'});
  next();
}
const PASSWORD_SETUP_ROUTES=new Set(['/api/auth/password','/api/auth/me','/api/auth/activity']);
app.post('/api/auth/login',limitLogin,async(req,res)=>{
  const obj=req.loginCredentials;
  if(obj===undefined)return res.status(400).json({error:'Invalid credentials format'});
  const user=obj?.username;
  if(typeof user!=='string'||typeof obj.password!=='string')return res.status(401).json({error:'Invalid username or password'});
  try{
    const result=await accounts.login(user,obj.password,req.ip,(account,commit)=>{
      const session=currentSession(user);
      const browser=refreshClaims(req)||accessClaims(req);
      if(browser && browser.sub!==user)return {status:409,error:'Log out of the current account before switching users.'};
      if(!commit)return {status:200};
      // Still one session per account, but the right password always gets in:
      // a session held elsewhere (another device, or one this browser lost —
      // closed, cleared, idle-expired, or a logout that never reached the
      // server) is signed out instead of locking its owner out.
      let held=session;
      if(session && browser?.sub!==user){
        rememberTakeover(session,req);
        endSession(session,'signed_in_elsewhere');
        held=null;
      }
      const owner=held || {userId:account.id,isAdmin:account.isAdmin,realm:account.realm,username:user,id:crypto.randomUUID(),listId:crypto.randomUUID(),startedAt:Date.now(),streams:new Set()};
      // Full name from the NAME column, shown in the header pill.
      owner.name=typeof account.name==='string' && account.name.trim()?account.name.trim():user;
      owner.mustChangePassword=!!account.mustChangePassword;
      // Every sign-in, even one that keeps this browser's session, is a new one for the
      // subscription notice: the browser shows it once per signedInAt.
      owner.signedInAt=Date.now();
      recordActivity(owner,Date.now());
      return {status:200,body:issue(res,user,owner)};
    });
    // Sign-in completes only once chat coverage knows which chats this user
    // can see, so the automatic replies pause for them straight away.
    // Bounded, so a slow WAHA cannot hold the reply until the browser gives up
    // on a sign-in the server already completed.
    if(result.status===200){
      signedInFrom.remember(user,req.ip);
      await Promise.race([coverage.changed().catch(()=>{}),new Promise(done=>setTimeout(done,3000).unref?.())]);
      return res.json(result.body);
    }
    // The realm's subscription is over: its owner, who has just proved the password,
    // gets a short-lived ticket to ask the provider for a renewal from the sign-in screen.
    // renewalPlan: whether the realm ever paid ('monthly') or is on its demo, so the
    // sign-in screen offers a demo extension only to a demo.
    if(result.ended)return res.status(403).json({error:result.error,code:'subscription_ended',
      ...(result.ended.owner?{renewalTicket:renewalTickets.issue(result.ended.realm),renewalPlan:realmPlans.get(result.ended.realm)==='monthly'?'monthly':'demo'}:{})});
    res.status(result.status).json({error:result.error || (result.status===403?'Login is banned. Contact your admin.':'Invalid username or password')});
  }catch{res.status(503).json({error:'Account database unavailable.'});}
});
// Renewal tickets: random, kept in memory for RENEWAL_TICKET_MS, a few uses each
// (a request, its receipt, and sending again).
// Only the owner of a realm whose subscription is over gets one, after a correct password.
const RENEWAL_TICKET_MS=15*60000;
const renewalTickets=(()=>{
  const tickets=new Map();
  return {
    issue(realm){
      const now=Date.now();
      for(const [key,ticket] of tickets)if(ticket.expires<=now)tickets.delete(key);
      while(tickets.size>=1000)tickets.delete(tickets.keys().next().value);
      const key=crypto.randomBytes(24).toString('base64url');
      tickets.set(key,{realm,expires:now+RENEWAL_TICKET_MS,uses:0});
      return key;
    },
    use(key){
      const ticket=typeof key==='string' && key.length<=64?tickets.get(key):null;
      if(!ticket || ticket.expires<=Date.now() || ticket.uses>=6){if(ticket)tickets.delete(key);return null;}
      ticket.uses++;
      return ticket.realm;
    }
  };
})();
const renewalAsks=windowLimiter({limit:10,windowMs:15*60*1000});
const renewalNote=value=>{
  if(value===undefined || value===null || value==='')return null;
  if(typeof value!=='string' || value.length>300)throw Object.assign(new Error('Keep your message to 300 characters.'),{status:400});
  return value.trim()||null;
};
// From the sign-in screen, with the ticket the refused sign-in gave: body {ticket, note?, kind?}
// (kind: 'renewal' or 'demo', subscriptions.js requestRenewal).
const renewalFailed=(res,err)=>res.status(err?.status||503).json({error:err?.status?err.message:'Your request could not be sent. Try again.'});
const tooManyAsks=(req,res)=>{
  if(renewalAsks.take(req.ip))return false;
  res.set('Retry-After',String(renewalAsks.retryAfter(req.ip))).status(429).json({error:'Too many requests. Try again later.'});
  return true;
};
app.post('/api/auth/renewal-request',async(req,res)=>{
  if(tooManyAsks(req,res))return;
  try{
    const note=renewalNote(req.body?.note);
    const realm=renewalTickets.use(req.body?.ticket);
    if(!realm)return res.status(401).json({error:'Sign in again to send your request.'});
    await subscriptions.requestRenewal(realm,{note,kind:req.body?.kind??null});
    res.status(204).end();
  }catch(err){renewalFailed(res,err);}
});
// The payment receipt of that request, from the sign-in screen: the picture as the body,
// the ticket in X-Renewal-Ticket. The ticket is checked before the picture is read.
app.put('/api/auth/renewal-request/receipt',(req,res,next)=>{
  if(tooManyAsks(req,res))return;
  const realm=renewalTickets.use(req.get('X-Renewal-Ticket'));
  if(!realm)return res.status(401).json({error:'Sign in again to send your receipt.'});
  req.renewalRealm=realm;next();
},receiptBody,async(req,res)=>{
  try{await subscriptions.attachRequestReceipt(req.renewalRealm,receiptImage(req.body),null);res.status(204).end();}
  catch(err){renewalFailed(res,err);}
});
app.post('/api/auth/refresh',(req,res)=>{
  const claims=refreshClaims(req);
  if(!claims){
    const stale=staleRefresh(req);
    if(stale?.replayed){
      console.warn('Replayed refresh token: session ended');
      endSession(stale.replayed,'token_reuse');
    }
    // Tell a browser whose session was taken over why it is signed out.
    // `takenOverBy` says when and from where, so the owner can tell whether it was them.
    return res.status(401).json({error:'Session expired',...(stale?.replaced?{reason:'signed_in_elsewhere',takenOverBy:stale.replaced}:stale?.restarted?{reason:'server_updated'}:{})});
  }
  res.json(issue(res,claims.sub,sessions.get(claims.sub)));
});
// Anyone signed in, the super user included, can change their own password.
// The current password is required, attempts are limited, and the session
// ends afterwards so the next sign-in uses the new password.
const passwordChanges=windowLimiter({limit:10,windowMs:15*60*1000});
app.post('/api/auth/password',protectedRoute,async(req,res)=>{
  const {currentPassword,newPassword}=req.body||{};
  if(typeof currentPassword!=='string' || !currentPassword || currentPassword.length>256)
    return res.status(400).json({error:'Enter your current password.'});
  if(!accountFields.password(newPassword))return res.status(400).json({error:'The new password must be 8 to 256 characters.'});
  if(newPassword===currentPassword)return res.status(400).json({error:'Choose a password different from the current one.'});
  if(!passwordChanges.take(req.userId)){
    res.set('Retry-After',String(passwordChanges.retryAfter(req.userId)));
    return res.status(429).json({error:'Too many attempts. Try again later.'});
  }
  try{
    const status=await accounts.changePassword(req.userId,currentPassword,newPassword);
    if(status===403)return res.status(403).json({error:'Your current password is incorrect.'});
    if(status!==204)return res.status(status).json({error:'Account not found.'});
    const session=sessions.get(req.auth.sub);
    if(session)endSession(session,'password_changed');
    clear(res);
    res.sendStatus(204);
  }catch{res.status(503).json({error:'Account database unavailable.'});}
});
app.post('/api/auth/logout',(req,res)=>{
  const claims=refreshClaims(req) || accessClaims(req);
  if(claims) endSession(sessions.get(claims.sub));
  clear(res);res.json({ok:true});
});
app.get('/api/auth/me',protectedRoute,(req,res)=>{
  const expiresIn=req.auth.exp-Math.floor(Date.now()/1000);
  if(req.impersonator)return res.json(impIdentity(req.auth.sub,sessions.get(req.auth.sub),expiresIn));
  res.json({username:req.auth.sub,name:sessions.get(req.auth.sub)?.name||req.auth.sub,role:roleOf(req.auth.sub),realm:realmOf(req.auth.sub),realmOwner:isOwner(req.auth.sub) && req.auth.sub!==USERNAME,subscriptionTab:subscriptionTab(req.auth.sub),mustChangePassword:!!sessions.get(req.auth.sub)?.mustChangePassword,expiresIn,...idleStatus(sessions.get(req.auth.sub)),...subscriptionFields(sessions.get(req.auth.sub))});
});
// The new impersonation tab exchanges its one-time code for a bearer access
// token. No cookies are set: the token is returned in the body for the tab to
// hold in its own sessionStorage, so the Super Admin's cookie session is left
// alone. The code is 32 random bytes, single-use, and valid for 30 seconds.
app.post('/api/auth/impersonation/claim',(req,res)=>{
  const claimed=claimImpersonation(req.body?.code);
  if(!claimed)return res.status(401).json({error:'This impersonation link has expired. Start it again from the user directory.'});
  const access=impAccessToken(claimed.key,claimed.session);
  res.json({access,...impIdentity(claimed.key,claimed.session,IMP_ACCESS_SECONDS)});
});
// End an impersonation session from its own tab (the "Stop" control on the bar).
app.post('/api/auth/impersonation/stop',protectedRoute,(req,res)=>{
  if(!req.impersonator)return res.status(400).json({error:'Not an impersonation session.'});
  endSession(sessions.get(req.auth.sub),'impersonation_ended');
  res.json({ok:true});
});
app.post('/api/auth/activity',protectedRoute,(req,res)=>{
  const now=Date.now();
  const session=currentSession(req.auth.sub,now);
  if(!session) return res.status(401).json({error:'Session expired'});
  if(now>=session.idleWarningAt && req.body?.keepSession!==true) {
    return res.status(409).json({error:'Choose Keep session to continue.',...idleStatus(session)});
  }
  recordActivity(session,now);
  // Working in an impersonation tab is the Super Admin at the keyboard: keep the
  // Super Admin session that opened it alive too, or it idles out after seven
  // minutes while they watch. Only that same session, never a later sign-in.
  if(session.impersonator){
    const own=currentSession(session.impersonator,now);
    if(own && own.id===session.impersonatorSession)recordActivity(own,now);
  }
  res.json(idleStatus(session));
});
function adminAccess(req,res,next){
  if(roleOf(req.auth.sub)==='user')return res.status(403).json({error:'Admin access required'});
  next();
}
// The regular users of one realm: the only people a requirement there can go to.
async function requirementAssignees(realm=HOME){
  const users=(await accounts.list()).filter(account=>!account.isAdmin && account.username!==USERNAME && account.realm===realm);
  return new Map(users.map(({id,name,username})=>[id,{id,name,username}]));
}
// A requirement belongs to the realm it was entered in. The realm's owner sees
// all of them; any other admin only those received by a number allotted to them.
function requirementScope(req){
  const realm=realmOf(req.auth.sub);
  if(isOwner(req.auth.sub))return {realm};
  const sessions=realms.adminSessions(req.userId).filter(session=>canOpen(req.auth.sub,session));
  return {realm,sessions,main:sessions.includes(SESSION)};
}
const ownRequirement=(req,row)=>!!row && row.realm===realmOf(req.auth.sub) && (isOwner(req.auth.sub) || canOpen(req.auth.sub,receivedSessionOf(row)));
// "Received by": which of our numbers (inbox session) received the requirement,
// and its phone then. Rows without one belong to the main number.
const mainNumber=()=>phones.phone(SESSION).then(phone=>phone?String(phone):null,()=>null);
const receivedSessionOf=row=>row.receivedSession||SESSION;
function requirementProfile(row,users,mainPhone=null){
  const {assignedUserIds,receivedSession,receivedBy,realm,...details}=row;
  const session=receivedSession||SESSION;
  return {...details,assignedUsers:assignedUserIds.map(id=>users.get(id)).filter(Boolean),
    receivedBy:{session,phone:receivedBy||(receivedSession?null:mainPhone),main:session===SESSION}};
}
// A regular user sees a customer only inside a campaign they hold, so a
// requirement can be assigned only to users holding the campaign of the number
// that received it (others would never see the chat).
async function eligibleAssignees(users,session=SESSION){
  const phone=await phones.phone(session).catch(()=>null);
  if(!phone)return {phone:null,users:new Map()};
  const holders=new Set(await campaignStoreDb.userIdsFor(session,String(phone)));
  return {phone:String(phone),users:new Map([...users].filter(([id])=>holders.has(id)))};
}
const unconfirmed='Could not confirm the WhatsApp number that received this requirement. Check that it is connected, then try again.';
app.get('/api/admin/offline-requirements/assignees',protectedRoute,adminAccess,async(req,res)=>{
  try{
    let session=SESSION;
    if(req.query.requirement!==undefined){
      const id=requirementId(String(req.query.requirement));
      if(!id)return res.status(400).json({error:'Invalid requirement ID'});
      const row=await requirements.get(id);
      if(!ownRequirement(req,row))return res.status(404).json({error:'Requirement not found'});
      session=receivedSessionOf(row);
    }
    if(!canOpen(req.auth.sub,session))return res.status(404).json({error:'Requirement not found'});
    const {phone,users}=await eligibleAssignees(await requirementAssignees(realmOf(req.auth.sub)),session);
    if(!phone)return res.status(503).json({error:unconfirmed});
    res.json({session,phone,users:[...users.values()]});
  }
  catch{res.status(503).json({error:'Account directory unavailable'});}
});
app.use(['/api/admin/assigned-numbers','/api/admin/offline-requirements'],(req,res,next)=>{
  if(req.method!=='GET')res.on('finish',()=>{if(res.statusCode<300)coverage.changed().catch(()=>{});});
  next();
});
app.patch('/api/admin/offline-requirements/:id/assignees',protectedRoute,adminAccess,async(req,res)=>{
  const id=Number(req.params.id);
  const {userIds,expectedUserIds}=req.body??{};
  const validIds=ids=>Array.isArray(ids) && ids.every(i=>Number.isSafeInteger(i) && i>0) && new Set(ids).size===ids.length;
  if(!/^\d+$/.test(req.params.id) || !Number.isSafeInteger(id) || id<1 || !validIds(userIds) || (expectedUserIds!==undefined && !validIds(expectedUserIds))){
    return res.status(400).json({error:'Expected a requirement ID and arrays of distinct numeric account IDs'});
  }
  try{
    const existing=await requirements.get(id);
    if(!ownRequirement(req,existing))return res.status(404).json({error:'Requirement not found'});
    const users=await requirementAssignees(realmOf(req.auth.sub));
    const eligible=await eligibleAssignees(users,receivedSessionOf(existing));
    if(!eligible.phone)return res.status(503).json({error:unconfirmed});
    if(!userIds.every(userId=>eligible.users.has(userId)))return res.status(422).json({error:'Select users who hold the campaign of the number that received this requirement'});
    const result=await requirements.setAssignees(id,userIds,expectedUserIds,users);
    if(result.status===404)return res.status(404).json({error:'Requirement not found'});
    if(result.status===409)return res.status(409).json({error:'Assignments changed. Refresh before saving.'});
    // Users added to this requirement just now are told (those already on it are not).
    for(const userId of userIds){
      const user=users.get(userId);
      if(user && !existing.assignedUserIds.includes(userId))notices.add(user.username,{type:'requirement.assigned',session:receivedSessionOf(existing),
        campaignPhone:eligible.phone,requirementId:id,name:existing.name,phoneNumber:existing.phone,by:assigner(req)}).catch(()=>{});
    }
    res.json({requirement:requirementProfile(result.requirement,users,await mainNumber())});
  }catch{res.status(503).json({error:'Could not save requirement assignments'});}
});
app.get('/api/admin/offline-requirements',protectedRoute,adminAccess,async(req,res)=>{
  const range=requirementRange(req.query);
  if(!range)return res.status(400).json({error:'Use valid YYYY-MM-DD dates with from on or before to'});
  try{
    const paging=pageRequest(req.query),q=searchTerm(req.query.q);
    if(paging===false || q===false)return badPage(res);
    const realm=realmOf(req.auth.sub),scope=requirementScope(req);
    if(!paging){
      const [rows,users,mainPhone]=await Promise.all([requirements.list(range,scope),requirementAssignees(realm),mainNumber()]);
      return res.json({...range,requirements:rows.map(row=>requirementProfile(row,users,mainPhone))});
    }
    const [{rows,total},users,mainPhone]=await Promise.all([requirements.page(range,{q,scope,...paging}),requirementAssignees(realm),mainNumber()]);
    res.json({...range,requirements:rows.map(row=>requirementProfile(row,users,mainPhone)),...pageMeta(paging,total)});
  }
  catch{res.status(503).json({error:'Offline requirements database unavailable'});}
});
// Admins add, edit and delete requirements by hand (the WhatsApp intake adds
// them automatically). All four details are required.
async function requirementInput(req,existing=null){
  const {name,phone,query,dateReceived,receivedSession}=req.body ?? {};
  // A number this admin holds; an edit may keep the number the requirement already has.
  if(typeof receivedSession!=='string' || !validInboxName(receivedSession) ||
    (!canOpen(req.auth.sub,receivedSession) && !(existing && receivedSessionOf(existing)===receivedSession)))return {error:'Choose which of our WhatsApp numbers received this requirement.'};
  if(typeof name!=='string' || !name.trim() || name.trim().length>128)return {error:'Enter the customer name (up to 128 characters).'};
  if(!Number.isSafeInteger(phone) || !/^[1-9]\d{6,14}$/.test(String(phone)))return {error:phoneRule};
  if(typeof query!=='string' || !query.trim() || query.length>4000)return {error:'Enter the requirement (up to 4000 characters).'};
  if(typeof dateReceived!=='string' || !requirementRange({from:dateReceived,to:dateReceived}))return {error:'Enter a valid date received.'};
  if(dateReceived>receivedDate(Date.now()))return {error:'The date received cannot be in the future.'};
  const value={name:name.trim(),phone,query:query.trim(),dateReceived,receivedSession,realm:realmOf(req.auth.sub)};
  const connected=(await directory().catch(()=>[])).find(item=>item.name===receivedSession && item.status==='WORKING');
  const ours=connected && campaignPhone(connected);
  if(ours)return {value:{...value,receivedBy:String(ours)}};
  if(existing && receivedSessionOf(existing)===receivedSession)return {value:{...value,receivedBy:existing.receivedBy}};
  return {error:'That WhatsApp number is not connected right now. Choose a connected number.'};
}
const requirementId=raw=>/^\d{1,15}$/.test(raw) && Number(raw)>0 ? Number(raw) : null;
app.post('/api/admin/offline-requirements',protectedRoute,adminAccess,async(req,res)=>{
  try{
    const input=await requirementInput(req);
    if(input.error)return res.status(400).json({error:input.error});
    const [row,users,mainPhone]=await Promise.all([requirements.create(input.value),requirementAssignees(realmOf(req.auth.sub)),mainNumber()]);
    res.status(201).json({requirement:requirementProfile(row,users,mainPhone)});
  }catch{res.status(503).json({error:'Could not save the requirement'});}
});
app.patch('/api/admin/offline-requirements/:id',protectedRoute,adminAccess,async(req,res)=>{
  const id=requirementId(req.params.id);
  if(!id)return res.status(400).json({error:'Invalid requirement ID'});
  try{
    const existing=await requirements.get(id);
    if(!ownRequirement(req,existing))return res.status(404).json({error:'Requirement not found'});
    const input=await requirementInput(req,existing);
    if(input.error)return res.status(400).json({error:input.error});
    const [row,users,mainPhone]=await Promise.all([requirements.update(id,input.value),requirementAssignees(realmOf(req.auth.sub)),mainNumber()]);
    if(!row)return res.status(404).json({error:'Requirement not found'});
    res.json({requirement:requirementProfile(row,users,mainPhone)});
  }catch{res.status(503).json({error:'Could not save the requirement'});}
});
app.delete('/api/admin/offline-requirements/:id',protectedRoute,adminAccess,async(req,res)=>{
  const id=requirementId(req.params.id);
  if(!id)return res.status(400).json({error:'Invalid requirement ID'});
  try{
    if(!ownRequirement(req,await requirements.get(id)) || !await requirements.remove(id))return res.status(404).json({error:'Requirement not found'});
    res.sendStatus(204);
  }catch{res.status(503).json({error:'Could not delete the requirement'});}
});
function superUserOnly(req,res,next){
  if(roleOf(req.auth.sub)!=='super_user') return res.status(403).json({error:'Super Admin access required'});
  next();
}
const accountFields={
  // No spaces anywhere and no capital letters (any alphabet), for new and renamed accounts.
  username:v=>typeof v==='string' && v.length>=1 && v.length<=64 && !/\s/u.test(v) && v===v.toLowerCase(),
  name:v=>typeof v==='string' && !!v.trim() && v.length<=128,
  password:v=>typeof v==='string' && v.length>=8 && v.length<=256,
  // Required: the full international number, 7 to 15 digits (no leading 0).
  phoneNumber:v=>Number.isSafeInteger(v) && v>=1000000 && v<=999999999999999,
  isAdmin:v=>typeof v==='boolean',
  banLogin:v=>typeof v==='boolean'
};
const usernameRule='Usernames must be 1 to 64 characters with no spaces and no capital letters.';
const phoneRule='Enter the phone number with country code: 7 to 15 digits, without a leading 0.';
// Name, username, password and phone are all required for a new account.
function missingAccountFields(body){
  const blank=value=>value===undefined || value===null || (typeof value==='string' && !value.trim());
  return [['name',body.name],['username',body.username],['password',body.password],['phone number',body.phoneNumber]]
    .filter(([,value])=>blank(value)).map(([label])=>label);
}
function validFields(fields){
  return fields && typeof fields==='object' && !Array.isArray(fields) && Object.keys(fields).length>0 &&
    Object.entries(fields).every(([key,value])=>Object.hasOwn(accountFields,key) && accountFields[key](value));
}
// sessionId: the account's sign-in (null when signed out). online: their app is open
// right now (a live team-chat connection, team-chat.js), the same "online" the team chat
// shows; signed in with no app open is "away" in the Users list.
let appOpen=()=>false;   // set once the team chat is started, below
function userProfile(account){
  const sessionId=currentSession(account.username)?.listId??null;
  return {...account,isSuperUser:account.username===USERNAME,isOutsider:account.realm!==HOME && account.realm===account.id,
    sessionId,online:sessionId!=null && appOpen(account.id)};
}
// The username an actor acts as: for an impersonation session (key "imp <uuid>")
// the impersonated account's, otherwise the session key itself. Every "is this
// the caller's own account?" check must compare with this, never with the key,
// or an impersonation tab would not recognise the target's own account.
const accountName=actor=>sessions.get(actor)?.realName||actor;
// An account exists for the people of its own realm, and for the Super Admin.
// The Super Admin's own account is shown to the Super Admin only.
function visibleAccount(actor,account){
  if(!account)return false;
  if(roleOf(actor)==='super_user')return true;
  return account.username!==USERNAME && account.realm===realmOf(actor) && !hiddenOwner(actor,account);
}
// An Outsider heads their realm the way the Super Admin heads his: their own
// account is shown to themselves and the Super Admin, not to the Sub-Admins and
// users they created.
const hiddenOwner=(actor,account)=>account.realm!==HOME && account.realm===account.id && account.username!==accountName(actor) && roleOf(actor)!=='super_user';
// Changes to an account of another realm are answered as if it did not exist.
const reachable=(actor,account)=>!!account && (roleOf(actor)==='super_user' || account.realm===realmOf(actor));
// What the owner of a realm is told about its accounts: the WhatsApp numbers
// allotted to each admin. The Super Admin is also told which Outsider an
// account belongs to and, for an Outsider, their numbers and how many people
// they created.
async function realmDetails(all){
  const owners=new Map(all.filter(account=>account.realm!==HOME && account.realm===account.id).map(account=>[account.id,account]));
  const connected=new Map((await directory().catch(()=>[])).map(row=>[row.name,row]));
  const numbers=list=>list.sort().map(session=>{
    const row=connected.get(session);
    return {session,status:row?.status??'MISSING',phone:row?campaignPhone(row):null};
  });
  return account=>{
    const details={};
    if(account.realm!==HOME){
      const owner=owners.get(account.realm);
      details.outsider=owner?{id:owner.id,username:owner.username,name:owner.name}:null;
    }
    if(account.realm!==HOME && account.realm===account.id){
      details.numbers=numbers(realms.sessions(account.id));
      details.realmUsers=all.filter(other=>other.realm===account.id && other.id!==account.id).length;
    }else if(account.isAdmin && account.username!==USERNAME)
      details.numbers=numbers(realms.adminSessions(account.id).filter(session=>realms.of(session)===account.realm));
    return details;
  };
}
// A WhatsApp number the Super Admin may allot to an Outsider: any connected to
// Whatix except the main one, which carries the Super Admin's own organisation.
async function allottable(session){
  if(typeof session!=='string' || !validInboxName(session))return {status:400,error:'Choose a WhatsApp number for this Outsider.'};
  if(session===SESSION)return {status:400,error:'The main WhatsApp number cannot be allotted to an Outsider.'};
  let rows;
  try{rows=await directory();}catch{return {status:503,error:'Could not check the WhatsApp numbers. Try again.'};}
  if(!rows.some(row=>row.name===session))return {status:422,error:'That WhatsApp number is not on Whatix. Add it on the Add Number tab first.'};
  return null;
}
app.get('/api/admin/username-availability',protectedRoute,adminAccess,async(req,res)=>{
  const username=req.query.username;
  if(!accountFields.username(username))return res.status(400).json({error:'Invalid username'});
  try{res.json({available:await accounts.usernameAvailable(username)});}
  catch{res.status(503).json({error:'Account database unavailable'});}
});
// category: 'user', 'admin' or 'outsider'; older callers send isAdmin instead.
// - 'outsider' (Super Admin only) is registered together with the WhatsApp
//   numbers allotted to them (sessions: one or more; older callers send one
//   as session) and starts a realm of their own.
// - 'admin' is for the owner of a realm: the Super Admin registers his admins,
//   an Outsider their Sub-Admins. sessions (optional) are the numbers allotted
//   to the new admin; without any, they open no number yet.
// Everyone but an Outsider joins the realm of whoever registers them.
app.post('/api/admin/users',protectedRoute,adminAccess,async(req,res)=>{
  const {username,password,name,phoneNumber,banLogin=false,category,session,sessions}=req.body || {};
  if(category!==undefined && !['user','admin','outsider'].includes(category))return res.status(400).json({error:'Choose the account type: regular user, admin or outsider.'});
  const outsider=category==='outsider';
  const isAdmin=category===undefined?(req.body?.isAdmin??false):category!=='user';
  const missing=missingAccountFields(req.body || {});
  if(missing.length)return res.status(400).json({error:'Required: '+missing.join(', ')+'.'});
  if(typeof username==='string' && !accountFields.username(username))
    return res.status(400).json({error:usernameRule});
  if(!accountFields.phoneNumber(phoneNumber))return res.status(400).json({error:phoneRule});
  if(!validFields({username,password,name,phoneNumber,isAdmin,banLogin})){
    return res.status(400).json({error:'Invalid account details. Check name, username, password, numeric phone and checkbox values.'});
  }
  if(outsider && roleOf(req.auth.sub)!=='super_user')return res.status(403).json({error:'Only the Super Admin can register an Outsider'});
  if(isAdmin && !isOwner(req.auth.sub))return res.status(403).json({error:'Only the Super Admin can grant admin access'});
  const realmNumbers=!outsider?[]:Array.isArray(sessions)?sessions:session===undefined?[]:[session];
  if(outsider){
    if(!realmNumbers.length || realmNumbers.length>20 || new Set(realmNumbers).size!==realmNumbers.length)
      return res.status(400).json({error:'Choose at least one WhatsApp number for this Outsider.'});
    for(const name of realmNumbers){
      const problem=await allottable(name);
      if(problem)return res.status(problem.status).json({error:problem.error});
    }
  }
  const allot=isAdmin && !outsider && sessions!==undefined;
  if(allot && !validAdminNumbers(req.auth.sub,sessions))return res.status(400).json({error:'Choose WhatsApp numbers you hold for this admin.'});
  // An Outsider's realm may have only so many people (subscriptions.js usersCheckIn),
  // checked in the transaction that adds the account.
  const realm=outsider?null:realmOf(req.auth.sub),limited=!outsider && realm!==HOME;
  try{
    const account=await accounts.add({username,password,name:name.trim(),phoneNumber,isAdmin,banLogin,realm:outsider?'own':realm},
      outsider?async(s,created)=>{for(const name of realmNumbers)await realms.allotIn(s,name,created.id);await subscriptions.startIn(s,created.id,req.impersonator||req.username);}
      :async(s,created)=>{if(limited)await subscriptions.usersCheckIn(s,realm);if(allot)await realms.authorizeIn(s,created.id,sessions);});
    if(outsider || allot){await realms.refresh();campaignStoreDb.touch();}
    if(outsider)await loadRealmEnds().catch(()=>{});
    if(!account)return res.status(409).json({error:'Username already in use'});
    res.status(201).json({...userProfile(account),role:account.isAdmin?'admin':'user'});
  }catch(err){
    if(outsider || allot)await realms.refresh().catch(()=>{});
    if(err?.code==='user_limit')return res.status(409).json(await userLimitAnswer(req,realm,err));
    res.status(err?.status||503).json({error:err?.status?err.message:'Could not update the account database.'});
  }
});
// The realm is full. Its owner is told to contact the provider, and the request reaches
// the Super Admin's bell; a Manager is told to contact their admin (the owner); the
// Super Admin looking in (impersonation) is told where to raise it.
async function userLimitAnswer(req,realm,err){
  const base={code:'user_limit',limit:err.limit,used:err.used};
  if(req.impersonator)return {...base,error:'This realm has reached its limit of '+err.limit+' users. Raise it on the Subscriptions tab.'};
  if(isOwner(req.auth.sub)){
    const requested=await subscriptions.requestUsers(realm).then(()=>true,()=>false);
    return {...base,owner:true,requested,error:'Your account has reached its limit of '+err.limit+' users, you included. Contact your Whatix provider to add more users.'+
      (requested?' Your request has been sent to them.':'')};
  }
  return {...base,owner:false,error:'Your account has reached its limit of '+err.limit+' users. Contact your admin to add more users.'};
}
// How many people this admin's realm has and may have: {limit, used}, or {limit:null}
// (no limit: the Super Admin's own organisation, a realm of our own). For Register user.
app.get('/api/admin/user-limit',protectedRoute,adminAccess,async(req,res)=>{
  res.set('Cache-Control','no-store');
  const realm=realmOf(req.auth.sub);
  try{res.json(realm===HOME?{limit:null}:(await subscriptions.usage(realm))??{limit:null});}
  catch{res.status(503).json({error:'The user limit could not be loaded.'});}
});
// The prime manager of each WhatsApp number of the caller's realm (prime-managers.js).
// The owner only (the Super Admin at home, an Outsider in theirs): nobody else is told who it is.
const primeOut=prime=>prime && {id:prime.id,username:prime.username,name:prime.name||prime.username,chosen:!!prime.chosen};
// The realm's numbers, main number first, with their phones: [{session,status,phone,main}].
// The WhatsApp numbers of a realm, main first. WAHA unreachable, the numbers known here
// stand in (MISSING, no phone): those allotted to the realm, or to its managers, and for
// the home realm the main number; the users list and the prime managers still answer.
async function realmNumbers(realm){
  const rows=await directory().catch(()=>null);
  const listed=rows?rows.filter(row=>realms.of(row.name)===realm).map(row=>({session:row.name,status:row.status,phone:campaignPhone(row)}))
    :[...new Set([...(realm===HOME?[SESSION]:[]),...realms.sessions(realm),
      ...(await accounts.list()).filter(account=>account.realm===realm && account.isAdmin).flatMap(account=>realms.adminSessions(account.id))])]
      .filter(session=>realms.of(session)===realm).map(session=>({session,status:'MISSING',phone:null}));
  return listed.map(row=>({...row,main:row.session===SESSION})).sort((a,b)=>b.main-a.main || a.session.localeCompare(b.session));
}
app.get('/api/admin/prime-managers',protectedRoute,adminAccess,async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!isOwner(req.auth.sub))return res.status(403).json({error:'Only the head of the account chooses the prime managers.'});
  try{
    const realm=realmOf(req.auth.sub),numbers=await realmNumbers(realm);
    const byNumber=new Map((await primes.list(realm,numbers.map(row=>row.session))).map(row=>[row.session,row.prime]));
    res.json({numbers:numbers.map(row=>({...row,prime:primeOut(byNumber.get(row.session))}))});
  }catch{res.status(503).json({error:'The prime managers could not be loaded.'});}
});
// Body {userId}: that manager becomes the prime manager of this number. The previous
// one's customers on this number go to them too, and the number is allotted to them
// if it was not (one transaction).
app.put('/api/admin/prime-managers/:session',protectedRoute,adminAccess,async(req,res)=>{
  if(!isOwner(req.auth.sub))return res.status(403).json({error:'Only the head of the account chooses the prime managers.'});
  const session=req.params.session,userId=Number(req.body?.userId);
  if(!validInboxName(session))return res.status(400).json({error:'Choose a WhatsApp number.'});
  if(!Number.isSafeInteger(userId) || userId<1)return res.status(400).json({error:'Choose a manager.'});
  const realm=realmOf(req.auth.sub);
  try{
    // A number of another realm is answered as if it did not exist.
    const number=(await realmNumbers(realm)).find(row=>row.session===session);
    if(!number)return res.status(404).json({error:'That WhatsApp number is not one of yours.'});
    const result=await primes.set(realm,session,userId,req.userId);
    res.json({session,phone:number.phone,prime:primeOut(result.prime),previous:result.previous?primeOut(result.previous):null,
      moved:result.moved,allotted:result.allotted});
  }catch(error){res.status(error.status||503).json({error:error.status?error.message:'The prime manager could not be changed.'});}
});
// The WhatsApp numbers the Super Admin can allot, and who holds each one now.
app.get('/api/admin/outsider-numbers',protectedRoute,superUserOnly,async(_req,res)=>{
  try{
    const [rows,all]=await Promise.all([directory(),accounts.list()]);
    const owners=new Map(all.map(account=>[account.id,account]));
    // The main number is listed too (main:true) so the screen can say why it is not a choice.
    res.json({numbers:rows.map(row=>{
      const owner=owners.get(realms.of(row.name));
      return {name:row.name,status:row.status,phone:campaignPhone(row),main:row.name===SESSION,outsider:owner?{id:owner.id,username:owner.username,name:owner.name}:null};
    }).sort((a,b)=>a.main-b.main)});
  }catch{res.status(502).json({error:'Could not load WhatsApp numbers'});}
});
// The numbers an owner may allot to one of their admins: a list of numbers the owner holds.
const validAdminNumbers=(actor,sessions)=>Array.isArray(sessions) && sessions.length<=50 && new Set(sessions).size===sessions.length &&
  sessions.every(session=>typeof session==='string' && validInboxName(session) && canOpen(actor,session));
// What Whatix keeps for a number goes when the number leaves an Outsider's
// realm: assignments, queued broadcasts, hidden chats, and the chat history
// saved on browsers and phones (number-retirement.js).
async function wipeNumbers(names){
  for(const name of names){
    try{await numberState.remove(name);}
    catch{console.error('The data of a WhatsApp number that left a realm could not be fully erased');}
  }
}
// Replace the WhatsApp numbers allotted to one account.
// - An Outsider (Super Admin only): the numbers of their realm. A number taken
//   away goes back to the Super Admin's organisation, and everything the realm
//   had on it is erased.
// - Any other admin (by the owner of their realm): the numbers they may open.
app.put('/api/admin/users/:id/numbers',protectedRoute,adminAccess,async(req,res)=>{
  const id=Number(req.params.id),sessions=req.body?.sessions;
  if(!/^[1-9][0-9]*$/.test(req.params.id) || !Number.isSafeInteger(id))return res.status(400).json({error:'Invalid user ID'});
  if(!Array.isArray(sessions) || sessions.length>50 || new Set(sessions).size!==sessions.length)return res.status(400).json({error:'Send the WhatsApp numbers as a list of sessions'});
  if(!isOwner(req.auth.sub))return res.status(403).json({error:'Only the Super Admin can allot WhatsApp numbers to admins'});
  try{
    const account=await accounts.get(id);
    if(!reachable(req.auth.sub,account))return res.status(404).json({error:'User not found'});
    if(account.realm===account.id){
      if(roleOf(req.auth.sub)!=='super_user')return res.status(403).json({error:'Super Admin access required'});
      for(const session of sessions){
        const problem=await allottable(session);
        if(problem)return res.status(problem.status).json({error:problem.error});
      }
      await wipeNumbers(await realms.set(id,sessions));
    }else{
      if(!account.isAdmin || account.username===USERNAME)return res.status(422).json({error:'WhatsApp numbers are allotted to admins here. Use Assign WA Num for regular users.'});
      if(!canManageAccount(req.auth.sub,account))return res.status(403).json({error:'You cannot change this profile'});
      if(!sessions.every(session=>typeof session==='string' && validInboxName(session) && realms.of(session)===account.realm))
        return res.status(400).json({error:'Choose WhatsApp numbers you hold for this admin.'});
      await realms.setAdmin(id,sessions);
    }
    const details=await realmDetails(await accounts.list());
    res.json({...userProfile(account),...details(account)});
  }catch(err){res.status(err?.status||503).json({error:err?.status?err.message:'Could not update the account database.'});}
});
// By rank: the Super Admin, the realm's owner (an Outsider: their Main Admin), admins
// (Managers in an Outsider's realm), then regular users (Agents). Within a rank: online
// first, then signed in, then by name.
const rankOf=u=>u.isSuperUser?0:u.isOutsider?1:u.isAdmin?2:3;
const directoryOrder=(a,b)=>(rankOf(a)-rankOf(b))||(b.online-a.online)||((b.sessionId!=null)-(a.sessionId!=null))||
  String(a.name??a.username).localeCompare(String(b.name??b.username));
// Filters: role=user (regular users only), campaign+campaignPhone (users holding
// that campaign), q (name, username or phone). Paged with ?page / ?pageSize.
// Accounts number in the dozens and their order depends on live sign-ins, so
// they are filtered and paged here rather than in SQL; only one page is sent.
// Each caller gets the accounts of their own realm. scope=outsiders (Super Admin
// only) lists the Outsiders instead, one row each, with the people they created
// nested in members. That list is paged by Outsider, so a realm is never split
// over two pages; a search keeps an Outsider who matches (with everyone) or
// whose people match (with those people only).
app.get('/api/admin/users',protectedRoute,adminAccess,async(req,res)=>{
  const paging=pageRequest(req.query),q=searchTerm(req.query.q);
  const {role,campaign,campaignPhone:phone,scope}=req.query;
  if(paging===false || q===false)return badPage(res);
  if((role!==undefined && role!=='user') || (scope!==undefined && scope!=='outsiders') || (campaign!==undefined && (!validInboxName(campaign) || !/^[1-9]\d{0,14}$/.test(String(phone)))))
    return res.status(400).json({error:'Invalid user filter'});
  const outsiders=scope==='outsiders';
  if(outsiders && roleOf(req.auth.sub)!=='super_user')return res.status(403).json({error:'Super Admin access required'});
  try{
    const all=await accounts.list(),realm=realmOf(req.auth.sub);
    if(outsiders){
      const details=await realmDetails(all),now=Date.now();
      // Each Outsider's payment status, for the grid's realm rows (Super Admin only here).
      const plans=new Map((await subscriptions.all()).map(row=>[row.realm,row]));
      const rows=all.filter(account=>account.realm!==HOME).map(account=>({...userProfile(account),...details(account),
        ...(account.realm===account.id?{subscription:subscriptionState(plans.get(account.id),now)}:{})}));
      const hit=u=>[u.name,u.username,u.phoneNumber,...(u.numbers??[]).map(n=>n.phone)].some(v=>String(v??'').toLowerCase().includes(q));
      let groups=rows.filter(u=>u.isOutsider).map(owner=>({...owner,members:rows.filter(u=>u.realm===owner.id && !u.isOutsider).sort(directoryOrder)}));
      if(q)groups=groups.map(group=>hit(group)?group:{...group,members:group.members.filter(hit)}).filter(group=>hit(group) || group.members.length);
      groups.sort((a,b)=>String(a.name??a.username).localeCompare(String(b.name??b.username)) || a.id-b.id);
      const summary={total:rows.length,online:rows.filter(u=>u.online).length,signedIn:rows.filter(u=>u.sessionId!=null).length,outsiders:rows.filter(u=>u.isOutsider).length};
      if(!paging)return res.json({users:groups,summary});
      return res.json({users:groups.slice(paging.offset,paging.offset+paging.pageSize),summary,...pageMeta(paging,groups.length)});
    }
    let users=all.filter(account=>account.realm===realm).map(userProfile);
    // The super user's account is shown to the super user only: nobody else finds it
    // in the directory, its counts or a search.
    if(roleOf(req.auth.sub)!=='super_user')users=users.filter(u=>!u.isSuperUser && !hiddenOwner(req.auth.sub,u));
    if(role==='user')users=users.filter(u=>!u.isAdmin && !u.isSuperUser);
    const summary={total:users.length,online:users.filter(u=>u.online).length,signedIn:users.filter(u=>u.sessionId!=null).length};
    // The owner of a realm also sees which numbers each admin holds, and who the prime manager is.
    if(isOwner(req.auth.sub)){
      // primeOf: the sessions this manager is the prime manager of.
      const details=await realmDetails(all),primeOf=new Map();
      for(const {session,prime} of await primes.list(realm,(await realmNumbers(realm)).map(row=>row.session)))
        if(prime)primeOf.set(prime.id,[...(primeOf.get(prime.id)??[]),session]);
      users=users.map(u=>({...u,...details(u),...(primeOf.has(u.id)?{prime:true,primeOf:primeOf.get(u.id)}:{})}));
    }
    if(campaign!==undefined){
      const holders=new Set(await campaignStoreDb.userIdsFor(campaign,String(phone)));
      users=users.filter(u=>holders.has(u.id));
    }
    if(q)users=users.filter(u=>[u.name,u.username,u.phoneNumber,...(u.numbers??[]).map(n=>n.phone)]
      .some(v=>String(v??'').toLowerCase().includes(q)));
    users.sort(directoryOrder);
    if(!paging)return res.json({users,summary});
    res.json({users:users.slice(paging.offset,paging.offset+paging.pageSize),summary,...pageMeta(paging,users.length)});
  }catch{res.status(503).json({error:'Account database unavailable'});}
});
function revokeAccount(account){
  const session=currentSession(account.username);
  if(session && session.userId===account.id)endSession(session,'admin_revoked');
}
// A banned account, or anyone in the realm of a banned Outsider.
const barred=account=>!!account && (account.banLogin || account.realmBanned || subscriptionOver(account.subscriptionEndsAt));
// Subscriptions (Super Admin only). When a realm's demo or paid period is over,
// everyone of that realm is signed out, and accounts.login refuses them until the
// Super Admin renews. realmEnds (realm -> end, ms) is kept in memory so the check
// each minute reads no database; it is rebuilt after every change.
const realmEnds=new Map(),realmPlans=new Map();
// ownRealms: the Outsiders' realms tagged as our own, whose figures the Super Admin may
// read on his Dashboard (ownRealmView, below). Rebuilt with realmEnds.
const ownRealms=new Set();
async function loadRealmEnds(){
  const rows=await subscriptions.all();
  realmEnds.clear();realmPlans.clear();ownRealms.clear();
  // A realm marked as our own is outside the subscription: it never ends.
  for(const row of rows)if(!row.own){realmEnds.set(row.realm,Date.parse(row.endsAt));realmPlans.set(row.realm,row.plan);}else ownRealms.add(row.realm);
}
// What the people of a realm are told about its end (the sign-in, refresh and /me
// answers): null, or {plan, endsAt, daysLeft} once fewer than NOTICE_DAYS days are
// left. From memory, no database read. Never for the home realm, a realm of our own
// or the Super Admin looking in (impersonation).
function subscriptionNotice(session,now=Date.now()){
  if(!session?.realm || session.impersonator)return null;
  const ends=realmEnds.get(session.realm),left=ends-now;
  if(!Number.isFinite(left) || left<=0 || left>NOTICE_DAYS*86400000)return null;
  return {plan:realmPlans.get(session.realm)==='monthly'?'monthly':'demo',endsAt:new Date(ends).toISOString(),daysLeft:Math.ceil(left/86400000)};
}
// The owner of an Outsider's realm (its main account) sees the realm's own subscription
// (GET /api/my-subscription): not its Sub-Admins or users, and not for a realm marked as
// our own (outside the subscription). From memory, like the notice.
function subscriptionTab(username){
  return isOwner(username) && username!==USERNAME && realmEnds.has(realmOf(username));
}
function subscriptionFields(session){
  if(!session)return {};
  return {subscription:subscriptionNotice(session),signedInAt:session.signedInAt??session.startedAt??null};
}
function endLapsedRealms(now=Date.now()){
  for(const username of [...sessions.keys()]){
    const session=sessions.get(username);
    // The Super Admin looking into a realm (impersonation) is not the realm signing in.
    if(!session || session.impersonator || !session.realm)continue;
    const ends=realmEnds.get(session.realm);
    if(ends!==undefined && ends<=now)endSession(session,'admin_revoked');
  }
}
await loadRealmEnds();
setInterval(()=>endLapsedRealms(),60000).unref?.();
// The realm owner's subscription, read-only: plan, dates, days left, and the history of
// renewals and extensions. What the Super Admin typed as a note, who made each change,
// and the "our own" tag being set or taken off (the provider's own bookkeeping) stay
// with the Super Admin.
async function mySubscription(realm,row){
  if(!row || row.own)return {subscription:null};
  const history=(await subscriptions.history(realm,50)).filter(event=>!['own_set','own_cleared'].includes(event.kind))
    .map(({id,kind,months,days,amount,endsAt,createdAt,users,receiptId})=>({id,kind,months,days,amount,endsAt,createdAt,users,receiptId:PAID_KINDS.includes(kind)?receiptId:null}));
  return {subscription:{...subscriptionState(row),history,users:await subscriptions.usage(realm)},noticeDays:NOTICE_DAYS};
}
const ownerOnly=(req,res)=>{
  if(isOwner(req.auth.sub) && req.auth.sub!==USERNAME)return true;
  res.status(403).json({error:'Only the owner of the account sees its subscription.'});
  return false;
};
app.get('/api/my-subscription',protectedRoute,async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!ownerOnly(req,res))return;
  try{const realm=realmOf(req.auth.sub);res.json(await mySubscription(realm,await subscriptions.get(realm)));}
  catch{res.status(503).json({error:'Your subscription could not be loaded.'});}
});
// The owner asks the provider to renew or extend: body {note?, kind?} ('renewal' or
// 'demo'). Allowed while the subscription is ending (WARN_DAYS) or over; answers the
// same as GET. Not when the Super Admin is looking in: the request must be the owner's own.
const lookingIn=(req,res)=>{
  if(!req.impersonator)return false;
  res.status(403).json({error:'You are looking in as this owner: renew from the Subscriptions tab instead.'});
  return true;
};
app.post('/api/my-subscription/renewal-request',protectedRoute,async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!ownerOnly(req,res) || lookingIn(req,res))return;
  try{
    const realm=realmOf(req.auth.sub),row=await subscriptions.requestRenewal(realm,{note:renewalNote(req.body?.note),kind:req.body?.kind??null});
    res.json(await mySubscription(realm,row));
  }catch(err){renewalFailed(res,err);}
});
// The payment receipt of the owner's open renewal request: the picture as the body
// (receipts.js). A new one replaces it. Limited per owner, checked before it is read.
const receiptUploads=windowLimiter({limit:20,windowMs:15*60*1000});
app.put('/api/my-subscription/renewal-request/receipt',protectedRoute,(req,res,next)=>{
  res.set('Cache-Control','no-store');
  if(!ownerOnly(req,res) || lookingIn(req,res))return;
  if(!receiptUploads.take(req.auth.sub)){res.set('Retry-After',String(receiptUploads.retryAfter(req.auth.sub)));return res.status(429).json({error:'Too many uploads. Try again later.'});}
  next();
},receiptBody,async(req,res)=>{
  try{
    const realm=realmOf(req.auth.sub),row=await subscriptions.attachRequestReceipt(realm,receiptImage(req.body),req.auth.sub);
    res.json(await mySubscription(realm,row));
  }catch(err){renewalFailed(res,err);}
});
// One of the realm's own receipts (its request's or one filed under its history).
app.get('/api/my-subscription/receipts/:receiptId',protectedRoute,async(req,res)=>{
  if(!ownerOnly(req,res))return;
  const id=/^[1-9]\d{0,15}$/.test(req.params.receiptId)?Number(req.params.receiptId):null;
  try{
    const row=id && await subscriptions.receipt(realmOf(req.auth.sub),id);
    if(!row)return res.status(404).json({error:'Receipt not found'});
    sendReceipt(res,row);
  }catch{res.status(503).json({error:'The receipt could not be loaded.'});}
});
app.use('/api/admin/subscriptions',protectedRoute,superUserOnly,subscriptionRoutes({store:subscriptions,
  actor:req=>req.impersonator||req.username,
  async outsiders(){
    const all=await accounts.list(),people=new Map();
    for(const account of all)if(account.realm!==HOME && account.realm!==account.id)people.set(account.realm,(people.get(account.realm)??0)+1);
    return all.filter(account=>account.realm!==HOME && account.realm===account.id).map(account=>({...account,users:people.get(account.id)??0}));
  },
  async changed(){await loadRealmEnds();endLapsedRealms();}}));
// Banning an Outsider suspends the whole realm: everyone they created is signed
// out with them, and none of them can sign in until the ban is lifted.
function revokeBanned(account){
  revokeAccount(account);
  if(account.realm===HOME || account.realm!==account.id)return;
  for(const username of [...sessions.keys()]){
    const session=currentSession(username);
    if(session && session.realm===account.id)endSession(session,'admin_revoked');
  }
}
app.route('/api/admin/users/:id')
  .all(protectedRoute,adminAccess,(req,res,next)=>{
    const id=Number(req.params.id);
    if(!/^[1-9]\d*$/.test(req.params.id) || !Number.isSafeInteger(id))return res.status(400).json({error:'Invalid user ID'});
    req.accountId=id;
    next();
  })
  .get(async(req,res)=>{
    try{
      const account=await accounts.get(req.accountId);
      // Hidden like in the directory: another realm's accounts, and the super user's own.
      if(!visibleAccount(req.auth.sub,account))return res.status(404).json({error:'User not found'});
      if(!isOwner(req.auth.sub))return res.json(userProfile(account));
      res.json({...userProfile(account),...(await realmDetails(await accounts.list()))(account)});
    }catch{res.status(503).json({error:'Account database unavailable'});}
  })
  .patch(async(req,res)=>{
    if(typeof req.body?.username==='string' && !accountFields.username(req.body.username))return res.status(400).json({error:usernameRule});
    // Name, username and phone cannot be cleared; the password changes only when given.
    for(const [key,label] of [['name','name'],['username','username'],['phoneNumber','phone number']])
      if(req.body && Object.hasOwn(req.body,key) && (req.body[key]===null || (typeof req.body[key]==='string' && !req.body[key].trim())))
        return res.status(400).json({error:'The '+label+' is required.'});
    if(req.body && Object.hasOwn(req.body,'phoneNumber') && !accountFields.phoneNumber(req.body.phoneNumber))return res.status(400).json({error:phoneRule});
    if(!validFields(req.body))return res.status(400).json({error:'Invalid or unsupported profile fields'});
    try{
      // Older accounts may have no phone yet: an update must add one.
      const current=await accounts.get(req.accountId);
      if(!reachable(req.auth.sub,current))return res.status(404).json({error:'User not found'});
      if(current.realm===current.id && req.body.isAdmin===false)return res.status(400).json({error:'An Outsider is always the admin of their own users.'});
      if(current && canManageAccount(req.auth.sub,current) && current.phoneNumber==null && !Object.hasOwn(req.body,'phoneNumber'))
        return res.status(400).json({error:'This user has no phone number yet. Add one (with country code) to save changes.'});
      // Usernames and admin status are changed by the owner of the realm only.
      const allowed=account=>{return canManageAccount(req.auth.sub,account) &&
        (isOwner(req.auth.sub) || (!Object.hasOwn(req.body,'username') && !Object.hasOwn(req.body,'isAdmin')));};
      const result=await accounts.update(req.accountId,req.body,allowed,revokeAccount);
      if(result.status===200){
        // Renamed: the user's own customer names follow the account.
        if(current.username!==result.user.username)await aliases.rename(current.username,result.user.username).catch(()=>console.error('Contact names could not follow a renamed account'));
        if(req.body.banLogin===true)revokeBanned(result.user);
        // No longer an admin: the numbers allotted to them as one are taken back.
        if(req.body.isAdmin===false && realms.adminSessions(req.accountId).length)await realms.setAdmin(req.accountId,[]).catch(()=>realms.refresh());
        // ...and so are the customers they took themselves as an admin (campaigns.js selfAssign).
        if(req.body.isAdmin===false && current.isAdmin)await campaignStoreDb.dropAdminGrants(req.accountId).catch(()=>console.error('An admin\'s own customers could not be released'));
        // A display-name change shows in that user's header without signing in again.
        const live=sessions.get(result.user.username);
        if(live && typeof result.user.name==='string' && result.user.name.trim()){
          live.name=result.user.name.trim();
          teamChatServer.rename(result.user.id,live.name);
        }
        // The same profile a GET returns: the owner of the realm also gets the numbers.
        if(!isOwner(req.auth.sub))return res.json(userProfile(result.user));
        return res.json({...userProfile(result.user),...(await realmDetails(await accounts.list()))(result.user)});
      }
      const errors={403:'You cannot change this profile or the selected fields',404:'User not found',409:'Username already in use'};
      res.status(result.status).json({error:errors[result.status]});
    }catch{res.status(503).json({error:'Could not update the account database.'});}
  })
  .delete(async(req,res)=>{
    try{
      const target=await accounts.get(req.accountId);
      if(!reachable(req.auth.sub,target))return res.status(404).json({error:'User not found'});
      // Deleting an Outsider erases their whole realm for good: every user and
      // Sub-Admin they created, their requirements, and everything kept for
      // their numbers, which return to the Super Admin.
      const held=target.realm===target.id?realms.sessions(target.id):[];
      const status=await accounts.remove(req.accountId,account=>canManageAccount(req.auth.sub,account),
        account=>{revokeAccount(account);teamChatServer.forget(account.id);
          // Kept per username: erased, or the next account given this username would inherit them.
          aliases.forget(account.username).catch(()=>console.error('The contact names of a deleted account could not be erased'));
          notices.forget(account.username).catch(()=>console.error('The notices of a deleted account could not be erased'));
          // Pinned chats are kept per account ID in every number's own namespace.
          db.use(s=>s.run("DELETE FROM app_records WHERE namespace LIKE 'pins:%' AND record_key=?",[String(account.id)])).catch(()=>console.error('The pinned chats of a deleted account could not be erased'));});
      if(status===204){
        await realms.refresh();campaignStoreDb.touch();
        if(target.realm===target.id){
          await crm.removeRealm(target.id).catch(()=>console.error('The campaign codes of a deleted Outsider could not be erased'));
          await requirements.removeRealm(target.id).catch(()=>console.error('The requirements of a deleted Outsider could not be erased'));
          await wipeNumbers(held);
        }
        return res.sendStatus(204);
      }
      res.status(status).json({error:status===403?'You cannot delete this profile':'User not found'});
    }catch{res.status(503).json({error:'Could not update the account database.'});}
  });
function canManageAccount(actor,target){
  const role=roleOf(actor);
  // The Super Admin manages everyone in his own organisation and each Outsider,
  // but not the people an Outsider created: those are the Outsider's alone to
  // update, ban or delete (banning or deleting the Outsider still takes the
  // whole realm with them). An Outsider manages everyone in their own realm.
  // Any other admin (a Sub-Admin too) manages only the regular users of their
  // realm. target: an account, or a live session (which carries userId).
  const realm=target.realm??HOME,sameRealm=realm===realmOf(actor);
  const headsRealm=realm!==HOME && realm===(target.id??target.userId);
  return accountName(actor)!==target.username && target.username!==USERNAME &&
    (role==='super_user'?realm===HOME || headsRealm:role==='admin' && sameRealm && (!target.isAdmin || isOwner(actor)));
}
app.post('/api/admin/users/:id/ban',protectedRoute,adminAccess,async(req,res)=>{
  const {banLogin}=req.body || {};
  if(typeof banLogin!=='boolean')return res.status(400).json({error:'banLogin must be a boolean'});
  try{
    const status=await accounts.ban(Number(req.params.id),banLogin,account=>!reachable(req.auth.sub,account)?404:canManageAccount(req.auth.sub,account)?204:403,account=>{if(banLogin)revokeBanned(account);});
    res.sendStatus(status);
  }catch{res.status(503).json({error:'Account database unavailable'});}
});
// Open any account as that user (Super Admin only). Returns a one-time code the
// new tab exchanges for its bearer token. Every start is written to the log.
// superUserOnly also stops an impersonation session (whose role is the target's,
// never super_user) from nesting a further impersonation.
app.post('/api/admin/users/:id/impersonate',protectedRoute,superUserOnly,async(req,res)=>{
  const id=Number(req.params.id);
  if(!/^[1-9]\d*$/.test(req.params.id) || !Number.isSafeInteger(id))return res.status(400).json({error:'Invalid user ID'});
  try{
    const target=await accounts.get(id);
    if(!target)return res.status(404).json({error:'User not found'});
    if(target.username===USERNAME)return res.status(400).json({error:'The Super Admin cannot impersonate their own account.'});
    const {code}=await beginImpersonation({actor:req.auth.sub,actorId:req.userId,target,ip:req.ip});
    res.json({code});
  }catch{res.status(503).json({error:'Account database unavailable'});}
});
// The impersonation audit log, newest first (Super Admin only). Read-only: the
// app has no route that edits or removes a row.
app.get('/api/admin/impersonation-log',protectedRoute,superUserOnly,async(req,res)=>{
  const size=50,page=Math.max(1,Math.min(Number(req.query.page)||1,1_000_000));
  try{
    const [log,total]=await Promise.all([impLog.list({limit:size,offset:(page-1)*size}),impLog.count()]);
    res.json({log,page,pages:Math.max(1,Math.ceil(total/size)),total});
  }catch{res.status(503).json({error:'Account database unavailable'});}
});
app.get('/api/admin/active-users',protectedRoute,superUserOnly,(_req,res)=>{
  const users=[];
  for(const username of sessions.keys()){
    const session=currentSession(username);
    // Impersonation sessions are never listed here: they are the Super Admin
    // watching as someone else, not that account signing in.
    if(session && !session.impersonator && roleOf(username)!=='super_user'){
      users.push({sessionId:session.listId,username,startedAt:session.startedAt,lastActiveAt:session.lastActiveAt});
    }
  }
  res.json({users});
});
app.post('/api/admin/sessions/:id/end',protectedRoute,adminAccess,async(req,res)=>{
  const {banLogin=false}=req.body || {};
  if(typeof banLogin!=='boolean')return res.status(400).json({error:'banLogin must be a boolean'});
  for(const session of sessions.values()){
    if(session.listId!==req.params.id) continue;
    if(!canManageAccount(req.auth.sub,session))return res.sendStatus(403);
    if(!currentSession(session.username)) break;
    if(banLogin){
      try{
        const status=await accounts.ban(session.userId,true,account=>{
          if(!canManageAccount(req.auth.sub,account))return 403;
          return account.username===session.username && currentSession(session.username)===session?204:404;
        },revokeBanned);
        return res.sendStatus(status);
      }catch{return res.status(503).json({error:'Could not save the account ban.'});}
    }
    endSession(session,'admin_revoked');
    return res.sendStatus(204);
  }
  res.status(404).json({error:'Session is no longer active'});
});
// Assigned numbers: admins and the super user manage them; each regular user reads only their own.
const assignmentFields={phoneNumber:accountFields.phoneNumber,username:accountFields.username};
function validAssignment(body,partial){
  if(!body || typeof body!=='object' || Array.isArray(body))return false;
  const keys=Object.keys(body);
  if(!keys.length || !keys.every(k=>Object.hasOwn(assignmentFields,k)))return false;
  if(!partial && keys.length!==2)return false;
  return keys.every(k=>body[k]!==null && assignmentFields[k](body[k]));
}
// Only existing regular accounts can receive numbers.
async function assigneeError(username){
  const account=(await accounts.list()).find(a=>a.username===username);
  if(!account)return 'No account with that username';
  if(account.isAdmin || account.username===USERNAME || account.realm!==HOME)return 'Numbers can only be assigned to regular users';
  return null;
}
const assignmentUnavailable='Assignment database unavailable.';
app.get('/api/assigned-numbers',protectedRoute,async(req,res)=>{
  const regular=roleOf(req.auth.sub)==='user';
  // The older per-user numbers belong to the main number, which is not an Outsider's.
  // An admin who was not allotted the main number sees none of its assignments.
  if(realmOf(req.auth.sub)!==HOME || (!regular && !canOpen(req.auth.sub,SESSION)))return res.json({assignments:[]});
  if(regular){req.url='/api/campaign-contacts';return (await inboxRouter(SESSION))(req,res,()=>res.sendStatus(404));}
  const {username}=req.query;
  if(!regular && username!==undefined && !accountFields.username(username))return res.status(400).json({error:'Invalid username'});
  try{
    const assignments=await assigned.list(regular?req.username:username);
    if(regular){
      const manual=new Set(assignments.map(row=>row.phoneNumber));
      for(const phoneNumber of await requirements.numbersFor(req.userId,SESSION,true)){
        if(!manual.has(phoneNumber))assignments.push({id:'requirement-'+phoneNumber,phoneNumber,username:req.username,source:'offline_requirement'});
      }
    }
    res.json({assignments});
  }
  catch{res.status(503).json({error:assignmentUnavailable});}
});
app.use('/api/admin/assigned-numbers',protectedRoute,adminAccess,(req,res,next)=>
  realmOf(req.auth.sub)===HOME && canOpen(req.auth.sub,SESSION)?next():res.status(403).json({error:'This list belongs to the main WhatsApp number.'}));
app.post('/api/admin/assigned-numbers',protectedRoute,adminAccess,async(req,res)=>{
  if(!validAssignment(req.body,false))return res.status(400).json({error:'Send a numeric phoneNumber (up to 15 digits) and a username'});
  try{
    const problem=await assigneeError(req.body.username);
    if(problem)return res.status(422).json({error:problem});
    const result=await assigned.add({phoneNumber:req.body.phoneNumber,username:req.body.username});
    if(result.status===409)return res.status(409).json({error:'This number is already assigned to that user'});
    res.status(201).json(result.assignment);
  }catch{res.status(503).json({error:assignmentUnavailable});}
});
app.route('/api/admin/assigned-numbers/:id')
  .all(protectedRoute,adminAccess,(req,res,next)=>{
    const id=Number(req.params.id);
    if(!/^[1-9]\d*$/.test(req.params.id) || !Number.isSafeInteger(id))return res.status(400).json({error:'Invalid assignment ID'});
    req.assignmentId=id;
    next();
  })
  .get(async(req,res)=>{
    try{
      const assignment=await assigned.get(req.assignmentId);
      if(!assignment)return res.status(404).json({error:'Assignment not found'});
      res.json(assignment);
    }catch{res.status(503).json({error:assignmentUnavailable});}
  })
  .patch(async(req,res)=>{
    if(!validAssignment(req.body,true))return res.status(400).json({error:'Send phoneNumber and/or username'});
    try{
      if(req.body.username!==undefined){
        const problem=await assigneeError(req.body.username);
        if(problem)return res.status(422).json({error:problem});
      }
      const result=await assigned.update(req.assignmentId,req.body);
      if(result.status===200)return res.json(result.assignment);
      res.status(result.status).json({error:result.status===404?'Assignment not found':'This number is already assigned to that user'});
    }catch{res.status(503).json({error:assignmentUnavailable});}
  })
  .delete(async(req,res)=>{
    try{
      const status=await assigned.remove(req.assignmentId);
      if(status===204)return res.sendStatus(204);
      res.status(404).json({error:'Assignment not found'});
    }catch{res.status(503).json({error:assignmentUnavailable});}
  });
app.get('/api/health',(_req,res)=>res.json({ok:true}));

const wahaHeaders=()=>({'X-Api-Key':process.env.WAHA_API_KEY});
// Distinct people one WhatsApp number may reach with bulk messages in 24 hours (broadcasts.js).
const BULK_DAILY_LIMIT=dailyLimitFromEnv();
const inboxRegistry=records(db,'connected-inboxes');
const routers=new Map();
const directory=mountNumberManagement(app,{protectedRoute,adminAccess,superUserOnly,base:WAHA,headers:wahaHeaders,defaultSession:SESSION,
  // Admins are shown the numbers of their own realm only.
  visible:(req,row)=>canOpen(req.auth.sub,row.name),
  // A number deleted on the Add Number tab is not restarted with the backend,
  // and everything kept for it is erased (number-retirement.js).
  onSessionDeleted:async name=>{
    try{
      await inboxRegistry.drop(name);
      await realms.forget(name);
      await numberState.remove(name);
      const router=await routers.get(name)?.catch(()=>null);
      routers.delete(name);router?.shutdown();phones.invalidate(name);
    }catch{console.error('A deleted WhatsApp number could not be fully erased');}
  }});
// Everything kept in app_records for one number; erased with it (number isolation).
const sessionNamespaces=name=>{const key=crypto.createHash('sha256').update(name).digest('hex');return ['personal:'+key,'labels:'+key,'broadcasts:'+key,'pins:'+key,'quick:'+key];};
// The quick replies' photos and videos live in their own table, under the same namespace.
const quickNamespace=name=>'quick:'+crypto.createHash('sha256').update(name).digest('hex');
numberState=await numberRetirement({store:records(db,'number-state'),campaigns:campaignStoreDb,
  async forget(name){
    await (await routers.get(name)?.catch(()=>null))?.forget();
    const spaces=sessionNamespaces(name);
    await db.use(s=>s.run('DELETE FROM app_records WHERE namespace IN ('+spaces.map(()=>'?').join(',')+')',spaces));
    await db.use(s=>s.run('DELETE FROM quick_reply_media WHERE namespace=?',[quickNamespace(name)]));
    // Each person's unread state of the number (chat-reads.js), also when its router never opened.
    await db.use(s=>s.run('DELETE FROM chat_reads WHERE session=?',[name]));
    // Who was its prime manager (prime-managers.js): a replacing number starts from the default.
    await db.use(s=>s.run('DELETE FROM prime_managers WHERE session=?',[name]));
    primes.touch();
    await crm.forgetNumber(name);
    // What the sending API kept for the number (external-api.js).
    await external.forget(name);
  }});
// Every WhatsApp number's health, for the Super Admin's warning banner
// (number-health.js): a number that stopped working is reported within about
// two minutes, instead of being discovered by a client getting no answer.
const health=await numberHealth({directory,store:records(db,'number-health')});
health.start();
app.get('/api/admin/number-health',protectedRoute,superUserOnly,(_req,res)=>{
  const answer=health.report();
  res.set('Cache-Control','no-store').json({...answer,numbers:answer.numbers.map(row=>({...row,main:row.name===SESSION}))});
});
// Devices keep chat history per account ID (inbox-availability). This lists the
// IDs still valid for this user; a device deletes what it holds under any other
// ID, unless that history's number is listed as pending (not connected just
// now, so nothing can be concluded about it).
app.get('/api/history-accounts',protectedRoute,async(req,res)=>{
  res.set('Cache-Control','no-store');
  try{
    const role=roleOf(req.auth.sub),accounts=[],pending=[];
    const held=role==='user'?new Set((await campaignStoreDb.forUser(req.userId)).map(grant=>grant.session)):null;
    for(const row of await directory()){
      if(!canOpen(req.auth.sub,row.name) || (held && !held.has(row.name)))continue;
      if(row.status!=='WORKING'){pending.push(row.name);continue;}
      try{
        if(!routers.has(row.name))await inboxRegistry.put(row.name,'true');
        const account=await (await inboxRouter(row.name)).accountFor(req.userId,role);
        if(account)accounts.push(account);
      }catch{pending.push(row.name);}
    }
    res.json({accounts,pending});
  }catch{res.status(503).json({error:'Could not list history accounts'});}
});

// "A customer was assigned to you" notifications (assignment-notices.js). They
// belong to the user, not to one WhatsApp number, so every open stream of that
// user carries them whichever number it shows.
const notices=assignmentNotices(records(db,'assignment-notices'));
// Who assigned it, as the assigned user will read it (actor: the admin's username).
// Who made an assignment, for the notice its assignee sees. Accepts either a
// request (its resolved username) or a bare username string. For an impersonation
// session, both forms report the real target, never the sentinel session key.
const assigner=who=>{
  const sub=typeof who==='string'?who:who.auth.sub;
  const session=sessions.get(sub);
  const username=typeof who==='string'?(session?.realName||who):who.username;
  return {username,name:session?.name||username,role:roleOf(sub)};
};
// A user's notices that still hold: the customer is still assigned to them on
// that number, they still hold the number, or they are still on the
// requirement. One whose assignment was since edited, moved, removed or whose
// campaign was taken away is dropped here, however that happened.
async function currentNotices(username,userId){
  const rows=await notices.list(username),grants=new Map(),kept=[],stale=[];
  for(const row of rows){
    let holds;
    if(row.type==='requirement.assigned')holds=!!(await requirements.get(row.requirementId))?.assignedUserIds.includes(userId);
    else{
      const key=JSON.stringify([row.session,row.campaignPhone]);
      if(!grants.has(key)){
        const grant=await campaignStoreDb.get(row.session,row.campaignPhone,userId);
        grants.set(key,grant && new Set(grant.contacts.map(c=>String(c.phoneNumber))));
      }
      const customers=grants.get(key);
      holds=row.type==='number.assigned'?!!customers:!!customers?.has(row.phoneNumber);
      // A reminder notice holds while the reminder exists and is still about this customer.
      if(holds && row.type==='reminder.shared'){
        const saved=await crm.reminder(row.reminder?.id);
        holds=!!saved && String(saved.phoneNumber)===row.phoneNumber;
      }
    }
    (holds?kept:stale).push(row);
  }
  if(stale.length)notices.remove(username,stale.map(row=>row.id)).catch(()=>{});
  return kept;
}
// The signed-in user's own notices, for the bell when no WhatsApp inbox is open
// (an account with no number yet, or whose number is down): the inbox stream
// carries them otherwise. Only this account's, whatever its realm, never anyone
// else's; dismissed ones are left out.
app.get('/api/assignment-notices',protectedRoute,async(req,res)=>{
  res.set('Cache-Control','no-store');
  try{res.json({notices:(await currentNotices(req.username,req.userId)).filter(row=>!row.hidden)});}
  catch{res.status(503).json({error:'Could not load notifications'});}
});
// The user opened or dismissed notices: one (/:id), several together (body
// {ids}, a grouped entry), or all of theirs (neither).
const noticeId=id=>typeof id==='string' && /^[0-9a-f-]{36}$/.test(id);
app.delete(['/api/assignment-notices','/api/assignment-notices/:id'],protectedRoute,async(req,res)=>{
  const ids=req.params.id===undefined?req.body?.ids:undefined;
  const target=req.params.id??ids;
  if(target!==undefined && !(Array.isArray(target)?target.length>0 && target.length<=200 && target.every(noticeId):noticeId(target)))
    return res.status(400).json({error:'Invalid notification'});
  try{await notices.dismiss(req.username,target);res.sendStatus(204);}
  catch{res.status(503).json({error:'Could not update notifications'});}
});
// The user opened a customer's chat: its "New" tag (and bell entry) is done with.
app.post('/api/assignment-notices/opened',protectedRoute,async(req,res)=>{
  const {session,phoneNumber}=req.body??{};
  if(typeof session!=='string' || !validInboxName(session) || typeof phoneNumber!=='string' || !/^[1-9]\d{0,14}$/.test(phoneNumber))
    return res.status(400).json({error:'Expected a WhatsApp number and a customer phone number'});
  try{await notices.opened(req.username,session,phoneNumber);res.sendStatus(204);}
  catch{res.status(503).json({error:'Could not update notifications'});}
});
// A user's own names for customers (contact-aliases.js): private to that user.
const aliases=contactAliases(records(db,'contact-aliases'));
app.get('/api/contact-aliases',protectedRoute,async(req,res)=>{
  res.set('Cache-Control','no-store');
  try{res.json({aliases:await aliases.list(req.username)});}
  catch{res.status(503).json({error:'Your contact names could not be loaded'});}
});
// Body {name}: the user's name for this customer; an empty name removes it.
app.put('/api/contact-aliases/:phone',protectedRoute,async(req,res)=>{
  try{res.json({aliases:await aliases.set(req.username,req.params.phone,req.body?.name)});}
  catch(err){res.status(err.status||503).json({error:err.status?err.message:'Could not save the name'});}
});
// Dashboard, Kanban and Calendar (crm.js). A regular user works with their own
// clients and reminders. An admin sees those of the people of their realm that
// the Users tab shows them, on the WhatsApp numbers they may open.
// Who is asking, for the client records (crm.js) and the tasks (tasks.js):
// people is, for an admin, the accounts of their realm they may see.
// The Super Admin's Dashboard can also show a realm tagged as our own (10 December
// 2026): ?realm=<Outsider ID> on GET /api/crm/clients, /summary, /campaigns and
// /projects only. Read-only: anything else with ?realm= is refused, and so is anyone
// but the Super Admin himself (an impersonation tab has the target's role) and any
// realm that is not tagged as our own (404, as if it did not exist). He then sees
// that realm as its owner would, on its numbers.
const OWN_REALM_READS=/^\/(?:clients|summary|campaigns|projects)$/;
async function ownRealmView(req){
  const value=req.query.realm;
  if(roleOf(req.auth.sub)!=='super_user')throw Object.assign(Error('Only the Super Admin can look at another realm.'),{status:403});
  if(req.method!=='GET' || !OWN_REALM_READS.test(req.path))throw Object.assign(Error('Another realm can only be read here.'),{status:403});
  const realm=Number(value);
  if(typeof value!=='string' || !/^[1-9]\d{0,15}$/.test(value) || !ownRealms.has(realm))throw Object.assign(Error('Choose one of your own realms.'),{status:404});
  const all=(await accounts.list()).filter(account=>account.realm===realm);
  return {id:req.userId,admin:true,owner:true,realm,readOnly:true,
    people:all.map(({id,name,username,isAdmin})=>({id,name,username,isAdmin})),
    opens:session=>realms.of(session)===realm,opensAs:()=>false};
}
async function recordViewer(req){
  if(req.query?.realm!==undefined)return ownRealmView(req);
  const actor=req.auth.sub,admin=roleOf(actor)!=='user',realm=realmOf(actor);
  const all=!admin?[]:(await accounts.list()).filter(account=>account.realm===realm && visibleAccount(actor,account));
  const people=all.map(({id,name,username,isAdmin})=>({id,name,username,isAdmin}));
  const byId=new Map(all.map(account=>[account.id,account]));
  // owner: the head of the realm (the Super Admin at home, an Outsider in theirs), who
  // can also look at each admin under them (crm.js user filter) and change anyone's
  // reminder (opensAs: the numbers that person may open, for whom it is shared with).
  return {id:req.userId,admin,owner:admin && isOwner(accountName(actor)),realm,people,opens:session=>canOpen(actor,session),
    opensAs:(id,session)=>opens(byId.get(id),session)};
}
// An admin's reminder about a client is shared with the users that client is
// assigned to (crm.js). Each of them is told who added, changed, completed or
// reopened it; a removed one takes its notice back.
async function reminderShared({req,change,reminder,users}){
  const by=assigner(req);
  for(const user of users){
    if(change==='removed'){
      const ids=await notices.aboutReminder(user.username,reminder.id);
      if(ids.length)await notices.remove(user.username,ids);
      continue;
    }
    await notices.add(user.username,{type:'reminder.shared',session:user.session,campaignPhone:user.campaignPhone,phoneNumber:reminder.phoneNumber,
      reminder:{id:reminder.id,change,action:reminder.action,dueDate:reminder.dueDate,dueTime:reminder.dueTime??null,
        note:String(reminder.note||reminder.clientDetails||'').slice(0,120)},by});
  }
}
app.use('/api/crm',protectedRoute,crmRoutes({store:crm,viewer:recordViewer,onReminder:reminderShared}));
// The Super Admin's realms tagged as our own, for his Dashboard's lookup:
// {realms:[{id,name,username,numbers:[{session,status,phone}]}]}, by name.
app.get('/api/admin/own-realms',protectedRoute,superUserOnly,async(_req,res)=>{
  res.set('Cache-Control','no-store');
  try{
    const [all,rows]=await Promise.all([accounts.list(),directory().catch(()=>[])]);
    const list=all.filter(account=>ownRealms.has(account.id) && account.realm===account.id).map(account=>({id:account.id,name:account.name||account.username,username:account.username,
      numbers:rows.filter(row=>realms.of(row.name)===account.id).map(row=>({session:row.name,status:row.status,phone:campaignPhone(row)}))}));
    res.json({realms:list.sort((a,b)=>a.name.localeCompare(b.name))});
  }catch{res.status(503).json({error:'Your own realms could not be loaded.'});}
});
app.use('/api/tasks',protectedRoute,taskRoutes({store:taskStore(db),viewer:recordViewer}));
app.get('/api/my-campaigns',protectedRoute,async(req,res)=>{
  try{
    // Everyone is limited to the numbers of their own realm.
    const rows=(await directory()).filter(row=>canOpen(req.auth.sub,row.name));
    if(roleOf(req.auth.sub)!=='user')return res.json({sessions:rows.map(row=>({...row,phone:campaignPhone(row)})),defaultSession:SESSION});
    // Regular users see the campaign numbers assigned to them (to tell them
    // apart when switching), and nothing about other sessions.
    const granted=new Set((await campaignStoreDb.forUser(req.userId)).map(g=>JSON.stringify([g.session,g.phone])));
    const sessions=rows.filter(row=>granted.has(JSON.stringify([row.name,campaignPhone(row)])))
      .map(row=>({name:row.name,status:row.status,phone:campaignPhone(row)}));
    res.json({sessions,defaultSession:SESSION});
  }catch{res.status(503).json({error:'Could not load campaigns'});}
});
function inboxRouter(name){
  if(!routers.has(name)){
    const pending=createInboxRouter(name).catch(error=>{routers.delete(name);throw error;});
    routers.set(name,pending);
  }
  return routers.get(name);
}
app.use('/api/external/v1',external.router);
app.use('/api/external',(_req,res)=>res.status(404).json({error:'Not found.'}));
app.use('/api/inboxes/:name',protectedRoute,async(req,res)=>{
  const name=req.params.name;
  if(!validInboxName(name))return res.sendStatus(404);
  try{
    // The primary inbox is also reachable here, so admin screens can address
    // every campaign number the same way.
    if(!routers.has(name)){
      if(!(await directory()).some(item=>item.name===name && item.status==='WORKING'))return res.status(409).json({error:'Inbox is not connected'});
      await inboxRegistry.put(name,'true');
    }
    const router=await inboxRouter(name);
    router(req,res,()=>res.sendStatus(404));
  }catch{res.status(503).json({error:'WhatsApp inbox unavailable'});}
});
// Must register SSE before proxy: proxy middleware falls through for incoming-text.
const server=http.createServer(app);
// Real-time team chat (WebSocket at /api/team-chat). Relayed live, never stored.
// The socket closes with the sign-in session (logout, ban, revoke, role change).
const chatRole=account=>account.username===USERNAME?'super_user':account.isAdmin?'admin':'user';
const teamChatServer=teamChat({server,allowedOrigin:isAllowedOrigin,otherUpgrade:dashboardUpgrade(WAHA,wahaHeaders),
  authenticate:({cookies})=>{
    const claims=sessionClaims(cookies.wa_access,ACCESS_KEY,'access');
    const session=claims && sessions.get(claims.sub);
    // Team chat and the WAHA dashboard socket wait until a required password change is done.
    if(!session || session.mustChangePassword)return null;
    return {
      user:{id:session.userId,username:session.username,name:session.name||session.username,role:roleOf(session.username),realm:session.realm??HOME,
        outsider:!!session.realm && session.realm===session.userId},
      register(close){session.streams.add(close);return ()=>session.streams.delete(close);}
    };
  },
  directory:async()=>(await accounts.list()).filter(account=>!barred(account))
    .map(account=>({id:account.id,username:account.username,name:account.name||account.username,role:chatRole(account),realm:account.realm,
      outsider:account.realm!==HOME && account.realm===account.id}))
});
appOpen=id=>teamChatServer.isOnline(id);
// Automatic replies go straight to WAHA, not through the proxy, so they never
// count as a staff member attending the chat and never mark messages as read.
// session: the number that received the message; the reply leaves from that same number.
async function sendAutoReply(session,chatId,text){
  const response=await fetch(WAHA+'/api/sendText',{method:'POST',headers:{...wahaHeaders(),'Content-Type':'application/json'},
    redirect:'error',signal:AbortSignal.timeout(15000),body:JSON.stringify({chatId,text,session,linkPreview:false})});
  await response.body?.cancel();
  if(!response.ok)throw Object.assign(Error('WAHA declined automatic reply'),{statusCode:response.status});
}
// Automatic replies, one set per WhatsApp number. Each number listens to its
// own incoming messages and answers from itself:
// - nobody who can open that chat is signed in -> the AI intake responder, whose
//   requirement is filed under that number and its realm;
// - somebody who can is signed in -> holding replies until they reach the chat.
// Both are off unless switched on in the environment (AWAY_REPLIES_ENABLED with
// OLLAMA_MODEL, BUSY_REPLIES_ENABLED); then nothing here listens or sends.
const awayOn=!!process.env.OLLAMA_MODEL && process.env.AWAY_REPLIES_ENABLED==='true',busyOn=process.env.BUSY_REPLIES_ENABLED==='true';
const intake=awayOn?intakeModel(process.env.OLLAMA_BASE_URL || 'http://localhost:11434',process.env.OLLAMA_MODEL):null;
const intakeMarkers=awayOn?replyMarkers(db):null;
const seconds=(name,fallback)=>{const value=Number(process.env[name]);return Number.isFinite(value) && value>=0?value*1000:fallback*1000;};
// alerts: that number's "waiting for your reply" list. Resolves to {busy, stop}, or null when both are off.
function autoReplies(name,alerts){
  if(!awayOn && !busyOn)return null;
  const cover=coverageFor(name),main=name===SESSION;
  const phoneOf=chatId=>senderPhone(chatId,WAHA,name,wahaHeaders);
  const send=(chatId,text)=>sendAutoReply(name,chatId,text);
  // Where this number's requirements belong, read when one is saved.
  const origin=async()=>({session:name,main,realm:realms.of(name),receivedBy:main?null:await phones.phone(name).catch(()=>null)});
  const away=awayOn?awayResponder({session:name,markers:intakeMarkers,offlinePeriod:chatId=>cover.periodFor(chatId),model:intake,
    requirements:intakeRequirements(requirements,origin),phoneFor:phoneOf,send}):null;
  const busy=busyOn?busyResponder({session:name,staffOnline:chatId=>cover.covered(chatId),phoneFor:phoneOf,
    onHeld:(chatId,key)=>alerts.add(chatId,key),onAttended:key=>alerts.clear(key),send,
    delayMs:seconds('BUSY_REPLY_DELAY_SECONDS',60),followUpGapMs:seconds('BUSY_FOLLOWUP_GAP_SECONDS',300),engagedMs:seconds('BUSY_ENGAGED_SECONDS',600),cooldownMs:seconds('BUSY_REPLY_COOLDOWN_SECONDS',1800)}):null;
  const stopListening=listenForAwayMessages(WAHA,name,process.env.WAHA_API_KEY,
    async event=>{
      await cover.resolve(event?.payload?.from);
      await Promise.all([away?.(event),busy?.handle(event)]);
    });
  let stopped=false;
  const stop=()=>{if(stopped)return;stopped=true;stopListening();busy?.stop();if(!main)coverages.delete(name);};
  server.once('close',stop);
  return {busy,stop};
}
const mainAuto=autoReplies(SESSION,defaultAlerts);
async function createInboxRouter(SESSION){
  const app=express.Router();
  const primary=SESSION===defaultSession;
  const prefix=primary?'':'/api/inboxes/'+encodeURIComponent(SESSION);
  const sessionKey=crypto.createHash('sha256').update(SESSION).digest('hex');
  const sent=sentMessages(records(db,'sent'),SESSION);
  const alerts=primary?defaultAlerts:waitingAlerts();
  // This number's own automatic replies (none while they are switched off).
  const auto=primary?mainAuto:autoReplies(SESSION,alerts);
  const busy=auto?.busy??null;
  const sendRoutes=new Set(['sendText','sendImage','sendVideo','sendSeen','sendFile','sendVoice']);
  // Generous for people, tight for scripts: protects the number from WhatsApp bans.
  const sendLimit=windowLimiter({limit:120,windowMs:60_000});
  const labelAddLimit=windowLimiter({limit:60,windowMs:60_000});
  const MAX_STREAMS_PER_USER=8;
  const userStreams=new Map();
  function allowedWaha(method,path,role){
    // No chat or message ID holds a slash, a backslash or a dot segment, plain or
    // encoded. A path with one could climb out of this number's WAHA path into
    // another number's (realm-chat-isolation.test.js), so it is never forwarded.
    if(/%2f|%5c|%2e|%25|\\|(?:^|\/)\.\.?(?:\/|$)/i.test(path)) return false;
    if(method==='POST' && sendRoutes.has(path.slice('/api/'.length))) return true;
    if(method!=='GET' && method!=='HEAD') return false;
    if(path.startsWith('/api/files/') && path.slice(11).includes('/') && !path.startsWith('/api/files/'+encodeURIComponent(SESSION)+'/'))return false;
    if(/^\/api\/files\/[A-Za-z0-9_@./%-]+$/.test(path) && !/(?:%2e|%2f|%5c|%25|\.\.)/i.test(path)) return true;
    const enc=encodeURIComponent(SESSION);
    if(!path.startsWith('/api/'+enc+'/')&&!path.startsWith('/api/'+SESSION+'/')) return false;
    const suffix=path.slice(('/api/'+(path.startsWith('/api/'+enc+'/')?enc:SESSION)).length);
    return /^\/labels(?:\/[A-Za-z0-9_-]+\/chats)?$/.test(suffix)||
      /^\/lids\/[0-9]+$/.test(suffix)||
      /^\/chats\/overview$/.test(suffix)||
      (role!=='user' && /^\/groups\/\d+(?:-\d+)?(?:@|%40)g\.us\/participants(?:\/v2)?$/.test(suffix))||
      (role!=='user' && /^\/chats\/\d+(?:-\d+)?(?:@|%40)g\.us\/messages(?:\/[A-Za-z0-9_@.%:-]+)?$/.test(suffix))||
      /^\/chats\/[0-9]+(?:@|%40)(?:lid|c\.us|s\.whatsapp\.net)\/messages(?:\/[A-Za-z0-9_@.%:-]+)?$/.test(suffix);
  }
  const access=campaignAccess({session:SESSION,base:WAHA,headers:wahaHeaders,store:campaignStoreDb,requirements,primary,secret:ACCESS_SECRET,sent,phones});
  // A number is open to its own realm only (realms.js): an Outsider's number to the
  // Outsider and their users, every other number to the Super Admin's organisation.
  app.use('/api',protectedRoute,(req,res,next)=>{
    // The Super Admin's Dashboard reads (only reads) the labels of a number of a realm
    // tagged as our own (ownRealmView): GET /label-board, nothing else of it.
    if(!canOpen(req.auth.sub,SESSION) && roleOf(req.auth.sub)==='super_user' && req.method==='GET' && req.path==='/label-board' && ownRealms.has(realms.of(SESSION)))return next();
    if(!canOpen(req.auth.sub,SESSION))return res.status(403).json({error:'This WhatsApp number is not available to you'});
    return roleOf(req.auth.sub)==='user'?access.gate(req,res,next):next();
  });
  app.use('/api',campaignRoutes({store:campaignStoreDb,session:SESSION,primary,identity:access.identity,adminAccess,readLabels:access.readLabels,
    // Only users of this number's realm can be given it.
    canHold:async userId=>(await accounts.get(userId))?.realm===realms.of(SESSION),
    // The realm's managers (its admins under the owner) who may open this number, not
    // banned and not the caller: the head of the realm and any manager can give a
    // customer to one of them (10 December 2026). Never another realm's admin.
    managers:async req=>{
      const me=accountName(req.auth.sub);
      return (await accounts.list()).filter(account=>account.isAdmin && account.username!==USERNAME && account.realm===realms.of(SESSION)
        && account.realm!==account.id && account.username!==me && !barred(account) && opens(account,SESSION))
        .sort((a,b)=>a.id-b.id).map(({id,name,username})=>({id,name:name||username,username}));
    },
    // The assigned user is told which customer, on which number, and by whom.
    onAssigned:({username,phoneNumber,campaignPhone,actor})=>notices.add(username,{session:SESSION,campaignPhone,phoneNumber,by:assigner(actor)}),
    // A user given this WhatsApp number (Assign WA Num) is told as well.
    onGranted:({username,campaignPhone,actor})=>notices.add(username,{type:'number.assigned',session:SESSION,campaignPhone,by:assigner(actor)})}));
  app.get('/api/inbox-availability',async(req,res)=>{
    try{
      // The browser polls this every 5 s to notice a re-paired number or lost access. The
      // phone answer is shared by all tabs and at most 5 s old, so WAHA gets one call per
      // number per 5 s instead of one per tab (audit PERF-04).
      const phone=req.campaign?.phone || await access.identity({maxAgeMs:AVAILABILITY_MAX_AGE_MS});
      if(!phone)return res.json({account:null});
      res.json({account:accountId(req.campaign,phone,req.userId)});
    }catch(err){res.sendStatus(err.status||502);}
  });
  // The browser can partition local history without revealing the sender number to regular users.
  // The number's generation is part of it once a number has left this session name, so history
  // saved for the number that left is never opened again (number-retirement.js).
  function accountId(campaign,phone,userId){
    const parts=campaign?[SESSION,phone,userId,[...campaign.numbers].sort(),campaign.labels]:[SESSION,phone,userId];
    const generation=numberState.generation(SESSION);
    if(generation)parts.push({generation});
    return crypto.createHmac('sha256',process.env.WHATIX_PASSWORD_SECRET || ACCESS_SECRET).update(JSON.stringify(parts)).digest('hex');
  }
  // This user's account ID here, or null without access (/api/history-accounts).
  app.accountFor=async(userId,role)=>{
    if(role==='user'){const campaign=await access.load(userId);return campaign?accountId(campaign,campaign.phone,userId):null;}
    const phone=await access.identity();
    return phone?accountId(null,phone,userId):null;
  };
  // This number's own phone and linked ID rarely change: shared for 30 s, and
  // dropped when WAHA reports a session status change.
  let identityAnswer=null;
  app.get('/api/session-identity',adminAccess,async(_req,res)=>{
    res.set('Cache-Control','no-store');
    if(identityAnswer && Date.now()-identityAnswer.at<30000)return res.json(identityAnswer.body);
    try {
      const upstream=await fetch(WAHA+'/api/sessions/'+encodeURIComponent(SESSION)+'/me',{
        headers:wahaHeaders(),redirect:'error',signal:AbortSignal.timeout(8000)
      });
      if(!upstream.ok) return res.status(502).json({error:'Session identity unavailable'});
      const account=await upstream.json();
      const match=/^([1-9]\d{5,14})(?::\d+)?@(?:c\.us|s\.whatsapp\.net)$/.exec(account?.id ?? '');
      const linkedId=value=>/^(\d+)(?::\d+)?@lid$/.exec(value)?.[1];
      let lid=linkedId(account?.lid) || linkedId(account?.id);
      if(match && !lid){
        try{
          const mapping=await fetch(WAHA+'/api/'+encodeURIComponent(SESSION)+'/lids/pn/'+match[1],{
            headers:wahaHeaders(),redirect:'error',signal:AbortSignal.timeout(3000)
          });
          if(mapping.ok)lid=linkedId((await mapping.json()).lid);
          else await mapping.body?.cancel();
        }catch{ /* The phone identity still works when WAHA has no linked ID. */ }
      }
      const body={session:SESSION,number:match ? '+'+match[1] : null,lid:lid ? lid+'@lid' : null};
      if(match)identityAnswer={at:Date.now(),body};
      res.json(body);
    } catch {
      res.status(502).json({error:'Session identity unavailable'});
    }
  });
  const myChats=personalChats(records(db,'personal:'+sessionKey));
  app.delete('/api/chats/:id/from-my-list',adminAccess,async(req,res)=>{
    const ids=[req.params.id];
    if(req.body?.alias)ids.push(req.body.alias);
    if(!ids.every(id=>typeof id==='string' && /^\d{1,20}@(lid|c\.us)$/.test(id)))
      return res.status(400).json({error:'Choose an individual chat.'});
    try{res.json({personalChats:await myChats.remove(req.userId,ids)});}
    catch{res.status(503).json({error:'Could not save your chat list change.'});}
  });
  // Chats this person pinned to the top of their own list in this number (pinned-chats.js).
  // A regular user's are limited to their customers by the number gate and again here.
  const pins=pinnedChats(records(db,'pins:'+sessionKey));
  const ownPins=(req,list)=>req.campaign?list.filter(id=>req.campaign.numbers.has(id)):list;
  app.get('/api/pinned-chats',async(req,res)=>{
    res.set('Cache-Control','no-store');
    try{res.json({pinned:ownPins(req,await pins.list(req.userId))});}
    catch{res.status(503).json({error:'Your pinned chats could not be loaded.'});}
  });
  app.put('/api/pinned-chats/:id',async(req,res)=>{
    try{res.json({pinned:ownPins(req,await pins.set(req.userId,req.params.id,req.body?.pinned))});}
    catch(error){res.status(error.status||503).json({error:error.status?error.message:'Your pinned chats could not be saved.'});}
  });
  // Quick replies of this number (quick-replies.js): "/" + shortcut in the chat.
  // Everyone who may open the number reads them (regular users through the number
  // gate); admin roles who may open it add, change and delete them.
  const quick=quickReplies(records(db,'quick:'+sessionKey),{media:quickMediaStore(db,'quick:'+sessionKey)});
  const quickFailed=(res,error,what)=>res.status(error.status||503).json({error:error.status?error.message:'The quick replies could not be '+what+'.'});
  app.get('/api/quick-replies',async(_req,res)=>{
    res.set('Cache-Control','no-store');
    try{res.json({replies:await quick.list()});}catch(error){quickFailed(res,error,'loaded');}
  });
  app.post('/api/quick-replies',adminAccess,async(req,res)=>{
    try{res.status(201).json(await quick.add(req.body,accountName(req.auth.sub)));}catch(error){quickFailed(res,error,'saved');}
  });
  app.put('/api/quick-replies/:id',adminAccess,async(req,res)=>{
    try{res.json(await quick.update(req.params.id,req.body,accountName(req.auth.sub)));}catch(error){quickFailed(res,error,'saved');}
  });
  app.delete('/api/quick-replies/:id',adminAccess,async(req,res)=>{
    try{await quick.remove(req.params.id);res.sendStatus(204);}catch(error){quickFailed(res,error,'deleted');}
  });
  // A reply's photos and videos (9 December 2026; several per reply since schema 26).
  // Admins send each as the raw file (X-File-Name: its name, URI-encoded); the body is
  // read only after the role check. POST adds one after the others; PUT replaces them
  // all with one (the single-file route older clients use). DELETE …/media/:fileId
  // removes one, DELETE …/media all. Everyone who may open the number fetches them when
  // they pick the reply: never cached, never readable by another site, always a
  // download (never run inline). …/media without a file ID is the first.
  app.post('/api/quick-replies/:id/media',adminAccess,mediaBody,async(req,res)=>{
    try{res.status(201).json(await quick.addFile(req.params.id,req.body,req.get('X-File-Name')));}catch(error){quickFailed(res,error,'saved');}
  });
  app.put('/api/quick-replies/:id/media',adminAccess,mediaBody,async(req,res)=>{
    try{res.json(await quick.attach(req.params.id,req.body,req.get('X-File-Name')));}catch(error){quickFailed(res,error,'saved');}
  });
  app.delete('/api/quick-replies/:id/media',adminAccess,async(req,res)=>{
    try{res.json(await quick.detach(req.params.id));}catch(error){quickFailed(res,error,'saved');}
  });
  app.delete('/api/quick-replies/:id/media/:fileId',adminAccess,async(req,res)=>{
    try{res.json(await quick.removeFile(req.params.id,req.params.fileId));}catch(error){quickFailed(res,error,'saved');}
  });
  app.get(['/api/quick-replies/:id/media','/api/quick-replies/:id/media/:fileId'],async(req,res)=>{
    try{
      const file=await quick.media(req.params.id,req.params.fileId);
      if(!file)return res.status(404).json({error:'This quick reply has no photo or video.'});
      res.set({'Content-Type':file.mime,'Content-Length':String(file.size),'Cache-Control':'private, no-store',
        'Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(file.filename),
        'Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff'});
      res.end(file.data);
    }catch(error){quickFailed(res,error,'loaded');}
  });
  // Each person's own unread counts in this number (chat-reads.js): one person opening a
  // chat clears it for them only. A regular user's are limited to their customers, by the
  // number gate (reads and marks) and again here (the counts).
  const reads=chatReads({db:storeDb,session:SESSION,enabled:STORE_MESSAGES,account:()=>access.identity({maxAgeMs:60000}).catch(()=>null)});
  const ownReads=(req,chats)=>req.campaign?Object.fromEntries(Object.entries(chats).filter(([key])=>req.campaign.numbers.has(key))):chats;
  app.get('/api/chat-reads',async(req,res)=>{
    res.set('Cache-Control','no-store');
    try{const answer=await reads.unread(req.userId);res.json({...answer,chats:ownReads(req,answer.chats)});}
    catch{res.status(503).json({error:'Unread counts could not be loaded.'});}
  });
  // Body {chatId, upTo?}: read up to upTo (ms). {chatId}: marked unread again. The Super
  // Admin viewing someone's account (impersonation) changes nothing of theirs.
  for(const [path,change] of [['/api/chat-reads/read',(req)=>reads.read(req.userId,req.body?.chatId,Number(req.body?.upTo))],
    ['/api/chat-reads/unread',(req)=>reads.markUnread(req.userId,req.body?.chatId)]])
    app.post(path,async(req,res)=>{
      if(req.impersonator)return res.sendStatus(204);
      try{await change(req);res.sendStatus(204);}
      catch(error){res.status(error.status||503).json({error:error.status?error.message:'The chat could not be updated.'});}
    });
  // Forward one message of this number to another chat of this number, as WhatsApp's
  // own Forward does (the copy is marked "Forwarded"). Body {session, chatId, messageId}:
  // one destination per request, paced with the other sends. The message ID names the
  // chat it is in, so a regular user is checked against both chats by the number gate.
  const forwardSource=/^(?:true|false)_(?:\d{1,20}@(?:c\.us|lid|s\.whatsapp\.net)|\d{1,24}(?:-\d{1,24})?@g\.us)_[A-Za-z0-9_@.:-]+$/;
  const forwardTarget=/^(?:\d{1,20}@(?:c\.us|lid|s\.whatsapp\.net)|\d{1,24}(?:-\d{1,24})?@g\.us)$/;
  // WAHA's WEBJS engine answers a forward with {sent:true}, not the new message. The copy
  // is then found in the destination chat: the newest message of this number there, sent
  // since the forward began, marked forwarded and not yet anyone's. Forwards to one chat
  // run one at a time (forwardTurn) so two copies are never mistaken for each other.
  // Without this, a forwarded message could not be deleted (it was nobody's).
  // Hardened 18 December 2026, after the real gateway still left forwards without Delete:
  // - The copy's ID may name the chat in its other form (a customer forwarded to by phone
  //   whose chat WhatsApp keeps under a linked ID, or the reverse). The list read is this
  //   chat's own, so any one-to-one ID in it is accepted, not only "true_<chatId>_".
  // - A gateway that refuses the filters, or answers them with nothing, is read without them.
  // - A copy that shows late is still looked for behind the answer (forwardLate), so the
  //   forward is not held up and the copy becomes the sender's when it appears.
  const forwardWaits=[0,500,900],forwardLate=[2000,3000,5000,8000,12000];
  async function forwardedCopy(chatId,since,waits=forwardWaits){
    const path='/api/'+encodeURIComponent(SESSION)+'/chats/'+encodeURIComponent(chatId)+'/messages?downloadMedia=false&limit=';
    const read=async query=>{
      const upstream=await fetch(WAHA+path+query,{headers:wahaHeaders(),redirect:'error',signal:AbortSignal.timeout(8000)});
      if(!upstream.ok){await upstream.body?.cancel();return null;}
      const list=await upstream.json().catch(()=>null);
      return Array.isArray(list)?list:null;
    };
    const at=m=>Number(m?.timestamp)||Number(m?._data?.t)||0;
    for(const [attempt,wait] of waits.entries()){
      if(wait)await new Promise(resolve=>setTimeout(resolve,wait));
      try{
        let list=await read('10&filter.fromMe=true&filter.timestamp.gte='+since);
        if(!list || (!list.length && (attempt || waits!==forwardWaits)))list=await read('20') ?? list;
        if(!list)continue;
        const copies=list.map(m=>({m,id:typeof m?.id==='string'?m.id:m?.id?._serialized}))
          .filter(({m,id})=>validMessageId(id) && m.fromMe!==false && at(m)>=since &&
            m.isForwarded!==false && m._data?.isForwarded!==false && /^true_\d+@(?:c\.us|lid|s\.whatsapp\.net)_/.test(id))
          .sort((a,b)=>at(b.m)-at(a.m));
        for(const copy of copies)if(!await sent.known(copy.id))return {...copy.m,id:copy.id};
      }catch{}
    }
    return null;
  }
  const forwardTurns=new Map();
  function forwardTurn(chatId,work){
    const next=(forwardTurns.get(chatId)??Promise.resolve()).catch(()=>{}).then(work);
    forwardTurns.set(chatId,next);
    next.catch(()=>{}).finally(()=>{if(forwardTurns.get(chatId)===next)forwardTurns.delete(chatId);});
    return next;
  }
  app.post('/api/forwardMessage',async(req,res)=>{
    const {session,chatId,messageId}=req.body || {};
    if(session!==SESSION)return res.status(400).json({error:'Invalid WAHA session'});
    if(typeof chatId!=='string' || !forwardTarget.test(chatId))return res.status(400).json({error:'Choose a chat to forward to.'});
    if(!validMessageId(messageId) || !forwardSource.test(messageId))return res.status(400).json({error:'This message cannot be forwarded.'});
    if(!sendLimit.take(req.userId)){
      res.set('Retry-After',String(sendLimit.retryAfter(req.userId)));
      return res.status(429).json({error:'You are sending messages too quickly. Wait a moment and try again.'});
    }
    const target=chatId.replace(/@s\.whatsapp\.net$/,'@c.us');
    await forwardTurn(target,async()=>{
      // WhatsApp times are whole seconds and may run a little behind this server's clock.
      const since=Math.floor(Date.now()/1000)-20;
      try{
        const upstream=await fetch(WAHA+'/api/forwardMessage',{method:'POST',headers:{...wahaHeaders(),'Content-Type':'application/json'},
          body:JSON.stringify({session:SESSION,chatId:target,messageId}),redirect:'error',signal:AbortSignal.timeout(60000)});
        if(!upstream.ok){
          await upstream.body?.cancel();
          if(upstream.status===401 || upstream.status===403)console.error('WAHA rejected the backend API key (upstream HTTP '+upstream.status+'). Verify WAHA_API_KEY and WAHA_URL in backend/.env.');
          return res.status(502).json({error:upstream.status===404 || upstream.status===422?'WhatsApp could not find this message to forward. It may be too old or deleted.':'WhatsApp could not forward the message. Try again.'});
        }
        let receipt=await upstream.json().catch(()=>null);
        let id=typeof receipt?.id==='string'?receipt.id:receipt?.id?._serialized;
        busy?.attended(target).catch(()=>{});
        // Only a copy that can be deleted is looked for: one-to-one chats, like other sends.
        if(!validMessageId(id) && /^\d+@(c\.us|lid)$/.test(target)){
          const copy=await forwardedCopy(target,since);
          if(copy){receipt=copy;id=copy.id;}
          // Not there yet: looked for behind the answer, and made the sender's when it shows.
          else{
            const userId=req.userId;
            forwardedCopy(target,since,forwardLate).then(async late=>{
              if(!late)return;
              await sent.record(late.id,target,userId);
              chats.sent(target,late);store.saw(target,late);
            }).catch(()=>{});
          }
        }
        try{
          // The copy is the sender's own message: they may delete it like any other they sent.
          if(validMessageId(id) && receipt?.fromMe!==false && /^\d+@(c\.us|lid)$/.test(target))await sent.record(id,target,req.userId);
          if(validMessageId(id)){chats.sent(target,receipt);store.saw(target,receipt);}
          // Some WhatsApp engines confirm a forward without returning the new message: the chat list checks for it.
          else chats.recheck();
        }catch{console.warn('A forwarded message could not be recorded');}
        senderClaim(req.userId,target);
        res.json({id:validMessageId(id)?id:null,chatId:target});
      }catch{res.status(502).json({error:'Could not reach WhatsApp'});}
    });
  });
  // A label or its members changed through Whatix: the CRM board's copy is read again (label-board.js).
  app.use('/api/business-labels',(req,res,next)=>{
    if(req.method!=='GET' && req.method!=='HEAD')res.on('finish',()=>{if(res.statusCode<400)board.stale();});
    next();
  });
  app.use('/api/business-labels',labelDeletionRoutes({base:WAHA,session:SESSION,headers:wahaHeaders,adminAccess,
    personal: req=>roleOf(req.auth.sub)==='user'?{}:myChats.read(req.userId),
    store:records(db,'labels:'+sessionKey),
    visible:(req,id)=>!req.campaign||req.campaign.numbers.has(id.split('@')[0])}));
  // Each add asks WhatsApp whether the number exists; regular users are paced.
  app.post(['/api/business-labels/:id/contacts','/api/business-labels/chat-labels'],(req,res,next)=>{
    if(roleOf(req.auth.sub)!=='user' || labelAddLimit.take(req.userId))return next();
    res.set('Retry-After',String(labelAddLimit.retryAfter(req.userId)));
    res.status(429).json({error:'Too many campaign changes. Wait a moment and try again.'});
  });
  // changed: a confirmed move shows on the CRM board at once, even while WhatsApp's label lists still lag.
  app.use('/api/business-labels',businessLabelRoutes(WAHA,SESSION,wahaHeaders,adminAccess,{idsFor:phone=>[...chats.idsFor(phone),...board.idsOf(phone)],
    changed:(contact,add,remove)=>board.applied(contact,add,remove),archived:(id,flag)=>chats.setArchived(id,flag),archivedNow:id=>chats.archivedNow(id)}));
  app.put('/api/reaction',async(req,res)=>{
    const {messageId,reaction}=req.body || {};
    const chatId=typeof messageId==='string' && /^(?:true|false)_(\d+@(?:c\.us|lid|s\.whatsapp\.net))_/.exec(messageId)?.[1];
    if(!chatId || !validMessageId(messageId) || typeof reaction!=='string' || reaction.length>32)
      return res.status(400).json({error:'Invalid message or reaction'});
    try{
      const response=await fetch(WAHA+'/api/reaction',{method:'PUT',headers:{...wahaHeaders(),'Content-Type':'application/json'},
        body:JSON.stringify({session:SESSION,messageId,reaction}),signal:AbortSignal.timeout(15000)});
      await response.body?.cancel();
      if(!response.ok)return res.status(502).json({error:'WhatsApp declined the reaction'});
      res.sendStatus(204);
    }catch{res.status(502).json({error:'Could not reach WhatsApp'});}
  });
  const broadcasts=await broadcastQueue(records(db,'broadcasts:'+sessionKey),{
    send:async(job,number,body,kind)=>{
      const owner=await accounts.get(job.owner);
      if(!owner || barred(owner) || !opens(owner,SESSION) || (!owner.isAdmin && !await access.allowed(await access.load(job.owner),number)))return {ok:false,error:'Recipient is no longer assigned'};
      const result=await broadcastSender(WAHA,SESSION,wahaHeaders,sent)(job,number,body,kind);
      if(result?.ok)senderClaim(owner.id,number);
      return result;
    },
    canSend:async id=>{const account=await accounts.get(id);return !barred(account) && !!account;},
    dailyLimit:BULK_DAILY_LIMIT
  });
  // Before a bulk send the browser asks which recipients never wrote to this
  // number, to warn about them (recipient-history.js). The chat list is read
  // lazily: it is defined further down.
  const recipientsSeen=recipientHistory({base:WAHA,session:SESSION,headers:wahaHeaders,chats:{get:options=>chats.get(options)}});
  app.post('/api/broadcasts/check',async(req,res)=>{
    const list=req.body?.recipients;
    if(!Array.isArray(list) || !list.length || list.length>BULK_MAX || !list.every(value=>recipientKey(value)))
      return res.status(400).json({error:`Send 1 to ${BULK_MAX} recipients as phone numbers or chat IDs.`});
    res.set('Cache-Control','no-store');
    try{
      const account=await access.identity({maxAgeMs:AVAILABILITY_MAX_AGE_MS});
      if(!account)return res.status(409).json({error:'This WhatsApp number is not connected.'});
      res.json(await recipientsSeen.check([...new Set(list)],account));
    }catch{res.status(502).json({error:'Could not check the recipients right now.'});}
  });
  // A media link is downloaded by the backend (never by WAHA) when the job is accepted.
  app.post('/api/broadcasts',async(req,res,next)=>{
    const failed=await resolveBroadcastMedia(req.body);
    if(failed)return res.status(failed.status).json({error:failed.error});
    next();
  });
  app.use('/api/broadcasts',broadcasts.router);
  const calls=createCalls(WAHA,SESSION,wahaHeaders);
  app.post('/api/calls/decline',adminAccess,calls.decline);
  // The signed-in browser reports that a staff member opened a chat, so its
  // pending holding reply is cancelled. Unread counts are not affected.
  app.post('/api/chats/attended',async(req,res)=>{
    const chatId=req.body?.chatId;
    if(typeof chatId!=='string' || !/^\d{1,20}(?:@(?:c\.us|lid|s\.whatsapp\.net))?$/.test(chatId))return res.status(400).json({error:'Expected a direct chat ID'});
    await busy?.attended(chatId);
    res.status(204).end();
  });
  app.post('/api/messages/deletion-state',async(req,res)=>{
    const ids=req.body?.ids;
    if(!Array.isArray(ids)||ids.length>100||!ids.every(validMessageId))return res.status(400).json({error:'Expected up to 100 WAHA message IDs'});
    try{res.json({messages:await sent.states([...new Set(ids)],req.userId)});}
    catch{res.status(503).json({error:'Message state unavailable'});}
  });
  app.delete('/api/messages/:id',async(req,res)=>{
    const {id}=req.params, scope=req.body?.scope;
    if(!validMessageId(id)||!['me','everyone'].includes(scope))return res.status(400).json({error:'Invalid message ID or deletion scope'});
    try{
      const {status,...body}=await sent.remove(id,req.userId,scope,async(chatId,messageId)=>{
        const path='/api/'+encodeURIComponent(SESSION)+'/chats/'+encodeURIComponent(chatId)+'/messages/'+encodeURIComponent(messageId);
        try{
          const upstream=await fetch(WAHA+path,{method:'DELETE',headers:wahaHeaders(),redirect:'error',signal:AbortSignal.timeout(15000)});
          if(!upstream.ok){
            await upstream.body?.cancel();
            return {status:upstream.status>=500 || [401,403].includes(upstream.status)?502:409,error:'WAHA declined the revocation request'};
          }
          const reply=await upstream.text();
          if(reply && upstream.headers.get('content-type')?.includes('application/json')){
            const result=JSON.parse(reply);
            if(result===false || result?.success===false)return {status:409,error:'WAHA declined the revocation request'};
          }
        }catch{return {status:502,error:'Could not confirm acceptance by WAHA'};}
      });
      res.status(status).json(body);
    }catch{res.status(503).json({error:'Could not save message state'});}
  });
  // The chat list (chat-list.js): one copy per number shared by every admin,
  // kept in memory and current. With `limit`, one page of it, newest first,
  // continuing from `offset` (the `next` of the previous page): the chat tab
  // shows the first page at once and loads the rest as the admin scrolls or the
  // browser is idle. Without it, the whole list (the contact popups).
  // A linked ID's phone, for the chat list and the CRM board: WAHA's lookup, else the
  // phone carried by that chat's own messages (offline-requirements.js linkedPhone).
  // Looked up once: a phone learnt for a linked ID is kept in the database
  // (message-store.js) and answered from there after a restart, without asking WAHA.
  const store=messageStore({db:storeDb,session:SESSION,enabled:STORE_MESSAGES,account:()=>access.identity({maxAgeMs:60000}).catch(()=>null)});
  // Messages that came while nobody was listening are read back when the socket opens.
  const catchup=LISTEN_ALWAYS?messageCatchup({base:WAHA,session:SESSION,headers:wahaHeaders,store,account:()=>access.identity({maxAgeMs:60000}).catch(()=>null),
    onIncoming:chatId=>primeAssign(chatId)}):null;
  const lidPhoneOf=async id=>{
    const lid=/^(\d+)@lid$/.exec(id)?.[1];
    const kept=lid?await store.phoneOfLid(lid).catch(()=>null):null;
    if(kept)return Number(kept);
    const phone=await linkedPhone(id,WAHA,SESSION,wahaHeaders,await access.identity({maxAgeMs:60000}).catch(()=>null));
    if(lid && phone)store.learnLid(lid,phone).catch(()=>{});
    return phone;
  };
  const chats=chatList({base:WAHA,session:SESSION,headers:wahaHeaders,lidPhone:lidPhoneOf});
  // A customer who writes to this number while nobody on it holds them is given to
  // the realm's prime manager (prime-managers.js), when this number is allotted to
  // them. Live messages and those read back by the catch-up both come here. A chat
  // already decided is not looked at again until an assignment or account changes.
  const primeChecked=new Map();
  async function primeAssign(chatId){
    if(typeof chatId!=='string' || !/^[1-9]\d{5,19}@(c\.us|s\.whatsapp\.net|lid)$/.test(chatId))return;
    const mark=campaignStoreDb.version()+'|'+accounts.version();
    if(primeChecked.get(chatId)===mark)return;
    primeChecked.delete(chatId);primeChecked.set(chatId,mark);
    if(primeChecked.size>5000)primeChecked.delete(primeChecked.keys().next().value);
    try{
      const prime=await primes.current(realms.of(SESSION),SESSION);
      const account=prime && (await accounts.list()).find(row=>row.id===prime.id);
      if(!account || barred(account) || !opens(account,SESSION))return;
      const phone=chatId.endsWith('@lid')?await lidPhoneOf(chatId):Number(chatId.split('@')[0]);
      const line=phone && await access.identity({maxAgeMs:60000}).catch(()=>null);
      if(!line)return primeChecked.delete(chatId);
      await campaignStoreDb.claimIfFree(SESSION,String(line),Number(phone),prime.id);
    }catch{primeChecked.delete(chatId);}
  }
  // A manager who messages a customer nobody on this number holds takes that customer
  // (18 December 2026): the Super Admin's admins at home, an Outsider's Managers in theirs.
  // Never the head of the realm (the Super Admin, an Outsider), whose messages leave the
  // customer unassigned, and never a regular user, who can only message their own
  // customers. Called after WhatsApp accepted a send (a direct send, a forward, a bulk
  // message), never before, and never awaited by the send: a failure here changes nothing
  // for the message. Checked and assigned in one transaction (claimIfFree), so a customer
  // somebody holds is never taken. A chat already decided is not looked at again until an
  // assignment or account changes.
  const senderChecked=new Map();
  async function senderClaim(userId,chatId){
    const id=typeof chatId==='string' && /^\d+$/.test(chatId)?chatId+'@c.us':chatId;
    if(typeof id!=='string' || !/^[1-9]\d{5,19}@(c\.us|s\.whatsapp\.net|lid)$/.test(id))return;
    const mark=()=>campaignStoreDb.version()+'|'+accounts.version();
    if(senderChecked.get(id)===mark())return;
    try{
      const account=(await accounts.list()).find(row=>row.id===userId);
      if(!account || !account.isAdmin || account.username===USERNAME || account.realm===account.id || barred(account) || !opens(account,SESSION))return;
      const phone=id.endsWith('@lid')?await lidPhoneOf(id):Number(id.split('@')[0]);
      const line=phone && await access.identity({maxAgeMs:60000}).catch(()=>null);
      if(!line)return;
      await campaignStoreDb.claimIfFree(SESSION,String(line),Number(phone),account.id,account.id);
      // Somebody holds the customer now, the sender or whoever had them already.
      senderChecked.delete(id);senderChecked.set(id,mark());
      if(senderChecked.size>5000)senderChecked.delete(senderChecked.keys().next().value);
    }catch{ /* the message was sent; the customer stays as they were */ }
  }
  app.get('/api/chat-list',adminAccess,async(req,res)=>{
    res.set('Cache-Control','no-store');
    const paged=req.query.limit!==undefined;
    const limit=Number(req.query.limit),offset=Number(req.query.offset ?? 0);
    if(paged && !(Number.isInteger(limit) && limit>=1 && limit<=50 && Number.isInteger(offset) && offset>=0 && offset<=10000))
      return res.status(400).json({error:'Expected limit 1 to 50 and offset 0 to 10000.'});
    try{
      // The list belongs to the phone this session is paired to right now. It is
      // checked again after reading: a session re-paired meanwhile is refused
      // rather than answered with chats that may come from two accounts.
      const account=await access.identity({maxAgeMs:AVAILABILITY_MAX_AGE_MS});
      if(!account)return res.status(409).json({error:'This WhatsApp number is not connected.'});
      const phones=req.query.phones==='1';
      const answer=paged?await chats.page({offset,limit,phones,account})
        :await chats.get({stale:req.query.stale==='1',phones,account});
      if(await access.identity()!==account){
        chats.reset();
        return res.status(409).json({error:'This WhatsApp number changed. Try again.'});
      }
      res.json(answer);
    }catch{res.status(502).json({error:'The WhatsApp chat list could not be loaded.'});}
  });
  // The number's groups (chat-list.js groups), for the Forward dialog: admins only, like
  // the groups themselves. From the shared copy: no WAHA request once it is built.
  app.get('/api/chat-groups',adminAccess,async(_req,res)=>{
    res.set('Cache-Control','no-store');
    try{
      const account=await access.identity({maxAgeMs:AVAILABILITY_MAX_AGE_MS});
      if(!account)return res.status(409).json({error:'This WhatsApp number is not connected.'});
      const groups=await chats.groups({account});
      if(await access.identity()!==account)return res.status(409).json({error:'This WhatsApp number changed. Try again.'});
      res.json({groups});
    }catch{res.status(502).json({error:'The WhatsApp groups could not be loaded.'});}
  });
  // The chat IDs one customer's messages may be under on this number, from what
  // the chat list already knows (no WAHA request): the pop-up chat windows read
  // the conversation under each. Admins only; a regular user's chats are always
  // addressed by phone.
  app.get('/api/chat-ids/:phone',adminAccess,(req,res)=>{
    const phone=req.params.phone;
    if(!/^[1-9]\d{5,19}$/.test(phone))return res.status(400).json({error:'Expected a phone number with country code'});
    res.set('Cache-Control','no-store').json({ids:chats.idsFor(phone)});
  });
  // Why a card says "WhatsApp ID": what is known about one linked ID, step by step, in
  // the order the app tries (admin roles, per inbox). Read-only; no message text is
  // returned, only whether the chat's newest messages carry the customer's phone.
  const lidChecks=windowLimiter({limit:30,windowMs:60_000});
  app.get('/api/linked-id/:lid',adminAccess,async(req,res)=>{
    res.set('Cache-Control','no-store');
    const lid=req.params.lid;
    if(!/^\d{5,20}$/.test(lid))return res.status(400).json({error:'Send the digits of a WhatsApp ID.'});
    if(!lidChecks.take(req.userId))return res.status(429).json({error:'Too many checks. Wait a moment and try again.'});
    const waha=async path=>{
      try{
        const response=await fetch(WAHA+'/api/'+encodeURIComponent(SESSION)+path,{headers:wahaHeaders(),redirect:'error',signal:AbortSignal.timeout(8000)});
        const body=await response.json().catch(()=>null);
        return {status:response.status,body};
      }catch{return {status:0,body:null};}
    };
    const digits=value=>/^([1-9]\d{5,14})(?::\d+)?@(?:c\.us|s\.whatsapp\.net)$/.exec(typeof value==='string'?value:'')?.[1]??null;
    const own=await access.identity({maxAgeMs:60000}).catch(()=>null);
    const [lookup,count,messages,labels]=await Promise.all([waha('/lids/'+lid),waha('/lids/count'),
      waha('/chats/'+lid+'%40lid/messages?limit=5&downloadMedia=false'),waha('/labels/chats/'+lid+'%40lid')]);
    const rows=Array.isArray(messages.body)?messages.body:[];
    const fromMessages=rows.map(peerPhone).find(phone=>phone && String(phone)!==String(own))??null;
    const report={lid,
      saved:await store.phoneOfLid(lid).catch(()=>null),
      chatList:chats.phoneOfLid(lid),
      wahaLookup:{status:lookup.status,phone:digits(lookup.body?.pn)},
      wahaKnownPairings:typeof count.body?.count==='number'?count.body.count:null,
      chat:{status:messages.status,messagesRead:rows.length,newestAt:rows.map(row=>Number(row?.timestamp)||0).reduce((a,b)=>Math.max(a,b),0)||null,
        phoneInMessages:fromMessages?String(fromMessages):null},
      labels:Array.isArray(labels.body)?labels.body.map(label=>String(label?.name??label?.id)).slice(0,20):null};
    report.phone=report.saved || report.chatList || report.wahaLookup.phone || report.chat.phoneInMessages || null;
    report.reason=report.phone?'The number is known.'
      :lookup.status===0?'WAHA could not be reached.'
      :!rows.length?'WhatsApp has no number for this ID, and the chat under it holds no messages to read one from (a labelled chat with no conversation, or a second, empty chat of a customer who also has a chat under their number).'
      :'WhatsApp has no number for this ID, and its newest messages do not carry one (the customer reached this number with their phone hidden).';
    res.json(report);
  });
  // How Whatix's own copy of this number's messages and contacts is doing (message-store.js).
  app.get('/api/message-store',adminAccess,async(_req,res)=>{
    try{res.set('Cache-Control','no-store').json({...await store.status(),catchup:catchup?.status()??null});}
    catch{res.status(503).json({error:'The message store is unavailable.'});}
  });
  // The CRM board's Labels view (label-board.js): this number's WhatsApp Business
  // labels with the customers carrying each, from one copy shared by everyone.
  const board=labelBoard({
    read:async path=>{
      const response=await fetch(WAHA+'/api/'+encodeURIComponent(SESSION)+path,{headers:wahaHeaders(),redirect:'error',signal:AbortSignal.timeout(15000)});
      if(!response.ok){await response.body?.cancel();throw Error('WAHA label read failed');}
      return response.json();
    },
    knownPhone:lid=>chats.phoneOfLid(lid) || store.peekLid(lid),
    onLearn:(lid,phone)=>{store.learnLid(lid,phone).catch(()=>{});},
    lidPhone:lid=>lidPhoneOf(lid+'@lid')});
  // A customer's chats on this number: their phone chat and every linked-ID chat known to
  // be them, whether the chat list or the board's lookups learnt it. Their last activity
  // is the newest of these, and their newest chat the one shown for them. Memory only.
  const customerChats=phone=>[...new Set([...chats.idsFor(String(phone)),...board.idsOf(phone)])];
  const lastActiveOf=phone=>{
    let newest=null;
    for(const id of customerChats(phone)){const at=chats.lastActiveChat(id);if(at && (!newest || at>newest))newest=at;}
    return newest;
  };
  const newestChatOf=phone=>{
    let best=null,when=-Infinity;
    for(const id of customerChats(phone)){const at=chats.lastActiveChat(id)??-1;if(at>when){best=id;when=at;}}
    return best;
  };
  app.get('/api/label-board',async(req,res)=>{
    res.set('Cache-Control','no-store');
    try{
      // As for the chat list: the answer belongs to the phone paired right now.
      const account=await access.identity({maxAgeMs:AVAILABILITY_MAX_AGE_MS});
      if(!account)return res.status(409).json({error:'This WhatsApp number is not connected.'});
      const copy=await board.get(account);
      // Last chat activity comes from the shared chat list. If nobody has opened it
      // since the server started, its read is started now and waited for 600 ms at
      // most: the answer then says `activityPending` and the browser asks again
      // within seconds, instead of this request (and the board) waiting for it.
      if(!chats.has(account)){
        const listed=chats.get({stale:true,account}).catch(()=>null);
        await Promise.race([listed,new Promise(done=>setTimeout(done,600).unref?.())]);
      }
      if(await access.identity()!==account){
        board.reset();
        return res.status(409).json({error:'This WhatsApp number changed. Try again.'});
      }
      // A regular user (req.campaign, set by the campaign gate) sees their own labels and customers.
      // Whose activity besides the label members: the customers assigned on this number
      // (a regular user's own; for an admin, everyone's), so a client with no label has it too.
      const clients=req.campaign?[...req.campaign.numbers]
        :(await campaignStoreDb.contacts(SESSION,account).catch(()=>[])).map(row=>String(row.phoneNumber));
      const view=boardView(copy,req.campaign,{clients,version:chats.version(),seen:{phone:lastActiveOf,chat:id=>chats.lastActiveChat(id)}});
      res.json(chats.has(account)?view:{...view,stamp:view.stamp+'|pending',activityPending:true});
    }catch{res.status(502).json({error:'The WhatsApp labels could not be loaded.'});}
  });
  // The Chat tab's campaign filter (8 December 2026): one label's chats, newest activity
  // first, a page at a time, from the CRM board's shared copy (members already resolved,
  // label-board.js) and the shared chat list (rows and times): WhatsApp is not asked.
  // Before, the browser read the label's whole chat list from WhatsApp and looked up each
  // linked ID itself, a minute or more for a large label, before showing anything.
  // - ?offset=&limit= (1-50, default 20): {members, chats, recent, phones, total, next,
  //   activityPending}. members: this page's customer keys (phone digits, or "<lid>@lid"
  //   when not resolved); chats: their chat-list rows (a member without one is listed
  //   without a preview). next: where the next page starts, or null.
  // - ?all=1: {members, total}: every member key, for the campaign composer and its
  //   check just before a bulk send (one source for both).
  // A regular user (req.campaign) gets only labels they may use and only their own customers.
  app.get('/api/label-chats/:label',async(req,res)=>{
    res.set('Cache-Control','no-store');
    const id=req.params.label,all=req.query.all==='1';
    const limit=Number(req.query.limit??20),offset=Number(req.query.offset??0);
    if(!/^[A-Za-z0-9_-]{1,100}$/.test(id) || (!all && !(Number.isInteger(limit) && limit>=1 && limit<=50 && Number.isInteger(offset) && offset>=0 && offset<=100000)))
      return res.status(400).json({error:'Expected a campaign, limit 1 to 50 and offset 0 or more.'});
    try{
      const account=await access.identity({maxAgeMs:AVAILABILITY_MAX_AGE_MS});
      if(!account)return res.status(409).json({error:'This WhatsApp number is not connected.'});
      const copy=await board.get(account);
      // The order needs each chat's last activity: as for the board, the chat list is
      // started if it is not in memory and waited for 600 ms at most (activityPending).
      if(!all && !chats.has(account))await Promise.race([chats.get({stale:true,account}).catch(()=>null),new Promise(done=>setTimeout(done,600).unref?.())]);
      if(await access.identity()!==account){
        board.reset();
        return res.status(409).json({error:'This WhatsApp number changed. Try again.'});
      }
      const label=boardView(copy,req.campaign).labels.find(item=>item.id===id);
      if(!label)return res.status(404).json({error:'This campaign is no longer available.'});
      if(label.failed)return res.status(502).json({error:'The campaign’s chats could not be read from WhatsApp just now. Try again.'});
      const keyOf=member=>member.phone||member.lid+'@lid';
      if(all)return res.json({members:label.members.map(keyOf).sort(),total:label.total});
      const chatOf=member=>member.phone?newestChatOf(member.phone):member.lid+'@lid';
      const timed=label.members.map(member=>({member,at:(member.phone?lastActiveOf(member.phone):chats.lastActiveChat(member.lid+'@lid'))||0}));
      // Newest first; with no time known (yet), customers with a known phone before linked IDs.
      timed.sort((a,b)=>b.at-a.at || (!a.member.phone-!b.member.phone) || keyOf(a.member).localeCompare(keyOf(b.member)));
      const page=timed.slice(offset,offset+limit).map(item=>item.member);
      const ids=page.map(chatOf);
      const rows=chats.rowsOf(ids.filter(Boolean),account);
      // Which phone each linked-ID chat listed here is (the browser files the row under it).
      page.forEach((member,index)=>{const lid=/^(\d+)@lid$/.exec(ids[index]??'')?.[1];if(lid && member.phone)rows.phones[lid]=member.phone;});
      res.json({members:page.map(keyOf),...rows,total:label.total,count:timed.length,next:offset+limit<timed.length?offset+limit:null,
        ...(chats.has(account)?{}:{activityPending:true})});
    }catch{res.status(502).json({error:'The campaign’s chats could not be loaded.'});}
  });
  // The Chat tab's "Archive" filter (18 December 2026): the customers whose chat WhatsApp keeps
  // under Archived, newest activity first, paged and answered in the shape of /api/label-chats
  // so the browser lists them the same way. Read from the shared chat list in memory, which
  // carries WhatsApp's own flag for each chat (chat-list.js `archived`): WhatsApp is not asked.
  // - A chat archived on the phone shows at the list's next check (within about a minute), or
  //   at once when WAHA sends its `chat.archive` event; one archived here (the Needy label) at once.
  // - Direct chats only. A regular user (req.campaign) gets only their own customers.
  // - ?all=1: {members, total}: every archived customer's key, so the browser can leave them
  //   out of the normal chat list (they show only under the Archive filter).
  app.get('/api/archived-chats',async(req,res)=>{
    res.set('Cache-Control','no-store');
    const all=req.query.all==='1';
    const limit=Number(req.query.limit??20),offset=Number(req.query.offset??0);
    if(!all && !(Number.isInteger(limit) && limit>=1 && limit<=50 && Number.isInteger(offset) && offset>=0 && offset<=100000))
      return res.status(400).json({error:'Expected limit 1 to 50 and offset 0 or more.'});
    try{
      const account=await access.identity({maxAgeMs:AVAILABILITY_MAX_AGE_MS});
      if(!account)return res.status(409).json({error:'This WhatsApp number is not connected.'});
      // As for a campaign: the chat list is started if it is not in memory, and waited for briefly.
      if(!chats.has(account))await Promise.race([chats.get({stale:true,account}).catch(()=>null),new Promise(done=>setTimeout(done,600).unref?.())]);
      if(await access.identity()!==account)return res.status(409).json({error:'This WhatsApp number changed. Try again.'});
      // One entry per customer: a linked-ID chat is filed under its phone when that is known.
      const seen=new Set(),members=[];
      for(const {id} of chats.archived(account)){
        const [digits,kind]=id.split('@');
        const phone=kind==='lid'?(chats.phoneOfLid(digits) || board.phoneOf(digits)):digits;
        const key=phone?String(phone):digits+'@lid';
        if(seen.has(key))continue;
        seen.add(key);
        if(req.campaign && !(phone && req.campaign.numbers.has(String(phone))))continue;
        members.push({key,id,phone:phone?String(phone):null});
      }
      if(all)return res.json({members:members.map(member=>member.key),total:members.length,...(chats.has(account)?{}:{activityPending:true})});
      const page=members.slice(offset,offset+limit);
      const rows=chats.rowsOf(page.map(member=>member.id),account);
      for(const member of page){const lid=/^(\d+)@lid$/.exec(member.id)?.[1];if(lid && member.phone)rows.phones[lid]=member.phone;}
      res.json({members:page.map(member=>member.key),...rows,total:members.length,count:members.length,next:offset+limit<members.length?offset+limit:null,
        ...(chats.has(account)?{}:{activityPending:true})});
    }catch{res.status(502).json({error:'The archived chats could not be loaded.'});}
  });
  app.get('/api/contacts/name',async(req,res)=>{
    const {contactId}=req.query;
    if(typeof contactId!=='string' || !/^\d{1,20}@(c\.us|lid)$/.test(contactId))
      return res.status(400).json({error:'Expected a direct WhatsApp chat ID'});
    res.set('Cache-Control','no-store');
    try{
      const query=new URLSearchParams({contactId,session:SESSION});
      const upstream=await fetch(WAHA+'/api/contacts?'+query,{headers:wahaHeaders(),redirect:'error',signal:AbortSignal.timeout(8000)});
      if(upstream.status===404)return res.json({name:null});
      if(!upstream.ok)return res.status(502).json({error:'Contact lookup failed'});
      const contact=await upstream.json();
      const name=[contact?.name,contact?.pushname,contact?.pushName,contact?.shortName]
        .find(value=>typeof value==='string' && value.trim() && !/^\+?[\d\s().-]+(?:@(c\.us|lid|s\.whatsapp\.net))?$/.test(value.trim()));
      res.json({name:name?.trim() || null});
    }catch{return res.status(502).json({error:'Contact lookup unavailable'});}
  });
  // One contact's photo address from WAHA, or null when there is none to show.
  async function photoLookup(chatId){
    const query=new URLSearchParams({contactId:chatId,session:SESSION});
    const upstream=await fetch(WAHA+'/api/contacts/profile-picture?'+query,{
      headers:wahaHeaders(),redirect:'error',signal:AbortSignal.timeout(15000)
    });
    if(!upstream.ok){
      await upstream.body?.cancel();
      if(upstream.status===404)return null;
      throw Object.assign(Error('WAHA profile picture lookup failed'),{refused:true});
    }
    const {profilePictureURL}=await upstream.json();
    if(!profilePictureURL)return null;
    const url=new URL(profilePictureURL);
    if(url.protocol!=='https:' || url.username || url.password)throw Error('Invalid photo URL');
    return url.href;
  }
  const photos=profilePhotos({lookup:photoLookup});
  app.get('/api/contacts/profile-picture',async(req,res)=>{
    const {contactId}=req.query;
    if(typeof contactId!=='string' || !/^\+?\d{1,20}$|^\d{1,20}@(c\.us|s\.whatsapp\.net|lid)$/.test(contactId)){
      return res.status(400).json({error:'Enter a phone number with country code or a direct WhatsApp chat ID'});
    }
    const chatId=contactId.includes('@') ? contactId.replace(/@s\.whatsapp\.net$/,'@c.us') : contactId.replace(/^\+/,'')+'@c.us';
    try{
      // Remembered per contact for a few minutes (profile-photos.js), for the
      // phone this session is paired to now. A number that is not paired is
      // asked directly and nothing is kept.
      const account=await access.identity({maxAgeMs:AVAILABILITY_MAX_AGE_MS});
      res.json({profilePictureURL:account?await photos.get(chatId,account):await photoLookup(chatId)});
    }catch(error){return res.status(502).json({error:error?.refused?'WAHA profile picture lookup failed':'WAHA profile picture unavailable'});}
  });
  app.use('/api',async(req,res,next)=>{
    if(req.path==='/incoming-text') return next();
    const pathname='/api'+req.path;
    if(!allowedWaha(req.method,pathname,roleOf(req.auth.sub))) return res.status(404).json({error:'Unsupported route'});
    if(sendRoutes.has(req.path.slice(1)) && (typeof req.body?.session!=='string' || req.body.session!==SESSION)) return res.status(400).json({error:'Invalid WAHA session'});
    if(req.query.session!==undefined && req.query.session!==SESSION)return res.status(400).json({error:'Invalid WAHA session'});
    const destination=WAHA+pathname+(req.url.includes('?')?'?'+req.url.split('?').slice(1).join('?'):'');
    let payload;
    if(req.method==='POST'){
      const route=req.path.slice(1);
      // Direct sends are paced per person; bulk sending goes through broadcasts.
      if(route!=='sendSeen' && !sendLimit.take(req.userId)){
        res.set('Retry-After',String(sendLimit.retryAfter(req.userId)));
        return res.status(429).json({error:'You are sending messages too quickly. Wait a moment, or use a broadcast for many recipients.'});
      }
      const shaped=await wahaSendBody(route,req.body,{session:SESSION,restricted:roleOf(req.auth.sub)==='user',
        sameChat:async(lid,chatId)=>String(await senderPhone(lid,WAHA,SESSION,wahaHeaders))===chatId.split('@')[0]});
      if(shaped.error)return res.status(shaped.status).json({error:shaped.error});
      payload=shaped.body;
    }
    try {
      const isFile=pathname.startsWith('/api/files/');
      const headers=wahaHeaders();
      if(req.method==='POST') headers['Content-Type']='application/json';
      if(isFile) {
        headers['Accept-Encoding']='identity';
        if(req.headers.range) headers.Range=req.headers.range;
      }
      const upstream=await fetch(destination,{method:req.method,headers,body:payload===undefined?undefined:JSON.stringify(payload),redirect:'error',signal:AbortSignal.timeout(120000)});
      if(upstream.status===401 || upstream.status===403) {
        // The app's JWT was already validated. This status comes from WAHA, not the login session.
        await upstream.body?.cancel();
        // The setup detail goes to the server log only, not to whoever is signed in.
        console.error('WAHA rejected the backend API key (upstream HTTP '+upstream.status+'). Verify WAHA_API_KEY and WAHA_URL in backend/.env.');
        return res.status(502).json({error:'The WhatsApp service is not available right now. Try again in a moment, or contact your administrator.'});
      }
      res.status(upstream.status);
      for(const k of ['content-type']) if(upstream.headers.get(k)) res.setHeader(k,upstream.headers.get(k));
      // A staff send (or read receipt) to a chat means it is being attended.
      if(req.method==='POST' && sendRoutes.has(req.path.slice(1)) && upstream.ok)busy?.attended(req.body.chatId).catch(()=>{});
      if(req.method==='POST' && sendRoutes.has(req.path.slice(1)) && req.path!=='/sendSeen' && upstream.ok){
        const bytes=Buffer.from(await upstream.arrayBuffer());
        try{
          const receipt=JSON.parse(bytes.toString('utf8'));
          const id=typeof receipt?.id==='string'?receipt.id:receipt?.id?._serialized;
          const chatId=req.body.chatId;
          if(validMessageId(id) && receipt?.fromMe!==false && typeof chatId==='string' && /^\d+@(c\.us|lid|s\.whatsapp\.net)$/.test(chatId)){
            await sent.record(id,chatId,req.userId);
          }
          // The chat moves to the top of the shared chat list for every admin.
          if(typeof chatId==='string' && receipt && typeof receipt==='object'){chats.sent(chatId,receipt);store.saw(chatId,receipt);}
        }catch{console.warn('Sent message ownership could not be recorded');}
        // A manager's message to a customer nobody holds makes that customer theirs.
        senderClaim(req.userId,req.body.chatId);
        // Preserve the successful send response even if deletion metadata is unavailable.
        return res.end(bytes);
      }
      if(isFile) {
        res.setHeader('Content-Security-Policy',"sandbox; default-src 'none'");
        res.setHeader('X-Content-Type-Options','nosniff');
        let mime=(upstream.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
        if(mime==='application/mp4' && /\.mp4$/i.test(pathname)) {
          mime='video/mp4';
          res.setHeader('Content-Type',mime);
        }
        if((mime==='application/ogg'||mime==='application/octet-stream') && /\.(ogg|opus|oga)$/i.test(pathname)){
          mime='audio/ogg';
          res.setHeader('Content-Type',mime);
        }
        if(!upstream.headers.has('content-encoding') || upstream.headers.get('content-encoding')==='identity') {
          for(const name of ['accept-ranges','content-range','content-length']) {
            if(upstream.headers.has(name)) res.setHeader(name,upstream.headers.get(name));
          }
        }
        res.setHeader('Content-Disposition',/^(image\/(png|jpeg|webp|gif)|video\/(mp4|webm|quicktime)|audio\/(ogg|opus|webm|mp4|mpeg|aac|wav))$/.test(mime)?'inline':'attachment');
      }
      if(!upstream.body) return res.end();
      const {Readable}=await import('node:stream');
      Readable.fromWeb(upstream.body).on('error',()=>res.destroy()).pipe(res);
    }catch(err){if(!res.headersSent)res.status(502).json({error:'WAHA upstream unavailable'});}
  });
  // Live WAHA websocket is server-side only. Access cookie cannot be read by JavaScript.
  function incomingText(event,includeGroups){
    const msg=event?.payload;
    if(event?.session!==SESSION||event.event!=='message'||!msg||msg.fromMe||typeof msg.from!=='string')return null;
    const group=/^\d+(?:-\d+)?@g\.us$/.test(msg.from);
    if(!(group && includeGroups) && !/@(?:c\.us|s\.whatsapp\.net|lid)$/.test(msg.from))return null;
    const id=typeof msg.id==='string'?msg.id:msg.id?._serialized||event.id;if(typeof id!=='string')return null;
    const media=msg.media||{};const mime=String(media.mimetype||msg._data?.mimetype||'').toLowerCase();const hint=msg._data?.type||msg.type;
    const voice=hint==='ptt'||hint==='audio'||mime.startsWith('audio/');
    const hasMedia=msg.hasMedia||msg.media||voice;
    if(!hasMedia&&!String(msg.body||'').trim())return null;
    const kind=voice?'voice':mime.startsWith('image/')||hint==='image'?'image':mime.startsWith('video/')||hint==='video'?'video':'document';
    let src; if(typeof media.url==='string'){try{const url=new URL(media.url,'http://localhost');if(url.pathname.startsWith('/api/files/'))src=prefix+url.pathname+url.search;}catch{}}
    const data=msg._data;
    const content=data?.message || data?.Message;
    const mentions=group?[msg.mentions,msg.mentionedIds,data?.mentionedJidList,data?.mentionedIds,
      ...Object.values(content || {}).map(part=>part?.contextInfo?.mentionedJid)]
      .filter(Array.isArray).flat().map(value=>typeof value==='string'?value:value?._serialized ||
        (value?.user && value.server ? value.user+'@'+value.server : ''))
      .filter(id=>/^\d+(?::\d+)?@(lid|c\.us|s\.whatsapp\.net)$/.test(id)):[];
    const author=group?{
      mentions,
      participant:msg.participant || msg.author || msg._data?.author || msg._data?.key?.participant || msg._data?.Info?.Sender,
      participantAlt:msg.participantAlt || msg._data?.key?.participantAlt || msg._data?.Info?.SenderAlt,
      participantName:msg._data?.notifyName || msg._data?.pushName || msg._data?.Info?.PushName
    }:{};
    return {id:'incoming:'+id,sender:msg.from,...author,text:voice?'':msg.body||'',...(hasMedia?{kind,src,filename:media.filename||msg._data?.filename||(voice?'Voice note':'Attachment')}:{}),quotedId:slimReplyTo(msg.replyTo)?.id||msg._data?.quotedStanzaID,quoteText:slimReplyTo(msg.replyTo)?.body,timestamp:Number(msg.timestamp)*1000||Number(msg._data?.t)*1000||Number(event.timestamp)||Date.now()};
  }
  // One WAHA socket for this inbox, shared by all its open streams (upstream-hub.js).
  // Bookkeeping that is the same for every viewer runs once per event here.
  const upstream=upstreamHub({
    url:()=>{
      const url=new URL(WAHA.replace(/^http/,'ws')+'/ws');url.searchParams.set('session',SESSION);url.searchParams.append('events','message');url.searchParams.append('events','message.ack');
      // WAHA supports API key in websocket query; never expose this URL to browser.
      for(const event of callEvents)url.searchParams.append('events',event);
      url.searchParams.append('events','message.reaction');
      url.searchParams.append('events','session.status');
      // A chat moved into or out of WhatsApp's Archived chats (the Chat tab's Archive filter).
      url.searchParams.append('events','chat.archive');
      url.searchParams.set('x-api-key',process.env.WAHA_API_KEY);
      return url;
    },
    onEvent:event=>{
      if(event?.session===SESSION && event.event==='session.status'){
        // The chat list is checked again before it is trusted; a different phone
        // on this session is noticed by its account check and starts from nothing.
        phones.invalidate(SESSION);identityAnswer=null;directory.invalidate?.();chats.recheck();photos.reset();board.stale();
      }
      if(event?.session===SESSION && event.event==='chat.archive')chats.observe(event);
      // Messages and receipts update the shared chat list in place (chat-list.js).
      if(event?.session===SESSION && (event.event==='message' || event.event==='message.ack')){
        chats.observe(event);
        // Whatix's own copy (message-store.js): queued in memory, written in the background.
        store.observe(event);
        if(event.event==='message' && event.payload && !event.payload.fromMe)primeAssign(event.payload.from);
      }
      // Call state is shared server-side (admins subscribe to it), so it is
      // recorded before any stream's own visibility filter.
      calls.observe(event);
    },
    // While the socket is closed, messages are not seen: the chat list knows to check.
    onState:open=>{chats.watch(open);catchup?.state(open);}
  });
  // Always listening: a subscriber of the server's own keeps the socket open (and
  // reconnecting) when no browser has this number open, e.g. overnight.
  if(LISTEN_ALWAYS)upstream.subscribe({event(){},ready(){},lost(){}});
  app.get('/api/incoming-text',(req,res)=>{
    res.setHeader('Content-Type','text/event-stream');res.setHeader('Cache-Control','no-cache, no-transform');res.setHeader('Connection','keep-alive');res.setHeader('X-Accel-Buffering','no');res.flushHeaders();res.write('retry: 3000\n\n');
    // Waiting-client notifications, limited to chats this user can see: admins
    // and the super user see all, regular users only their assigned numbers.
    const viewer=sessions.get(req.auth.sub);
    const member={username:req.username,isAdmin:!!viewer?.isAdmin || req.auth.sub===USERNAME};
    const unsubscribeCalls=member.isAdmin ? calls.subscribe((name,data)=>{
      if(!res.destroyed)res.write('event: '+name+'\ndata: '+JSON.stringify(data)+'\n\n');
    }) : null;
    res.write('event: client.waiting.snapshot\ndata: '+JSON.stringify(alerts.list().filter(alert=>member.isAdmin || req.campaign?.numbers.has(String(alert.openKey))))+'\n\n');
    const unsubscribeAlerts=alerts.subscribe(async(name,data)=>{
      if(!member.isAdmin){try{if(!await access.allowed(await access.load(req.userId),data.chatId||data.openKey||data.id))return;}catch{return;}}
      if(res.destroyed || res.writableEnded)return;
      res.write('event: '+name+'\ndata: '+JSON.stringify(data)+'\n\n');
    });
    // Customers assigned to this user: those still unopened first, then live.
    const tell=(name,data)=>{if(!res.destroyed && !res.writableEnded)res.write('event: '+name+'\ndata: '+JSON.stringify(data)+'\n\n');};
    currentNotices(req.username,req.userId).then(rows=>tell('assignment.snapshot',rows)).catch(()=>{});
    const unsubscribeNotices=notices.subscribe(req.username,tell);
    const heartbeat=setInterval(()=>{if(!res.destroyed)res.write(': heartbeat\n\n');},20000);
    const onEvent=async event=>{
      // The number was allotted to another realm while this stream was open.
      if(!canOpen(req.auth.sub,SESSION)){finish();return;}
      if(event?.session===SESSION && event.event==='session.status'){
        if(!res.destroyed)res.write('event: inbox-status\ndata: {}\n\n');
        return;
      }
      if(!member.isAdmin){
        const payload=event?.payload||{};
        const id=payload.id?._serialized||payload.id;
        const destination=event.event==='message.reaction'?payload.reaction?.messageId?.split('_')[1]:
          event.event==='message.ack'?(payload.to || (typeof id==='string'?id.split('_')[1]:null)):payload.from;
        try{
          const current=await access.load(req.userId);
          if(!current || current.phone!==req.campaign.phone){finish();return;}
          if(!await access.allowed(current,destination) || res.destroyed || res.writableEnded)return;
          // The event is shared with every stream: this user's media link goes on
          // a copy, made only for those who may see it (the load test showed one
          // copy per stream per event among the costliest work).
          if(payload.media?.url){
            event=structuredClone(event);
            event.payload.media.url=access.media(current,payload.media.url,destination);
          }
        }catch{return;}
      }
      if(event?.session===SESSION && event.event==='message.reaction'){
        const p=event.payload, id=p?.reaction?.messageId, text=p?.reaction?.text;
        const chatId=typeof id==='string' && /^(?:true|false)_(\d+@(?:c\.us|lid|s\.whatsapp\.net))_/.exec(id)?.[1];
        if(chatId && validMessageId(id) && typeof text==='string' && text.length<=32){
          const publish=()=>{
            if(!res.destroyed)
              res.write('event: reaction\ndata: '+JSON.stringify({id,text,actor:p.fromMe?'self':'peer',at:event.timestamp || Date.now()})+'\n\n');
          };
          publish();
        }
        return;
      }
      if(event?.session===SESSION && event.event==='message.ack'&&event.payload?.fromMe){
        const m=event.payload;const id=typeof m.id==='string'?m.id:m.id?._serialized;
        const stages={ERROR:-1,PENDING:0,SERVER:1,DEVICE:2,READ:3,PLAYED:4};const ack=stages[m.ackName]??m.ack;
        if(id&&Number.isInteger(ack))res.write('event: receipt\ndata: '+JSON.stringify({id,ack})+'\n\n');return;
      }
      const msg=incomingText(event,member.isAdmin);if(msg&&!res.destroyed)res.write('data: '+JSON.stringify(msg)+'\n\n');
    };
    const streams=sessions.get(req.auth.sub).streams;
    let unsubscribe=()=>{};
    const expires=setTimeout(finish,Math.max(0,req.auth.exp*1000-Date.now()));
    function finish(reason){
      if(!streams.delete(finish)) return;
      mine.delete(finish);
      if(!mine.size && userStreams.get(req.userId)===mine)userStreams.delete(req.userId);
      unsubscribeCalls?.();
      unsubscribeAlerts();
      unsubscribeNotices();
      clearInterval(heartbeat);
      clearTimeout(expires);
      unsubscribe();
      if(!res.destroyed){
        // Say why, so the browser shows the right message.
        if(reason==='admin_revoked' || reason==='signed_in_elsewhere') res.write('event: session-ended\ndata: '+JSON.stringify({reason})+'\n\n');
        res.end();
      }
    }
    streams.add(finish);
    // Past the cap, the oldest stream closes (a forgotten tab), so a new tab always connects.
    const mine=userStreams.get(req.userId) ?? new Set();
    userStreams.set(req.userId,mine);
    mine.add(finish);
    if(mine.size>MAX_STREAMS_PER_USER)mine.values().next().value('stream_limit');
    res.on('close',finish);
    // "ready" once WAHA's socket is open; a dropped socket ends the stream so the
    // browser reconnects and resyncs, as when each stream had its own socket.
    if(streams.has(finish))unsubscribe=upstream.subscribe({
      ready(){if(!res.destroyed)res.write('event: ready\ndata: {}\n\n');},
      lost(){finish();},
      event:onEvent
    });
  });
  // Warmed in the background a little after start, so the first person to open the
  // CRM board does not wait for WhatsApp: the chat list (the board's last-activity
  // times) and the board's labels are read once. Spread over 5-25 s so several numbers
  // do not all read at once; nothing happens while the number is not connected. Off
  // in tests (NODE_ENV=test), whose mock WAHAs count requests.
  if(process.env.NODE_ENV!=='test')setTimeout(async()=>{
    try{
      const account=await access.identity();
      if(!account)return;
      await chats.get({stale:true,account}).catch(()=>{});
      await board.get(account).catch(()=>{});
    }catch{ /* read on first use instead */ }
  },5000+Math.random()*20000).unref();
  // The number left this session (number-retirement.js): drop what is held for it in memory.
  app.forget=async()=>{await broadcasts.clear();await store.erase().catch(()=>console.error('Stored messages of a removed number could not be erased'));catchup?.reset();reads.forgetAll();chats.reset();recipientsSeen.reset();photos.reset();board.reset();phones.invalidate(SESSION);identityAnswer=null;};
  // The number was removed: its WAHA socket closes at once (it otherwise lingers after the last stream).
  app.shutdown=()=>{catchup?.stop();store.close().catch(()=>{});broadcasts.close();upstream.close();if(!primary)auto?.stop();};
  return app;
}
const defaultSession=SESSION;
// Admins used to see every number of their realm. From the first start with
// allotted numbers, each existing admin keeps the numbers that exist at that
// moment, so nobody is locked out by the upgrade; every later number has to be
// allotted to them. Retried until WAHA answers with the list of numbers.
const realmSetup=records(db,'realm-setup');
async function seedAdminNumbers(){
  if(await realmSetup.get('admin-numbers'))return;
  try{
    await realms.seedAdmins((await directory({fresh:true})).map(row=>row.name));
    await realmSetup.put('admin-numbers',new Date().toISOString());
  }catch{setTimeout(()=>seedAdminNumbers().catch(()=>{}),30000).unref();}
}
await seedAdminNumbers().catch(()=>{});
app.use(await inboxRouter(SESSION));
// Restart durable broadcast workers even if no admin has reopened the inbox yet.
for(const name of await inboxRegistry.keys())if(validInboxName(name) && name!==SESSION)await inboxRouter(name);
// With automatic replies on, or always listening (LISTEN_ALWAYS), every connected
// number must be listening, also one nobody has opened yet (a number paired a moment
// ago): its inbox is started here.
if(awayOn || busyOn || LISTEN_ALWAYS){
  const startInboxes=async()=>{
    try{
      for(const row of await directory()){
        if(row.status!=='WORKING' || !validInboxName(row.name) || row.name===SESSION || routers.has(row.name))continue;
        await inboxRegistry.put(row.name,'true');
        await inboxRouter(row.name).catch(()=>{});
      }
    }catch{ /* WAHA unreachable: the next round tries again */ }
  };
  startInboxes();
  const rounds=setInterval(startInboxes,60000);rounds.unref?.();
  server.once('close',()=>clearInterval(rounds));
}
server.once('close',()=>health.stop());
server.listen(PORT,'0.0.0.0',()=>console.log(`Secure WAHA backend listening on ${server.address().port}`));
