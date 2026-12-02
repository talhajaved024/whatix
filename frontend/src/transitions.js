import {flushSync} from 'react-dom';

// Tab switches as one fluid motion, instead of one page closing and another
// opening. Where the browser has view transitions (Chrome, Edge, Safari 18+),
// the workspace card morphs from the old screen's size and place to the new
// one's while their contents cross-fade, and the selected tab's pill slides
// across (the names are set in styles.css; lite mode gets a shorter plain
// cross-fade). Elsewhere, and with reduced motion, the switch is simply instant.
// The first switch also retires the cards' entrance animation, which otherwise
// made every tab rise and fade in as if it were opening afresh.
//
// It must be as smooth on a weak machine as on a strong one, so each transition
// watches its own frames: two stuttering switches in a row turn the motion off
// for this browser, remembered, and later switches are instant. A switch
// stutters when its typical frame is slower than ~30 fps (median gap over
// 34 ms, the same bar perf.js uses for lite mode; a 30 Hz screen still passes),
// or when two frames take over 80 ms, or one over 150 ms. A good switch clears the count. Override with
// ?motion=on or ?motion=off in the address; ?motion=auto goes back to measuring.
const KEY='whatix-motion',root=document.documentElement;
const read=()=>{try{return localStorage.getItem(KEY)||'';}catch{return '';}};
const save=value=>{try{value?localStorage.setItem(KEY,value):localStorage.removeItem(KEY);}catch{}};
const asked=new URLSearchParams(location.search).get('motion');
if(asked==='on'||asked==='off')save('forced-'+asked);else if(asked==='auto')save('');
let motion=read();          // '' (measuring), 'off' (measured too slow), 'forced-on', 'forced-off'
let strikes=0;
export const motionOn=()=>motion!=='off' && motion!=='forced-off';

// Frame gaps while a transition runs; decides whether this machine keeps the motion.
function watch(transition){
  if(motion.startsWith('forced-'))return;
  const gaps=[];let last=performance.now(),running=true;
  const tick=now=>{gaps.push(now-last);last=now;if(running)requestAnimationFrame(tick);};
  requestAnimationFrame(tick);
  transition.finished.catch(()=>{}).finally(()=>{
    running=false;
    const sorted=[...gaps].sort((a,b)=>a-b),median=sorted[Math.floor(sorted.length/2)]??0;
    const stuttered=median>34 || gaps.filter(gap=>gap>80).length>=2 || Math.max(0,...gaps)>150;
    if(!stuttered){strikes=0;return;}
    if(++strikes>=2){motion='off';save('off');}
  });
}
export function smoothly(change){
  root.dataset.panelsSettled='';
  const still=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if(still || !motionOn() || typeof document.startViewTransition!=='function' || document.visibilityState!=='visible'){change();return;}
  let transition;
  try{transition=document.startViewTransition(()=>{flushSync(change);});}
  catch{change();return;}
  watch(transition);
}
