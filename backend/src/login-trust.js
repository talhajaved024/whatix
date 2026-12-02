import {isIPv4, isIPv6} from 'node:net';

// Sign-in throttling helpers.
//
// networkOf(ip): the network an address belongs to, for counting failed sign-ins.
// An IPv4 address counts on its own; an IPv6 address counts with its /64, because
// one IPv6 host can use any address in its /64 and would otherwise get a fresh
// budget of attempts with each one.
//
// knownNetworks(): the networks each account has recently signed in from. The
// per-account limit (many failures for one username, from anywhere) protects
// against slow guessing spread over many addresses, but on its own it lets anyone
// who knows a username lock its owner out. Sign-ins from a network where that
// account signed in successfully within `days` are not held back by that limit
// (the per-address limit still applies to them), so an attacker elsewhere cannot
// shut the owner out of their usual office or home connection.
// Kept in memory: after a restart the owner's network becomes known again at
// their next successful sign-in.
export function networkOf(ip){
  let address=String(ip??'').trim();
  if(address.startsWith('::ffff:') && isIPv4(address.slice(7)))address=address.slice(7);
  if(isIPv4(address))return address;
  if(!isIPv6(address))return address||'unknown';
  // Expand "::" and keep the first four groups (the /64).
  const [head,tail='']=address.toLowerCase().split('::');
  const left=head?head.split(':'):[],right=tail?tail.split(':'):[];
  const groups=[...left,...Array(Math.max(0,8-left.length-right.length)).fill('0'),...right];
  return groups.slice(0,4).map(group=>group.replace(/^0+(?=.)/,'')).join(':')+'::/64';
}

export function knownNetworks({days=30,maxPerAccount=20,maxAccounts=5000,now=()=>Date.now()}={}){
  const keep=days*86400000,byAccount=new Map();
  const account=username=>String(username??'').trim().toLowerCase().slice(0,128);
  return {
    has(username,ip){
      const seen=byAccount.get(account(username))?.get(networkOf(ip));
      return seen!==undefined && now()-seen<keep;
    },
    remember(username,ip){
      const key=account(username);
      if(!key)return;
      const networks=byAccount.get(key)??new Map();
      byAccount.delete(key);
      networks.delete(networkOf(ip));
      networks.set(networkOf(ip),now());
      while(networks.size>maxPerAccount)networks.delete(networks.keys().next().value);
      byAccount.set(key,networks);
      while(byAccount.size>maxAccounts)byAccount.delete(byAccount.keys().next().value);
    },
  };
}

// Failed sign-ins per key (a network, or an account) in a fixed window that
// starts at the first failure. Only finished attempts that failed are counted:
// a limiter that counts every attempt as it starts and takes successes back off
// when they finish (express-rate-limit's skipSuccessfulRequests) refuses the
// 11th of 11 people signing in at the same moment from one office address, none
// of whom failed (found by the load test, load/run.mjs).
//   blocked(key): seconds until the key may try again, or 0.
//   fail(key):    count one failed attempt.
export function failureLimiter({limit,windowMs,max=50000,now=()=>Date.now()}){
  const counts=new Map(); // key -> {n, until}
  const current=key=>{const entry=counts.get(key);if(entry && now()>=entry.until){counts.delete(key);return undefined;}return entry;};
  return {
    blocked(key){const entry=current(key);return entry && entry.n>=limit?Math.max(1,Math.ceil((entry.until-now())/1000)):0;},
    fail(key){
      const entry=current(key)??{n:0,until:now()+windowMs};
      entry.n++;counts.delete(key);counts.set(key,entry);
      while(counts.size>max)counts.delete(counts.keys().next().value);
    },
  };
}
