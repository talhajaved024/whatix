import {useEffect,useRef,useState} from 'react';
import Icon from './Icon.jsx';
import {QUICK_MEDIA,QUICK_MEDIA_ACCEPT,quickApi,quickFileProblem,quickMediaFile,sizeText,useQuickReplies} from '../quick-replies.js';
import '../campaigns.css';
import '../crm.css';
import './quick-replies.css';

// Admins: the open WhatsApp number's quick replies. Add, change and delete; each
// is a shortcut (typed after "/") and the message it inserts. Loaded on demand.
// A reply may also carry one photo or video (checked here first: type, size, pixels),
// shown with a preview and replaced or removed before saving. Saving writes the text
// first (with withMedia when there is no text), then uploads the file as raw bytes. If the
// upload fails the dialog stays open on that reply with the error, and Save tries again.
const SHORTCUT=/^[\p{L}\p{N}_-]{1,25}$/u;
// media: the saved reply's photo or video ({kind,mime,size,filename}); pick: a file chosen now;
// drop: take the saved one away on Save.
const blank={id:null,shortcut:'',message:'',media:null,pick:null,drop:false};
export default function QuickRepliesDialog({session,onClose}){
  const dialog=useRef(null),first=useRef(null),chooser=useRef(null);
  const {replies,error:loadError,load}=useQuickReplies(session);
  const [form,setForm]=useState(blank);const[busy,setBusy]=useState('');const[error,setError]=useState('');const[search,setSearch]=useState('');
  const [removing,setRemoving]=useState(null);
  // A reply created without text whose file has not been uploaded yet: deleted if the dialog
  // closes before the upload succeeds, so no empty reply is left behind.
  const orphan=useRef(null);
  useEffect(()=>{const d=dialog.current;if(d && !d.open)d.showModal();load(true);},[load]);
  useEffect(()=>()=>{if(orphan.current)quickApi.remove(session,orphan.current).catch(()=>{});},[session]);
  const shortcut=form.shortcut.trim().replace(/^\//,'');
  const hasMedia=!!form.pick || (!!form.media && !form.drop);
  const hasText=form.message.trim().length>0;
  const valid=SHORTCUT.test(shortcut) && (hasText || hasMedia) && form.message.length<=2000;
  async function choose(event){
    const file=event.target.files?.[0];
    event.target.value='';
    if(!file)return;
    setError('');
    const problem=await quickFileProblem(file);
    if(problem){setError(problem);return;}
    setForm(f=>({...f,pick:file}));
  }
  async function save(event){
    event.preventDefault();event.stopPropagation();   // never the chat's own form
    if(!valid || busy)return;
    setBusy('save');setError('');
    let id=form.id;
    try{
      const body={shortcut,message:form.message,...(hasText?{}:{withMedia:true})};
      if(id)await quickApi.update(session,id,body);
      else{
        const saved=await quickApi.add(session,body);
        id=saved?.id;
        if(!id)throw new Error('The quick reply could not be saved.');
        if(form.pick && !hasText)orphan.current=id;
        // From here on this form edits the saved reply, so a retry never adds it twice.
        setForm(f=>({...f,id}));
      }
    }catch(err){setError(err.message);setBusy('');return;}
    try{
      if(form.pick){
        setBusy('upload');
        await quickApi.attach(session,id,form.pick);
        if(orphan.current===id)orphan.current=null;
      }else if(form.media && form.drop)await quickApi.detach(session,id);
      setForm(blank);first.current?.focus();
    }catch(err){
      const noun=form.pick?QUICK_MEDIA[form.pick.type.startsWith('video/')?'video':'image'].noun:'photo or video';
      setError((form.pick?'The text was saved, but the '+noun+' could not be uploaded: ':'The text was saved, but the '+noun+' could not be removed: ')+err.message+' Press Save to try again.');
    }finally{setBusy('');}
  }
  async function remove(reply){
    setBusy(reply.id);setError('');
    try{await quickApi.remove(session,reply.id);if(orphan.current===reply.id)orphan.current=null;if(form.id===reply.id)setForm(blank);setRemoving(null);}
    catch(err){setError(err.message);}
    finally{setBusy('');}
  }
  const needle=search.trim().toLowerCase();
  const shown=(replies??[]).filter(reply=>!needle || reply.shortcut.toLowerCase().includes(needle) || reply.message.toLowerCase().includes(needle));
  return <dialog ref={dialog} className="idle-dialog crm-dialog quick-dialog" aria-labelledby="quick-dialog-title" onCancel={e=>{if(busy)e.preventDefault();}} onClose={onClose}>
    <div className="crm-dialog-head">
      <span className="crm-dialog-icon assign" aria-hidden="true"><Icon name="chat" size={20}/></span>
      <div><h2 id="quick-dialog-title">Quick replies</h2><p>For this WhatsApp number. Type “/” in a chat to use them.</p></div>
      <button type="button" className="crm-dialog-close" aria-label="Close" disabled={!!busy} onClick={()=>dialog.current?.close()}><Icon name="close" size={16}/></button>
    </div>
    <form className="crm-form quick-form" onSubmit={save}>
      <label><span>Shortcut</span><span className="quick-shortcut"><b aria-hidden="true">/</b>
        <input ref={first} type="text" maxLength={26} required value={form.shortcut} placeholder="thanks" autoComplete="off" spellCheck={false}
          onChange={e=>setForm(f=>({...f,shortcut:e.target.value.replace(/\s/g,'')}))}/></span>
        <small className="quick-hint">Letters, digits, _ or -, up to 25, no spaces.</small></label>
      <label><span>Message</span><textarea rows={3} maxLength={2000} required={!hasMedia} value={form.message} placeholder={hasMedia?'Optional: the caption sent with the photo or video':'Thank you for contacting us! We will get back to you shortly.'}
        onChange={e=>setForm(f=>({...f,message:e.target.value}))}/><small className="quick-hint">{form.message.length} / 2000{hasMedia?' · optional with a photo or video':''}</small></label>
      <div className="quick-media-field" role="group" aria-label="Photo or video">
        <span className="quick-media-title">Photo or video <small>(optional)</small></span>
        {form.pick ? <MediaCard file={form.pick} note="New, uploaded on Save" busy={busy==='upload'}
            onReplace={()=>chooser.current?.click()} onRemove={()=>setForm(f=>({...f,pick:null}))} disabled={!!busy}/>
          : form.media && !form.drop ? <MediaCard saved={form.media} session={session} replyId={form.id}
            onReplace={()=>chooser.current?.click()} onRemove={()=>setForm(f=>({...f,drop:true}))} disabled={!!busy}/>
          : <button type="button" className="quick-media-add" disabled={!!busy} onClick={()=>chooser.current?.click()}>
            <Icon name="image" size={16}/>Attach a photo or video</button>}
        {form.media && form.drop && !form.pick && <small className="quick-hint">The {form.media.kind==='video'?'video':'photo'} will be removed on Save. <button type="button" className="quick-link" disabled={!!busy} onClick={()=>setForm(f=>({...f,drop:false}))}>Keep it</button></small>}
        <small className="quick-hint">One photo (JPEG, PNG, WebP or GIF, up to 5 MB) or MP4 video (up to 16 MB). It is added to the message, with the text as its caption.</small>
        <input ref={chooser} type="file" hidden accept={QUICK_MEDIA_ACCEPT} aria-label="Choose a photo or video" onChange={choose}/>
      </div>
      {error && <p className="idle-error" role="alert">{error}</p>}
      <div className="idle-actions">
        <button type="button" className="idle-leave" disabled={!!busy} onClick={()=>{setForm(blank);setError('');}}>{form.id?'Cancel edit':'Clear'}</button>
        <button type="submit" className="idle-keep" disabled={!valid || !!busy} aria-busy={!!busy}>{busy==='upload'?'Uploading…':busy==='save'?'Saving…':form.id?'Save changes':'Add quick reply'}</button>
      </div>
    </form>
    <div className="quick-list-head"><h3>{replies?replies.length+' quick repl'+(replies.length===1?'y':'ies'):'Loading…'}</h3>
      {(replies?.length??0)>5 && <label className="cp-search"><Icon name="search" size={15}/><span className="idle-sr">Search quick replies</span>
        <input type="search" value={search} placeholder="Search" onChange={e=>setSearch(e.target.value)}/></label>}</div>
    {loadError && <p className="idle-error" role="alert">{loadError}</p>}
    <ul className="quick-list">
      {shown.map(reply=><li key={reply.id} className={form.id===reply.id?'editing':undefined}>
        <div><strong>/{reply.shortcut}</strong>{reply.media && <span className="quick-media-badge" title={reply.media.filename+' · '+sizeText(reply.media.size)}>
          <Icon name={reply.media.kind==='video'?'video':'image'} size={13}/>{reply.media.kind==='video'?'Video':'Photo'}</span>}
          {reply.message ? <p>{reply.message}</p> : <p className="quick-no-text">No text: sends the {reply.media?.kind==='video'?'video':'photo'} alone.</p>}
          {reply.by && <small>by {reply.by}{reply.updatedAt?' · '+new Date(reply.updatedAt).toLocaleDateString([],{day:'numeric',month:'short',year:'numeric'}):''}</small>}</div>
        {removing===reply.id
          ?<span className="quick-confirm"><button type="button" className="danger" disabled={!!busy} onClick={()=>remove(reply)}>{busy===reply.id?'Deleting…':'Delete'}</button><button type="button" disabled={!!busy} onClick={()=>setRemoving(null)}>Keep</button></span>
          :<span className="row-actions">
            <button type="button" className="row-icon" title="Edit" aria-label={'Edit /'+reply.shortcut} disabled={!!busy} onClick={()=>{setForm({...blank,id:reply.id,shortcut:reply.shortcut,message:reply.message,media:reply.media});setError('');first.current?.focus();}}><Icon name="edit" size={16}/></button>
            <button type="button" className="row-icon danger" title="Delete" aria-label={'Delete /'+reply.shortcut} disabled={!!busy} onClick={()=>setRemoving(reply.id)}><Icon name="trash" size={16}/></button>
          </span>}
      </li>)}
      {replies && !replies.length && <li className="quick-none">No quick replies yet. Add the ones you use in WhatsApp Business above.</li>}
      {replies && replies.length>0 && !shown.length && <li className="quick-none">Nothing matches “{search}”.</li>}
    </ul>
  </dialog>;
}

// The photo or video of the reply being edited: a file just chosen (`file`), or the saved one
// (`saved`, fetched for its preview through the same short cache as the chat uses).
function MediaCard({file,saved,session,replyId,note,busy,disabled,onReplace,onRemove}){
  const [src,setSrc]=useState('');const[failed,setFailed]=useState(false);
  const kind=file?(file.type.startsWith('video/')?'video':'image'):saved.kind;
  const name=file?file.name:saved.filename,size=file?file.size:saved.size;
  useEffect(()=>{
    let url='',gone=false;
    setSrc('');setFailed(false);
    if(file){url=URL.createObjectURL(file);setSrc(url);}
    else if(saved && replyId){
      quickMediaFile(session,{id:replyId,media:saved}).then(got=>{if(gone)return;url=URL.createObjectURL(got);setSrc(url);},()=>{if(!gone)setFailed(true);});
    }
    return ()=>{gone=true;if(url)URL.revokeObjectURL(url);};
  },[file,saved,session,replyId]);
  return <div className={'quick-media-card'+(busy?' busy':'')}>
    <div className="quick-media-preview">
      {src ? (kind==='video' ? <video src={src} muted playsInline controls preload="metadata"/> : <img src={src} alt=""/>)
        : <span className="quick-media-placeholder"><Icon name={kind==='video'?'video':'image'} size={22}/>{failed && <small>No preview</small>}</span>}
      {busy && <span className="quick-media-busy" role="status"><span className="quick-spinner" aria-hidden="true"/>Uploading…</span>}
    </div>
    <div className="quick-media-info">
      <strong title={name}>{name}</strong>
      <small>{kind==='video'?'Video':'Photo'} · {sizeText(size)}{note?' · '+note:''}</small>
      <span className="quick-media-actions">
        <button type="button" disabled={disabled} onClick={onReplace}><Icon name="refresh" size={14}/>Replace</button>
        <button type="button" className="danger" disabled={disabled} onClick={onRemove}><Icon name="trash" size={14}/>Remove</button>
      </span>
    </div>
  </div>;
}
