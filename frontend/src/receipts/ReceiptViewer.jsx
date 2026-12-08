import {useEffect,useRef,useState} from 'react';
import Icon from '../components/Icon.jsx';
import {receiptUrl} from './receipt-image.js';
import './receipts.css';

// A stored payment receipt, opened on request: the picture is only downloaded now
// (never with a list or the history), kept as a local URL while open and released
// when closed. path: the server route of the picture (the owner's or the Super Admin's).
// The dialog's close and cancel events stop here, so a dialog around it stays open.
export default function ReceiptViewer({path,title='Payment receipt',subtitle,onClose}){
  const dialog=useRef(null);
  const [url,setUrl]=useState('');const[error,setError]=useState('');
  useEffect(()=>{const d=dialog.current;if(d&&!d.open)d.showModal();},[]);
  useEffect(()=>{
    let live=true,made='';
    setUrl('');setError('');
    receiptUrl(path).then(next=>{made=next;if(live)setUrl(next);else URL.revokeObjectURL(next);}).catch(err=>{if(live)setError(err.message);});
    return ()=>{live=false;if(made)URL.revokeObjectURL(made);};
  },[path]);
  return <dialog ref={dialog} className="idle-dialog receipt-dialog" aria-labelledby="receipt-title"
    onCancel={e=>e.stopPropagation()} onClose={e=>{e.stopPropagation();onClose();}}>
    <div className="receipt-head">
      <span className="receipt-head-icon" aria-hidden="true"><Icon name="document" size={18}/></span>
      <div><h2 id="receipt-title">{title}</h2>{subtitle&&<p>{subtitle}</p>}</div>
      <button type="button" className="receipt-close" aria-label="Close" onClick={()=>dialog.current?.close()}><Icon name="close" size={16}/></button>
    </div>
    <div className="receipt-view" aria-busy={!url&&!error}>
      {error?<p className="receipt-error" role="alert">{error}</p>
        :url?<img src={url} alt={title}/>
        :<span className="admin-spin" aria-label="Loading the receipt"/>}
    </div>
    {url&&<div className="receipt-foot">
      <a className="receipt-small" href={url} download="payment-receipt.jpg">Download</a>
      <a className="receipt-small" href={url} target="_blank" rel="noopener noreferrer">Open full size</a>
    </div>}
  </dialog>;
}
