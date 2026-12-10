import {useEffect,useState} from 'react';
import Icon from './components/Icon.jsx';

// "A newer version is available" (10 December 2026). A deploy that changes only the
// frontend restarts nothing and signs nobody out, but open tabs keep running the code they
// loaded. This compares the build this tab runs (__WHATIX_BUILD__, from vite.config.js)
// with the one the server now serves (/version.json, never cached: Caddy's no-cache) and,
// when they differ, offers a reload. It never reloads by itself, so nothing being typed is
// lost. Checked every 5 minutes while the tab is visible, and whenever it is shown again.
// One small static file; no account data is sent or read.
const BUILD=typeof __WHATIX_BUILD__==='string'?__WHATIX_BUILD__:'dev';
const EVERY=5*60*1000;
export default function NewerBuild(){
  // The newer build found on the server, and the one the person closed the notice for.
  const [newer,setNewer]=useState('');const[dismissed,setDismissed]=useState('');
  useEffect(()=>{
    if(BUILD==='dev')return;
    let live=true,busy=false;
    const check=async()=>{
      if(busy || document.visibilityState!=='visible')return;
      busy=true;
      try{
        const response=await fetch('/version.json?t='+Date.now(),{cache:'no-store',credentials:'omit'});
        const body=response.ok?await response.json().catch(()=>null):null;
        const found=typeof body?.build==='string' && /^[a-z0-9-]{1,40}$/.test(body.build)?body.build:'';
        if(live && found && found!==BUILD)setNewer(found);
      }catch{ /* offline: try again later */ }
      finally{busy=false;}
    };
    const shown=()=>{if(document.visibilityState==='visible')check();};
    const timer=setInterval(check,EVERY);
    document.addEventListener('visibilitychange',shown);
    window.addEventListener('focus',shown);
    check();
    return ()=>{live=false;clearInterval(timer);document.removeEventListener('visibilitychange',shown);window.removeEventListener('focus',shown);};
  },[]);
  if(!newer || newer===dismissed)return null;
  return <div className="app-alert app-notice newer-build" role="status">
    <span><strong>A newer version of Whatix is available.</strong> Reload to use it. Send anything you are typing first.</span>
    <button type="button" className="newer-build-reload" onClick={()=>location.reload()}>Reload</button>
    <button type="button" aria-label="Dismiss" title="Not now" onClick={()=>setDismissed(newer)}><Icon name="close" size={16}/></button>
  </div>;
}
