// Load-test wrapper around the real backend (load/run.mjs starts it). The server
// code is unchanged: this only reports, every 2 seconds over IPC, how busy the
// process is (event-loop delay, CPU, memory, open handles), and on "stop" exits
// normally so that `node --cpu-prof` can write its profile.
import {monitorEventLoopDelay} from 'node:perf_hooks';
import sqlite3 from 'sqlite3';

// Every SQL statement's time (call to callback), grouped by its text, sent to the
// harness on "stop": the app runs one query at a time, so slow ones hold up all
// database work behind them.
const sqlStats=new Map();
for(const method of ['all','get','run','exec']){
  const original=sqlite3.Database.prototype[method];
  sqlite3.Database.prototype[method]=function(sql,...args){
    const callback=args.at(-1);
    if(typeof callback!=='function')return original.call(this,sql,...args);
    const start=performance.now();
    args[args.length-1]=function(...result){
      const key=String(sql).replace(/\s+/g,' ').replace(/\?(,\?)+/g,'?…').slice(0,220);
      const entry=sqlStats.get(key)??{count:0,totalMs:0,maxMs:0};
      const ms=performance.now()-start;entry.count++;entry.totalMs+=ms;entry.maxMs=Math.max(entry.maxMs,ms);sqlStats.set(key,entry);
      return callback.apply(this,result);
    };
    return original.call(this,sql,...args);
  };
}

const loop=monitorEventLoopDelay({resolution:10});
loop.enable();
let cpu=process.cpuUsage(),at=process.hrtime.bigint();
setInterval(()=>{
  const now=process.hrtime.bigint(),used=process.cpuUsage(cpu),elapsed=Number(now-at)/1000;
  cpu=process.cpuUsage();at=now;
  const memory=process.memoryUsage();
  process.send?.({type:'sample',t:Date.now(),
    loopMeanMs:loop.mean/1e6,loopP99Ms:loop.percentile(99)/1e6,loopMaxMs:loop.max/1e6,
    cpuPercent:(used.user+used.system)/elapsed*100,rssMb:memory.rss/2**20,heapMb:memory.heapUsed/2**20,
    handles:process.getActiveResourcesInfo?.().length??0});
  loop.reset();
},2000).unref();
process.on('message',message=>{
  if(message!=='stop')return;
  const top=[...sqlStats].map(([sql,e])=>({sql,...e,meanMs:e.totalMs/e.count})).sort((a,b)=>b.totalMs-a.totalMs).slice(0,30);
  process.send?.({type:'sql',top},()=>process.exit(0));
});
process.on('disconnect',()=>process.exit(0));
await import('../src/server.js');
