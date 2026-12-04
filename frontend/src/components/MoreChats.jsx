import {useEffect,useRef} from "react";
import ListLoader from "./ListLoader.jsx";

// The end of the chat list: asks for more chats (onMore) as it comes within a
// few rows of view in the scrolling sidebar, so the list grows as the admin
// scrolls instead of waiting for every chat of the number up front.
// - busy:     a page is on its way; placeholder rows show.
// - error:    the last page failed; nothing is asked again until Retry.
// - progress: changes whenever more rows were added, so a list still too short
//             to scroll keeps filling up to the screen's height.
// The button is the same request for keyboards and browsers without
// IntersectionObserver.
export default function MoreChats({onMore,busy=false,error="",progress=0}){
  const element=useRef(null),ask=useRef(onMore);
  ask.current=onMore;
  useEffect(()=>{
    if(busy || error || typeof IntersectionObserver==="undefined" || !element.current)return;
    const observer=new IntersectionObserver(entries=>{
      if(entries.some(entry=>entry.isIntersecting))ask.current?.();
    },{root:element.current.closest(".audience"),rootMargin:"0px 0px 360px 0px"});
    observer.observe(element.current);
    return ()=>observer.disconnect();
  },[busy,error,progress]);
  if(busy)return <ListLoader rows={2} label="Loading more chats…"/>;
  if(error)return <div className="more-chats error" role="status">{error}<button type="button" onClick={()=>onMore()}>Retry</button></div>;
  return <div ref={element} className="more-chats"><button type="button" onClick={()=>onMore()}>Show more chats</button></div>;
}
