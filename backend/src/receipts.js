import express from 'express';

// Payment receipts (subscriptions.js): a photo or screenshot of a payment, sent by a
// realm's owner with their renewal request or filed by the Super Admin on a paid
// history entry. Kept small and safe:
// - The browser shrinks the picture before sending it (frontend receipt-image.js: at
//   most 1600 px, JPEG), so a receipt is usually 100-300 KB. The server takes the raw
//   bytes (no base64), at most MAX_BYTES, and only on the receipt routes.
// - Only JPEG, PNG and WebP, recognised by their first bytes (never by the type the
//   sender claims), so nothing else (SVG, HTML) can be stored and served as a picture.
// - The picture's size is read from its header without decoding it. One larger than
//   MAX_SIDE either way is refused, so a crafted file cannot make the viewer's browser
//   decode a gigantic image.
// - It is served only to the Super Admin and to the realm's owner, never cached
//   (no-store), never readable by another site (Cross-Origin-Resource-Policy), and
//   shown inline, not run (nosniff, the API's default-src 'none').
export const MAX_BYTES=1536*1024;
export const MAX_SIDE=6000;
const fail=(status,message)=>Object.assign(Error(message),{status});
const EXTENSIONS={'image/jpeg':'.jpg','image/png':'.png','image/webp':'.webp'};

// {mime, width, height} of a JPEG, PNG or WebP, or null when the bytes are not one.
export function imageInfo(buf){
  if(!Buffer.isBuffer(buf) || buf.length<32)return null;
  if(buf.readUInt32BE(0)===0x89504e47 && buf.readUInt32BE(4)===0x0d0a1a0a && buf.toString('ascii',12,16)==='IHDR')
    return {mime:'image/png',width:buf.readUInt32BE(16),height:buf.readUInt32BE(20)};
  if(buf.toString('ascii',0,4)==='RIFF' && buf.toString('ascii',8,12)==='WEBP'){
    const chunk=buf.toString('ascii',12,16);
    if(chunk==='VP8 ' && buf.length>=30)return {mime:'image/webp',width:buf.readUInt16LE(26)&0x3fff,height:buf.readUInt16LE(28)&0x3fff};
    if(chunk==='VP8L' && buf.length>=25 && buf[20]===0x2f){const bits=buf.readUInt32LE(21);return {mime:'image/webp',width:(bits&0x3fff)+1,height:((bits>>>14)&0x3fff)+1};}
    if(chunk==='VP8X' && buf.length>=30)return {mime:'image/webp',width:1+buf.readUIntLE(24,3),height:1+buf.readUIntLE(27,3)};
    return null;
  }
  if(buf[0]===0xff && buf[1]===0xd8 && buf[2]===0xff){
    // Walk the segments to the frame header (SOF0-SOF15, not DHT/JPG/DAC).
    let at=2;
    while(at+9<buf.length){
      if(buf[at]!==0xff){return null;}
      const marker=buf[at+1];
      if(marker===0xff){at++;continue;}                       // fill byte
      if(marker===0xd8 || (marker>=0xd0 && marker<=0xd7)){at+=2;continue;}
      if(marker===0xd9 || marker===0xda)return null;          // image data before any frame header
      const length=buf.readUInt16BE(at+2);
      if(length<2)return null;
      if(marker>=0xc0 && marker<=0xcf && ![0xc4,0xc8,0xcc].includes(marker))
        return {mime:'image/jpeg',width:buf.readUInt16BE(at+7),height:buf.readUInt16BE(at+5)};
      at+=2+length;
    }
  }
  return null;
}
// The receipt as stored: {mime, width, height, data}, or a 400 that says what is wrong.
export function receiptImage(buf){
  if(!Buffer.isBuffer(buf) || !buf.length)throw fail(400,'Attach the receipt as a JPEG, PNG or WebP picture.');
  if(buf.length>MAX_BYTES)throw fail(413,'The receipt picture is too large (at most 1.5 MB).');
  const info=imageInfo(buf);
  if(!info)throw fail(400,'The receipt must be a JPEG, PNG or WebP picture.');
  if(!(info.width>0 && info.height>0) || info.width>MAX_SIDE || info.height>MAX_SIDE)throw fail(400,'The receipt picture is too large: at most '+MAX_SIDE+' pixels each way.');
  return {...info,data:buf};
}
// The raw picture as req.body (a Buffer), on the receipt routes only. A body that is
// too large is refused before it is read in full.
const raw=express.raw({type:['image/jpeg','image/png','image/webp'],limit:MAX_BYTES});
export function receiptBody(req,res,next){
  raw(req,res,err=>{
    if(!err)return next();
    res.status(err.status===413?413:400).json({error:err.status===413?'The receipt picture is too large (at most 1.5 MB).':'The receipt could not be read.'});
  });
}
// row: {id, mime, size, data}. Never cached: a receipt is a financial paper.
export function sendReceipt(res,row){
  res.set({'Content-Type':row.mime,'Content-Length':String(row.size),'Cache-Control':'private, no-store',
    'Content-Disposition':'inline; filename="receipt-'+row.id+(EXTENSIONS[row.mime]??'')+'"',
    'Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff'});
  res.end(row.data);
}
