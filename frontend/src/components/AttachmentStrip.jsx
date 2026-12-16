import {useEffect,useRef,useState} from "react";
import Icon from "./Icon.jsx";

// The photos, videos and files of the message being written, as one row of small tiles
// that scrolls sideways (16 December 2026). Before, each attachment was a card with a
// full preview stacked above the message box, so on a laptop screen a few photos and a
// caption pushed the conversation out of view. The row stays one tile high, whatever the
// number of files; a tile opens a large view of its photo or video.
// attachments: [{kind, file, src, convert}]; onRemove(attachment); onConvert(attachment, on);
// onAdd(): opens the paperclip menu to add more (absent once the limit is reached).
export default function AttachmentStrip({attachments,disabled,onRemove,onConvert,onAdd,max}){
  const [viewing,setViewing]=useState(null);
  const viewer=useRef(null);
  useEffect(()=>{if(viewing)viewer.current?.showModal();},[viewing]);
  // A tile removed while it is being viewed closes the viewer.
  useEffect(()=>{if(viewing && !attachments.includes(viewing))setViewing(null);},[attachments,viewing]);
  const count=attachments.length;
  return <div className="attach-strip-wrap">
    <div className="attach-strip-note">
      <strong>{count} {count===1?"attachment":"attachments"}</strong>
      {count>1 && <span>The message below goes with the first, as its caption.</span>}
      {max && count>=max && <span>Up to {max} per message.</span>}
    </div>
    <ul className="attach-strip" aria-label="Attachments">
      {attachments.map((attachment,index)=>{
        const name=attachment.file?.name || attachment.kind;
        const ext=(/\.([a-z0-9]{1,5})$/i.exec(name)?.[1] || attachment.kind).toUpperCase();
        return <li key={attachment.src || index} className={"attach-tile "+attachment.kind} title={name}>
          <button type="button" className="attach-tile-open" aria-label={"View "+name} onClick={()=>setViewing(attachment)}>
            {attachment.kind==="image" ? <img src={attachment.src} alt="" decoding="async"/>
              : attachment.kind==="video" ? <><video src={attachment.src} muted playsInline preload="metadata" aria-hidden="true"/><span className="attach-tile-play" aria-hidden="true"><Icon name="video" size={14}/></span></>
              : <><Icon name="document" size={22}/><span className="attach-tile-ext">{ext}</span></>}
            {index===0 && count>1 && <span className="attach-tile-first" aria-hidden="true">1</span>}
          </button>
          <button type="button" className="attach-tile-remove" disabled={disabled} aria-label={"Remove "+name} title="Remove"
            onClick={()=>onRemove(attachment)}><Icon name="close" size={12}/></button>
          {attachment.kind==="video" && <label className="attach-tile-convert" title="Convert with FFmpeg before sending">
            <input type="checkbox" disabled={disabled} checked={!!attachment.convert} onChange={e=>onConvert(attachment,e.target.checked)}/>Convert</label>}
        </li>;
      })}
      {onAdd && <li className="attach-tile add"><button type="button" className="attach-tile-open" disabled={disabled} aria-label="Add more files"
        title="Add more files" onClick={onAdd}><Icon name="plus" size={20}/></button></li>}
    </ul>
    {viewing && <dialog className="photo-viewer attach-viewer" ref={viewer} aria-label={viewing.file?.name || "Attachment"}
      onClose={()=>setViewing(null)} onCancel={e=>e.stopPropagation()}
      onClick={e=>{if(e.target===e.currentTarget)viewer.current.close();}}>
      <button type="button" autoFocus aria-label="Close" onClick={()=>viewer.current.close()}><Icon name="close"/></button>
      {viewing.kind==="image" ? <img src={viewing.src} alt={viewing.file?.name || "Attached image"}/>
        : viewing.kind==="video" ? <video src={viewing.src} controls playsInline aria-label={viewing.file?.name || "Video"}/>
        : <p className="attach-viewer-file"><Icon name="document" size={28}/><span>{viewing.file?.name}</span>
          <small>{Math.max(1,Math.round((viewing.file?.size||0)/1024)).toLocaleString()} KB</small></p>}
    </dialog>}
  </div>;
}
