// Summarises a V8 CPU profile written by `node load/run.mjs --profile`:
//   node load/profile-summary.mjs load/results/profile-<time>.cpuprofile [rows]
// Prints the functions with the most self time (time spent in the function
// itself), then the backend's own functions by inclusive time (with everything
// they call), which points at the code worth optimising.
import {readFile} from 'node:fs/promises';

const [file,rowsArg]=process.argv.slice(2);
if(!file){console.error('Usage: node load/profile-summary.mjs <file.cpuprofile> [rows]');process.exit(1);}
const rows=Number(rowsArg||25);
const profile=JSON.parse(await readFile(file,'utf8'));
const byId=new Map(profile.nodes.map(node=>[node.id,node]));
const interval=(profile.endTime-profile.startTime)/Math.max(1,profile.samples.length)/1000; // ms per sample
const label=node=>{const f=node.callFrame;const where=f.url?f.url.replace(/^.*\/(node_modules\/[^/]+|src|load)\//,'$1/')+':'+(f.lineNumber+1):'';return (f.functionName||'(anonymous)')+(where?' '+where:'');};
const self=new Map();
for(const node of profile.nodes)self.set(node.id,(node.hitCount||0)*interval);
const total=[...self.values()].reduce((a,b)=>a+b,0);
// Inclusive time: a node's own samples plus its descendants'.
const parent=new Map();for(const node of profile.nodes)for(const child of node.children??[])parent.set(child,node.id);
const inclusive=new Map();
for(const node of profile.nodes){
  const seen=new Set();let id=node.id;
  while(id!==undefined){const key=label(byId.get(id));if(!seen.has(key)){seen.add(key);inclusive.set(key,(inclusive.get(key)??0)+self.get(node.id));}id=parent.get(id);}
}
const selfByLabel=new Map();for(const node of profile.nodes)selfByLabel.set(label(node),(selfByLabel.get(label(node))??0)+self.get(node.id));
const pct=ms=>(ms/total*100).toFixed(1).padStart(5)+'%';
const idle=selfByLabel.get('(idle)')??0;
console.log('Profile: '+(total/1000).toFixed(1)+' s sampled, '+((total-idle)/1000).toFixed(1)+' s busy ('+((total-idle)/total*100).toFixed(1)+'%)\n');
console.log('Top self time:');
for(const [name,ms] of [...selfByLabel].filter(([n])=>n!=='(idle)').sort((a,b)=>b[1]-a[1]).slice(0,rows))console.log(pct(ms)+'  '+(ms/1000).toFixed(2).padStart(7)+' s  '+name);
console.log('\nBackend code by inclusive time:');
for(const [name,ms] of [...inclusive].filter(([n])=>/ src\//.test(n)).sort((a,b)=>b[1]-a[1]).slice(0,rows))console.log(pct(ms)+'  '+(ms/1000).toFixed(2).padStart(7)+' s  '+name);
