import {authorizedFetch} from '../auth.js';

// Payment receipts (server: receipts.js, subscriptions.js). A photo or screenshot is
// shrunk here before it is sent, so the server stores and serves a small JPEG:
// - At most MAX_SIDE pixels on its longest side, JPEG at falling quality until it is
//   under TARGET bytes (a phone photo of a receipt: typically 150-350 KB). Text stays
//   readable at that size.
// - Redrawn on a canvas, so its metadata (location, camera) is not sent, and a
//   transparent screenshot gets a white background.
// - Turned the right way up (the photo's orientation tag) before it is drawn.
// Formats the browser cannot open (HEIC on some browsers, PDF) are refused with a
// message to send a JPEG or PNG instead.
const MAX_SIDE=1600,TARGET=700*1024,LIMIT=1536*1024,MAX_INPUT=30*1024*1024;
const STEPS=[[MAX_SIDE,0.82],[1400,0.74],[1200,0.66],[1000,0.6]];
async function decode(file){
  if(typeof createImageBitmap==='function'){
    try{return await createImageBitmap(file,{imageOrientation:'from-image'});}catch{ /* try an <img> */ }
  }
  const url=URL.createObjectURL(file);
  try{
    const img=new Image();img.decoding='async';img.src=url;
    await img.decode();
    return img;
  }finally{setTimeout(()=>URL.revokeObjectURL(url),0);}
}
const toBlob=(canvas,quality)=>new Promise(done=>canvas.toBlob(done,'image/jpeg',quality));
export async function shrinkReceipt(file){
  if(!file)throw new Error('Choose a picture of the receipt.');
  if(file.size>MAX_INPUT)throw new Error('That file is too large. Choose a photo or screenshot of the receipt.');
  if(file.type && !file.type.startsWith('image/'))throw new Error('Choose a picture (JPEG or PNG) of the receipt.');
  let picture;
  try{picture=await decode(file);}
  catch{throw new Error('This picture cannot be opened here. Send it as a JPEG or PNG.');}
  try{
    const width=picture.width||picture.naturalWidth,height=picture.height||picture.naturalHeight;
    if(!width || !height)throw new Error('This picture cannot be opened here. Send it as a JPEG or PNG.');
    let last=null;
    for(const [side,quality] of STEPS){
      const scale=Math.min(1,side/Math.max(width,height));
      const canvas=document.createElement('canvas');
      canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));
      const ctx=canvas.getContext('2d');
      ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(picture,0,0,canvas.width,canvas.height);
      last=await toBlob(canvas,quality);
      canvas.width=canvas.height=0;   // frees the pixels at once on low-memory phones
      if(last && last.size<=TARGET)return last;
    }
    if(last && last.size<=LIMIT)return last;
    throw new Error('This picture is too detailed to send. Try a screenshot or a closer photo of the receipt.');
  }finally{picture.close?.();}
}
export const sizeText=bytes=>bytes>=1048576?(bytes/1048576).toFixed(1)+' MB':Math.max(1,Math.round(bytes/1024))+' KB';
// PUT the picture to `path` (raw bytes, no base64). headers: extra ones (the sign-in ticket).
// plain: send it without the app's session (the sign-in screen). Answers the JSON body, or null (204).
export async function putReceipt(path,blob,{headers={},plain=false}={}){
  let response;
  const init={method:'PUT',cache:'no-store',headers:{'Content-Type':blob.type||'image/jpeg',...headers},body:blob};
  try{response=plain?await fetch(path,{...init,credentials:'same-origin'}):await authorizedFetch(path,init);}
  catch{throw new Error('Could not reach the server. Check your connection and try again.');}
  const body=response.status===204?null:await response.json().catch(()=>null);
  if(!response.ok)throw new Error(typeof body?.error==='string'?body.error:'The receipt could not be sent (HTTP '+response.status+').');
  return body;
}
// The picture of a stored receipt, as a local URL for an <img> (revoke it when done).
export async function receiptUrl(path){
  let response;
  try{response=await authorizedFetch(path,{cache:'no-store'});}
  catch{throw new Error('Could not reach the server. Check your connection and try again.');}
  if(!response.ok){
    const body=await response.json().catch(()=>null);
    throw new Error(typeof body?.error==='string'?body.error:'The receipt could not be loaded (HTTP '+response.status+').');
  }
  return URL.createObjectURL(await response.blob());
}
