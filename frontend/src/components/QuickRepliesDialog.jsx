import {useEffect,useRef,useState} from 'react';
import Icon from './Icon.jsx';
import {QUICK_MEDIA_ACCEPT,QUICK_MEDIA_MAX,filesText,quickApi,quickFileProblem,quickMediaFile,sizeText,useQuickReplies} from '../quick-replies.js';
import '../campaigns.css';
import '../crm.css';
import './quick-replies.css';

// Admins: the open WhatsApp number's quick replies. Add, change and delete; each
// is a shortcut (typed after "/") and the message it inserts. Loaded on demand.
// A reply may also carry photos and videos, up to QUICK_MEDIA_MAX, sent in the order shown
// (several can be chosen at once; each is checked here first: type, size, pixels). They show
// as tiles; a saved one can be marked for removal (and kept again) before saving. Saving
// writes the text first (with withMedia when there is no text), then uploads the new files
// one at a time as raw bytes, then removes the marked ones (uploads first, so a reply with no
// text is never left empty). If anything fails the dialog stays on that reply with what is
// left to do, and Save carries on from there.
const SHORTCUT=/^[\p{L}\p{N}_-]{1,25}$/u;
// files: the saved reply's photos and videos ({id,kind,mime,size,filename}); drops: IDs of
// saved ones to remove on Save; picks: files chosen now, [{key, file}], in order.
const blank={id:null,shortcut:'',message:'',files:[],drops:[],picks:[]};
let pickCount=0;
export default function QuickRepliesDialog({session,onClose}){
  const dialog=useRef(null),first=useRef(null),chooser=useRef(null);
  const {replies,error:loadError,load}=useQuickReplies(session);
  const [form,setForm]=useState(blank);const[busy,setBusy]=useState('');const[error,setError]=useState('');const[search,setSearch]=useState('');
  const [removing,setRemoving]=useState(null);
  // While saving: the pick being uploaded, and "2 of 5".
  const [progress,setProgress]=useState(null);
  // A reply created without text whose files have not been uploaded yet: deleted if the dialog
  // closes before an upload succeeds, so no empty reply is left behind.
  const orphan=useRef(null);
  useEffect(()=>{const d=dialog.current;if(d && !d.open)d.showModal();load(true);},[load]);
  useEffect(()=>()=>{if(orphan.current)quickApi.remove(session,orphan.current).catch(()=>{});},[session]);
  const shortcut=form.shortcut.trim().replace(/^\//,'');
  const kept=form.files.filter(file=>!form.drops.includes(file.id));
  const count=kept.length+form.picks.length;
  const hasMedia=count>0;
  const hasText=form.message.trim().length>0;
  const valid=SHORTCUT.test(shortcut) && (hasText || hasMedia) && form.message.length<=2000;
  async function choose(event){
    const chosen=[...(event.target.files??[])];
    event.target.value='';
    if(!chosen.length)return;
    setError('');
    const room=QUICK_MEDIA_MAX-count,problems=[],added=[];
    for(const file of chosen){
      if(added.length>=room){problems.push(file.name+': only '+QUICK_MEDIA_MAX+' photos and videos fit on one quick reply');continue;}
      const problem=await quickFileProblem(file);
      if(problem)problems.push(file.name+': '+problem);
      else added.push({key:'pick'+(++pickCount),file});
    }
    if(added.length)setForm(f=>({...f,picks:[...f.picks,...added].slice(0,QUICK_MEDIA_MAX-f.files.filter(x=>!f.drops.includes(x.id)).length)}));
    if(problems.length)setError((problems.length===1?'Not added: ':problems.length+' files were not added. ')+problems.join(' · '));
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
        if(form.picks.length && !hasText)orphan.current=id;
        // From here on this form edits the saved reply, so a retry never adds it twice.
        setForm(f=>({...f,id}));
      }
    }catch(err){setError(err.message);setBusy('');return;}
    let step='upload',touched=false;
    try{
      setBusy('upload');
      const picks=form.picks;
      for(let i=0;i<picks.length;i++){
        setProgress({key:picks[i].key,text:(i+1)+' of '+picks.length});
        const saved=await quickApi.addFile(session,id,picks[i].file,{quiet:true});
        touched=true;
        if(orphan.current===id)orphan.current=null;
        setForm(f=>({...f,files:saved?.files??f.files,picks:f.picks.filter(p=>p.key!==picks[i].key)}));
      }
      step='remove';setProgress(null);
      for(const fileId of form.drops){
        try{await quickApi.removeFile(session,id,fileId,{quiet:true});}
        catch(err){if(err.status!==404)throw err;}   // already gone: nothing left to do
        touched=true;
        setForm(f=>({...f,files:f.files.filter(file=>file.id!==fileId),drops:f.drops.filter(d=>d!==fileId)}));
      }
      setForm(blank);first.current?.focus();
    }catch(err){
      setError((step==='upload'?'The text was saved, but a photo or video could not be uploaded: ':'The text was saved, but a photo or video could not be removed: ')+err.message+' Press Save to carry on.');
    }finally{setBusy('');setProgress(null);if(touched)quickApi.changed(session);}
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
      <label><span>Message</span><textarea rows={3} maxLength={2000} required={!hasMedia} value={form.message} placeholder={hasMedia?'Optional: the caption sent with the first photo or video':'Thank you for contacting us! We will get back to you shortly.'}
        onChange={e=>setForm(f=>({...f,message:e.target.value}))}/><small className="quick-hint">{form.message.length} / 2000{hasMedia?' · optional with a photo or video':''}</small></label>
      <div className="quick-media-field" role="group" aria-label="Photos and videos">
        <span className="quick-media-title">Photos and videos <small>(optional{count?' · '+count+' of '+QUICK_MEDIA_MAX:''})</small></span>
        {(form.files.length>0 || form.picks.length>0) && <ol className="quick-media-tiles">
          {form.files.map(file=><MediaTile key={file.id} saved={file} session={session} replyId={form.id} dropped={form.drops.includes(file.id)} disabled={!!busy}
            onRemove={()=>setForm(f=>({...f,drops:[...f.drops,file.id]}))}
            onKeep={count<QUICK_MEDIA_MAX?()=>setForm(f=>({...f,drops:f.drops.filter(d=>d!==file.id)})):null}/>)}
          {form.picks.map(pick=><MediaTile key={pick.key} file={pick.file} busy={progress?.key===pick.key} disabled={!!busy}
            onRemove={()=>setForm(f=>({...f,picks:f.picks.filter(p=>p.key!==pick.key)}))}/>)}
        </ol>}
        {count<QUICK_MEDIA_MAX && <button type="button" className="quick-media-add" disabled={!!busy} onClick={()=>chooser.current?.click()}>
          <Icon name="image" size={16}/>{count?'Add more photos or videos':'Attach photos or videos'}</button>}
        {form.drops.length>0 && <small className="quick-hint">{form.drops.length===1?'One is':form.drops.length+' are'} removed on Save.</small>}
        <small className="quick-hint">Up to {QUICK_MEDIA_MAX}: photos (JPEG, PNG, WebP or GIF, up to 5 MB each) and MP4 videos (up to 16 MB each). Choose several at once.
          They are added to the message in this order, the text as the first one’s caption.</small>
        <input ref={chooser} type="file" hidden multiple accept={QUICK_MEDIA_ACCEPT} aria-label="Choose photos or videos" onChange={choose}/>
      </div>
      {error && <p className="idle-error" role="alert">{error}</p>}
      <div className="idle-actions">
        <button type="button" className="idle-leave" disabled={!!busy} onClick={()=>{setForm(blank);setError('');}}>{form.id?'Cancel edit':'Clear'}</button>
        <button type="submit" className="idle-keep" disabled={!valid || !!busy} aria-busy={!!busy}>{busy==='upload'?'Uploading'+(progress?' '+progress.text:'')+'…':busy==='save'?'Saving…':form.id?'Save changes':'Add quick reply'}</button>
      </div>
    </form>
    <div className="quick-list-head"><h3>{replies?replies.length+' quick repl'+(replies.length===1?'y':'ies'):'Loading…'}</h3>
      {(replies?.length??0)>5 && <label className="cp-search"><Icon name="search" size={15}/><span className="idle-sr">Search quick replies</span>
        <input type="search" value={search} placeholder="Search" onChange={e=>setSearch(e.target.value)}/></label>}</div>
    {loadError && <p className="idle-error" role="alert">{loadError}</p>}
    <ul className="quick-list">
      {shown.map(reply=><li key={reply.id} className={form.id===reply.id?'editing':undefined}>
        <div><strong>/{reply.shortcut}</strong>{reply.files.length>0 && <span className="quick-media-badge" title={reply.files.map(file=>file.filename+' · '+sizeText(file.size)).join('\n')}>
          <Icon name={reply.files.every(file=>file.kind==='video')?'video':'image'} size={13}/>{(f=>f.charAt(0).toUpperCase()+f.slice(1))(filesText(reply.files))}</span>}
          {reply.message ? <p>{reply.message}</p> : <p className="quick-no-text">No text: sends the {filesText(reply.files).replace(/^an? /,'')} alone.</p>}
          {reply.by && <small>by {reply.by}{reply.updatedAt?' · '+new Date(reply.updatedAt).toLocaleDateString([],{day:'numeric',month:'short',year:'numeric'}):''}</small>}</div>
        {removing===reply.id
          ?<span className="quick-confirm"><button type="button" className="danger" disabled={!!busy} onClick={()=>remove(reply)}>{busy===reply.id?'Deleting…':'Delete'}</button><button type="button" disabled={!!busy} onClick={()=>setRemoving(null)}>Keep</button></span>
          :<span className="row-actions">
            <button type="button" className="row-icon" title="Edit" aria-label={'Edit /'+reply.shortcut} disabled={!!busy} onClick={()=>{setForm({...blank,id:reply.id,shortcut:reply.shortcut,message:reply.message,files:reply.files});setError('');first.current?.focus();}}><Icon name="edit" size={16}/></button>
            <button type="button" className="row-icon danger" title="Delete" aria-label={'Delete /'+reply.shortcut} disabled={!!busy} onClick={()=>setRemoving(reply.id)}><Icon name="trash" size={16}/></button>
          </span>}
      </li>)}
      {replies && !replies.length && <li className="quick-none">No quick replies yet. Add the ones you use in WhatsApp Business above.</li>}
      {replies && replies.length>0 && !shown.length && <li className="quick-none">Nothing matches “{search}”.</li>}
    </ul>
  </dialog>;
}

// One photo or video of the reply being edited: a file just chosen (`file`, previewed from the
// computer), or a saved one (`saved`). A saved photo up to PREVIEW_BYTES is fetched for its
// preview at once; a larger one or a video only when "Preview" is pressed, so opening a reply
// with ten videos does not download them all. The fetch shares the chat's short cache.
const PREVIEW_BYTES=1.5*1024*1024;
function MediaTile({file,saved,session,replyId,busy,dropped,disabled,onRemove,onKeep}){
  const kind=file?(file.type.startsWith('video/')?'video':'image'):saved.kind;
  const name=file?file.name:saved.filename,size=file?file.size:saved.size;
  const [asked,setAsked]=useState(!file && kind==='image' && size<=PREVIEW_BYTES);
  const [src,setSrc]=useState('');const[failed,setFailed]=useState(false);
  useEffect(()=>{
    let url='',gone=false;
    setSrc('');setFailed(false);
    if(file){url=URL.createObjectURL(file);setSrc(url);}
    else if(saved && replyId && asked){
      quickMediaFile(session,replyId,saved).then(got=>{if(gone)return;url=URL.createObjectURL(got);setSrc(url);},()=>{if(!gone)setFailed(true);});
    }
    return ()=>{gone=true;if(url)URL.revokeObjectURL(url);};
  },[file,saved,session,replyId,asked]);
  const noun=kind==='video'?'video':'photo';
  return <li className={'quick-media-tile'+(busy?' busy':'')+(dropped?' dropped':'')}>
    <div className="quick-media-preview">
      {src ? (kind==='video' ? <video src={src} muted playsInline controls preload="metadata"/> : <img src={src} alt=""/>)
        : <span className="quick-media-placeholder"><Icon name={kind==='video'?'video':'image'} size={20}/>
          {failed ? <small>No preview</small> : !asked && !file && <button type="button" className="quick-link" onClick={()=>setAsked(true)}>Preview</button>}</span>}
      {busy && <span className="quick-media-busy" role="status"><span className="quick-spinner" aria-hidden="true"/>Uploading…</span>}
      {dropped
        ? onKeep && <button type="button" className="quick-media-keep" disabled={disabled} onClick={onKeep}>Keep</button>
        : <button type="button" className="quick-media-remove" aria-label={'Remove '+name} title={'Remove this '+noun} disabled={disabled} onClick={onRemove}><Icon name="close" size={13}/></button>}
    </div>
    <span className="quick-media-name" title={name}>{name}</span>
    <small>{dropped?'Removed on Save':(kind==='video'?'Video':'Photo')+' · '+sizeText(size)+(file?' · new':'')}</small>
  </li>;
}
