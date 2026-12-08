import {useEffect,useRef,useState} from 'react';
import Icon from '../components/Icon.jsx';
import {shrinkReceipt,sizeText} from './receipt-image.js';
import './receipts.css';

// Choose a payment receipt (a photo or screenshot). It is shrunk here at once
// (receipt-image.js), so what is shown, and later sent, is the small JPEG.
// value: that Blob or null; onChange(blob|null). Nothing is sent from here.
export default function ReceiptPicker({value,onChange,disabled,label='Attach payment receipt',optional=true}){
  const input=useRef(null);
  const [busy,setBusy]=useState(false);const[error,setError]=useState('');const[url,setUrl]=useState('');
  useEffect(()=>{
    if(!value){setUrl('');return;}
    const made=URL.createObjectURL(value);setUrl(made);
    return ()=>URL.revokeObjectURL(made);
  },[value]);
  async function choose(event){
    const file=event.target.files?.[0];
    event.target.value='';
    if(!file)return;
    setBusy(true);setError('');
    try{onChange(await shrinkReceipt(file));}
    catch(err){setError(err.message);}
    finally{setBusy(false);}
  }
  const pick=()=>input.current?.click();
  return <div className="receipt-pick">
    <input ref={input} type="file" accept="image/*" hidden onChange={choose}/>
    {value?<div className="receipt-chosen">
      {url&&<img src={url} alt="" width={44} height={44}/>}
      <span><strong>Receipt attached</strong><small>{sizeText(value.size)} · sent with your request</small></span>
      <button type="button" className="receipt-small" disabled={disabled||busy} onClick={pick}>Change</button>
      <button type="button" className="receipt-small receipt-x" aria-label="Remove the receipt" disabled={disabled||busy} onClick={()=>onChange(null)}><Icon name="close" size={14}/></button>
    </div>
    :<button type="button" className="receipt-add" disabled={disabled||busy} onClick={pick}>
      <Icon name="clip" size={15}/>{busy?'Preparing the picture…':label}{optional&&!busy&&<small>optional</small>}</button>}
    {error&&<small className="receipt-error" role="alert">{error}</small>}
  </div>;
}
