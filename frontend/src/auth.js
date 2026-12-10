// All auth tokens live in HttpOnly cookies; never save credentials or JWTs in localStorage.
// Refresh runs only (a) on a timer ~60 s before the access token expires, (b) once after a 401 while
// the session is alive, or (c) on load when /me says the access token is gone but a refresh cookie exists.
import {inboxUrl} from './inbox.js';
let renewing=null, expiration=0, expiryTimer=null, alive=false, idle=null, checking=null, joining=null;
const listeners=new Set(), idleListeners=new Set();
// Impersonation (the Super Admin viewing an account as that user). The new tab
// carries a bearer access token in its own sessionStorage and sends it WITHOUT
// cookies, so it can neither read nor disturb the Super Admin's own cookie
// session in the same browser. A tab is "impersonating" when it was opened with
// an ?imp=<code> handoff, or already holds a stored token.
const IMP_KEY='whatix-imp';
let impToken=null;
try{impToken=sessionStorage.getItem(IMP_KEY)||null;}catch{}
let impActor=null, impEnded=false;
const impIntent=(()=>{try{return !!impToken || new URL(location.href).searchParams.has('imp');}catch{return !!impToken;}})();
export const isImpersonating=()=>!!impToken;
export const impersonationActor=()=>impActor;
export const impersonationEnded=()=>impEnded;
// An impersonation tab never joins the cross-tab auth channel: its session is its
// own, and must not leak sign-out or idle signals into the Super Admin's tabs.
const channel=(!impIntent && typeof BroadcastChannel==='function')?new BroadcastChannel('wa-auth'):null;
export function onAuthChange(fn){listeners.add(fn);return ()=>listeners.delete(fn);}
export function onIdleChange(fn){idleListeners.add(fn);return ()=>idleListeners.delete(fn);}
export const idleDeadlines=()=>idle;
const notify=(state)=>listeners.forEach(fn=>fn(state));
const setIdle=(next,share)=>{idle=next;idleListeners.forEach(fn=>fn(idle));if(share&&next)channel?.postMessage({type:'idle',...next});};
// Deadlines are server-clock ms; shift them onto this machine's clock using serverNow. The server stamped
// serverNow somewhere between `sent` and now, so anchoring on `sent` errs early by the round trip — a slow
// response can make the warning appear slightly early, never late. The server only moves deadlines forward
// within a session, so anything earlier than what we hold is stale.
function adopt(data,{force=false,warn=false,sent=Date.now()}={}){
  if(!Number.isFinite(data?.idleWarningAt)||!Number.isFinite(data?.idleExpiresAt))return;
  const skew=Number.isFinite(data.serverNow)?data.serverNow-sent:0;
  const next={warningAt:data.idleWarningAt-skew,expiresAt:data.idleExpiresAt-skew,warn};
  if(!force&&!warn&&idle&&next.expiresAt<idle.expiresAt-1000)return;
  setIdle(next,true);
}
const schedule=(seconds)=>{
  const s=Number(seconds)>0?Number(seconds):900;
  alive=true;expiration=Date.now()+s*1000;clearTimeout(expiryTimer);
  // An impersonation session is not silently refreshed: it is short by design and
  // ends on its own. Let it run to expiry; the next call then settles it.
  if(impToken)return;
  expiryTimer=setTimeout(()=>{refreshSession().catch(()=>{});},Math.max(5000,(s-60)*1000));
};
const EXPIRED='Your session has expired. Please sign in again.';
const REVOKED='Your session was ended by the administrator. Please sign in again.';
// Who is signed in, from login / refresh / GET /api/auth/me, so role-gated UI survives a reload.
let user=null;
export const currentUser=()=>user;
const SWITCHED='whatix-account-switched';
export function takeAccountSwitch(){try{const name=sessionStorage.getItem(SWITCHED);sessionStorage.removeItem(SWITCHED);return name||'';}catch{return '';}}
const remember=data=>{
  // Cookies are shared by every tab of this browser, so a sign-in elsewhere
  // replaces this tab's account. Start over cleanly as that account.
  if(user && typeof data?.username==='string' && data.username!==user.username){
    try{sessionStorage.setItem(SWITCHED,typeof data.name==='string' && data.name.trim()?data.name.trim():data.username);}catch{}
    location.reload();
    return;
  }
  if(typeof data?.username==='string')user={username:data.username,
  name:typeof data.name==='string' && data.name.trim()?data.name.trim().slice(0,80):data.username,
  role:['super_user','admin'].includes(data.role)?data.role:'user',
  // 0: the Super Admin's own organisation. Otherwise the Outsider this account belongs to
  // (an Outsider is an admin whose users and WhatsApp numbers are separate from everyone else's).
  realm:Number.isSafeInteger(data.realm) && data.realm>0?data.realm:0,
  // An Outsider: the owner of that realm. Other admins in it are their Sub-Admins.
  realmOwner:data.realmOwner===true,
  // That owner, with a realm on a subscription (not one of the provider's own): the Subscription tab.
  subscriptionTab:data.subscriptionTab===true,
  // An admin set this account's password: the app stays behind PasswordSetup until the user picks their own.
  mustChangePassword:data.mustChangePassword===true,
  // An Outsider's realm whose demo or subscription ends within 2 days: {plan, endsAt, daysLeft}, else null.
  // SubscriptionNotice shows it once per sign-in (signedInAt).
  subscription:subscriptionNotice(data.subscription),
  signedInAt:Number.isFinite(data.signedInAt)?data.signedInAt:null};};
function subscriptionNotice(value){
  if(!value || typeof value.endsAt!=='string' || !Number.isFinite(Date.parse(value.endsAt)))return null;
  return {plan:value.plan==='monthly'?'monthly':'demo',endsAt:value.endsAt,daysLeft:Number.isInteger(value.daysLeft)?value.daysLeft:null};
}
// Why the session ended, for the sign-in page: {text, kind}. kind 'success' (a password change) is good news
// and 'info' (a newer version was deployed) is neutral, both shown as a notice; 'error' (expired, revoked,
// signed in elsewhere) is shown as an error.
let endReason=null;
export const takeEndReason=()=>{const r=endReason;endReason=null;return r;};
// The server revoked this session (admin). Cookies are already invalid server-side; drop local state and tell sibling tabs.
export const sessionRevoked=()=>end(true,REVOKED);
// This account signed in on another browser or device, which takes over the session.
// The server says when, from which browser and address, so the owner can tell whether it was them.
const ELSEWHERE='You were signed out because this account signed in on another browser or device.';
// The server restarted for a newer version (a deploy), which signs everyone out (10 December 2026).
const UPDATED='Whatix was updated to a newer version, so everyone was signed out. Please sign in again.';
function elsewhereText(by){
  if(!by || !Number.isFinite(by.at))return ELSEWHERE;
  const when=new Date(by.at).toLocaleString([],{dateStyle:'medium',timeStyle:'short'});
  const where=[typeof by.browser==='string' && by.browser,typeof by.ip==='string' && by.ip && 'IP '+by.ip].filter(Boolean).join(', ');
  return 'You were signed out because this account signed in on another browser or device'+(where?' ('+where+')':'')+' on '+when+'. If that was not you, change your password.';
}
// The live stream or team chat reports a takeover. Ask the server through a refresh:
// a 401 ends this session with the details; a success means this browser has since
// signed in again (another tab) and stays signed in. A network failure still ends it.
export const signedInElsewhere=()=>refreshSession().catch(()=>{if(alive)end(true,ELSEWHERE);});
const end=(share=true,reason='',kind='error')=>{const was=alive;alive=false;expiration=0;user=null;clearTimeout(expiryTimer);setIdle(null,false);
  if(was){endReason=reason?{text:reason,kind}:null;if(share)channel?.postMessage({type:'ended',reason,kind});notify(false);}};
channel&&(channel.onmessage=({data})=>{
  if(data?.type==='ended')return end(false,data.reason||'',data.kind==='success'||data.kind==='info'?data.kind:'error');
  if(data?.type!=='idle')return;
  // Another tab signed in or confirmed deadlines. A signed-out tab joins via /me; a signed-in one adopts if newer.
  if(!alive){joining??=initializeSession().then(ok=>{if(ok)notify(true);}).finally(()=>joining=null);return;}
  if(!idle||data.expiresAt>=idle.expiresAt-1000)setIdle({warningAt:data.warningAt,expiresAt:data.expiresAt,warn:!!data.warn},false);
});
const reason=async(response,fallback)=>{const body=await response.json().catch(()=>({}));return body.error||fallback;};
export async function refreshSession(){
  // An impersonation tab has no refresh cookie and must never touch the Super
  // Admin's: it simply ends when its bearer token expires.
  if(impToken){endImpersonation();throw new Error('Impersonation session expired');}
  if(renewing)return renewing;
  const renew=async()=>{
    const sent=Date.now(),response=await fetch('/api/auth/refresh',{method:'POST',credentials:'same-origin'});
    // Only the server saying "no" ends the session. A network blip or server
    // error is retried later; signing out locally while the server session
    // lives on is what used to block the next sign-in ("already signed in").
    if(response.status===401||response.status===403){
      const body=await response.json().catch(()=>({}));
      if(body.reason==='server_updated')end(true,UPDATED,'info');
      else end(true,body.reason==='signed_in_elsewhere'?elsewhereText(body.takenOverBy):EXPIRED);
      throw new Error(body.error||'Session expired');
    }
    if(!response.ok)throw new Error(await reason(response,'Could not renew the session (HTTP '+response.status+').'));
    const data=await response.json();remember(data);schedule(data.expiresIn);adopt(data,{sent});notify(true);return data;
  };
  // Tabs share the refresh cookie. Read it only after an earlier rotation finishes.
  renewing=(globalThis.navigator?.locks ? navigator.locks.request("wa-auth-refresh",renew) : renew()).finally(()=>renewing=null);
  return renewing;
}
// A new impersonation tab opens at /?imp=<code>. Exchange that one-time code for
// a bearer token, store it in this tab's sessionStorage, and strip it from the
// URL so it is not kept in history. Done with credentials omitted, so the Super
// Admin's cookies are neither sent nor touched.
async function claimImpersonation(){
  let code=null;
  try{const url=new URL(location.href);code=url.searchParams.get('imp');
    if(code){url.searchParams.delete('imp');history.replaceState(history.state,'',url);}}catch{}
  if(!code)return;
  try{
    const response=await fetch('/api/auth/impersonation/claim',{method:'POST',credentials:'omit',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({code})});
    if(!response.ok)return;
    const data=await response.json();
    impToken=data.access;try{sessionStorage.setItem(IMP_KEY,impToken);}catch{}
  }catch{ /* An expired code leaves impToken null; the ended screen is shown. */ }
}
// Clear this tab's impersonation session (expiry, stop, or a 401). No cookies or
// sibling tabs are involved.
function endImpersonation(reason){
  impEnded=true;impToken=null;
  try{sessionStorage.removeItem(IMP_KEY);}catch{}
  end(false,reason||'This impersonation session has ended.');
}
export async function stopImpersonation(){
  const token=impToken;
  try{if(token)await fetch('/api/auth/impersonation/stop',{method:'POST',credentials:'omit',headers:{Authorization:'Bearer '+token}});}catch{}
  endImpersonation('You have stopped viewing this account.');
}
export async function initializeSession(){
  if(impIntent){
    if(!impToken)await claimImpersonation();
    if(!impToken){impEnded=true;return false;}
    try{
      const sent=Date.now(),response=await fetch('/api/auth/me',{headers:{Authorization:'Bearer '+impToken},credentials:'omit',cache:'no-store'});
      if(response.ok){const data=await response.json();if(data.expiresIn>5){impActor=data.actor||null;remember(data);schedule(data.expiresIn);adopt(data,{force:true,sent});return true;}}
    }catch{}
    endImpersonation();return false;
  }
  try{
    const sent=Date.now(),response=await fetch('/api/auth/me',{credentials:'same-origin',cache:'no-store'});
    if(response.ok){const data=await response.json();if(data.expiresIn>30){remember(data);schedule(data.expiresIn);adopt(data,{force:true,sent});return true;}}
    else{
      const body=await response.json().catch(()=>({}));
      // Opened after a deploy signed everyone out: the sign-in page says why.
      if(body.reason==='server_updated'){endReason={text:UPDATED,kind:'info'};return false;}
      if(!body.refreshable)return false;
    }
    await refreshSession();return true;
  }catch{return false;}
}
export async function login(username,password){
  // btoa encodes bytes, not encryption. TLS (HTTPS) provides transport confidentiality.
  const bytes=new TextEncoder().encode(JSON.stringify({username,password}));
  let binary='';for(const byte of bytes)binary+=String.fromCharCode(byte);
  const credentials=btoa(binary);
  const sent=Date.now(),response=await fetch('/api/auth/login',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({credentials})});
  if(response.status===429){
    const seconds=response.headers.get('Retry-After');
    if(seconds!==null&&/^\d+$/.test(seconds)){
      const retryAt=new Date(Date.now()+Number(seconds)*1000);
      if(Number.isFinite(retryAt.getTime()))throw new Error('Too many failed login attempts. Try again at '+retryAt.toLocaleTimeString()+'.');
    }
  }
  if(!response.ok){
    const body=await response.json().catch(()=>({}));
    // A realm whose subscription is over: its owner gets a ticket to ask for a renewal from here.
    throw Object.assign(new Error(body.error||(response.status===429?'Too many attempts. Try again later.':'Login failed')),
      typeof body.renewalTicket==='string'?{renewalTicket:body.renewalTicket,renewalPlan:body.renewalPlan==='monthly'?'monthly':'demo'}:{});
  }
  const result=await response.json();remember(result);schedule(result.expiresIn);adopt(result,{force:true,sent});notify(true);return result;
}
// The owner of a realm whose subscription is over asks the provider to renew it, from the
// sign-in screen, with the ticket the refused sign-in gave (server: /api/auth/renewal-request).
// kind: 'renewal' or 'demo' (subscriptions.js). Its receipt follows with putReceipt to
// /api/auth/renewal-request/receipt, the ticket in X-Renewal-Ticket (Login.jsx).
export async function requestRenewalAtSignIn(ticket,note,kind){
  let response;
  try{response=await fetch('/api/auth/renewal-request',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket,note:note||undefined,kind:kind||undefined})});}
  catch{throw new Error('Could not reach the server. Check your connection and try again.');}
  if(!response.ok)throw new Error(await reason(response,'Your request could not be sent (HTTP '+response.status+').'));
}
// Success ends this session on the server; sign-in shows why.
export async function changePassword(currentPassword,newPassword){
  const response=await authorizedFetch('/api/auth/password',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({currentPassword,newPassword})});
  if(response.status===204){end(true,'Password changed. Sign in with your new password.','success');return;}
  throw new Error(await reason(response,'Could not change the password (HTTP '+response.status+').'));
}
export async function logout(){
  // In an impersonation tab, "log out" means stop impersonating — never sign the
  // Super Admin out of their own cookie session.
  if(impToken)return stopImpersonation();
  const response=await fetch('/api/auth/logout',{method:'POST',credentials:'same-origin'});
  if(!response.ok) throw new Error('Logout failed');
  end();
}
// Re-reads the session without counting as activity (wake, focus, displayed expiry). 401 → back to login.
export function checkSession(){
  checking??=(async()=>{
    const sent=Date.now(),response=await authorizedFetch('/api/auth/me',{cache:'no-store'});
    if(response.ok){const data=await response.json();remember(data);adopt(data,{force:true,sent});return true;}
    if(response.status===401){end(true,EXPIRED);return false;}
    throw new Error('Session check failed (HTTP '+response.status+')');
  })().finally(()=>checking=null);
  return checking;
}
// Real input only. A 409 means the warning window has started: adopt its deadlines and raise the warning.
export async function reportActivity(signal){
  const sent=Date.now(),response=await authorizedFetch('/api/auth/activity',{method:'POST',signal});
  if(response.ok)return adopt(await response.json(),{sent});
  if(response.status===409)return adopt(await response.json().catch(()=>({})),{warn:true,sent});
  if(response.status===401)end(true,EXPIRED);
}
export async function keepSession(){
  const sent=Date.now(),response=await authorizedFetch('/api/auth/activity',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({keepSession:true})});
  if(response.ok){adopt(await response.json(),{force:true,sent});return true;}
  if(response.status===401){end(true,EXPIRED);return false;}
  throw new Error(await reason(response,'Could not keep the session (HTTP '+response.status+').'));
}
export async function authorizedFetch(input,init={}){
  if(!impToken && alive && Date.now()>expiration-30000) await refreshSession().catch(()=>{});
  if(typeof input==='string' && input.startsWith('/api/')){
    // Every /api/admin/… route is global on the server (none sits under an inbox), so the
    // whole prefix is: listing admin routes one by one sent new ones (subscriptions,
    // outsider-numbers, impersonation-log) to the open inbox, which answered "Unsupported route".
    const globalRoute=/^\/api\/(?:auth\/(?:me|activity|login|refresh|logout|password)|admin\/[\w-]+|assigned-numbers|assignment-notices|crm|tasks|contact-aliases|history-accounts|my-campaigns|my-subscription|inboxes\/[\w-]+)(?:[/?]|$)/;
    if(!globalRoute.test(input))input=inboxUrl(input);
  }
  // An impersonation tab sends its bearer token and no cookies, so every request
  // is the impersonated user and never the Super Admin. A 401 means the session
  // expired or was stopped: end it rather than retry.
  if(impToken){
    const headers={...(init.headers||{}),Authorization:'Bearer '+impToken};
    const result=await fetch(input,{...init,headers,credentials:'omit'});
    if(result.status===401 && alive)endImpersonation();
    return result;
  }
  let result=await fetch(input,{...init,credentials:'same-origin'});
  // Only a live session earns a retry; once refresh has failed, further 401s don't hammer /refresh.
  if(result.status===401 && alive){try{await refreshSession();result=await fetch(input,{...init,credentials:'same-origin'});}catch{}}
  return result;
}
