import {inflateRawSync} from 'node:zlib';

// An .xlsx workbook is a zip. ExcelJS unpacks every file in it into memory, so a
// small upload that unpacks to gigabytes (a "zip bomb") could exhaust the server's
// memory and sign everyone out. Before a workbook reaches ExcelJS, each entry is
// unpacked here with a hard cap on the output, whatever sizes the zip claims.
// Throws an Error with status 422 (unreadable) or 413 (too large) when the workbook is not acceptable.
const reject=(status,message)=>Object.assign(new Error(message),{status});

export function checkWorkbookSize(bytes,{maxTotal=50*1024*1024,maxEntries=2000}={}){
  const buf=Buffer.isBuffer(bytes)?bytes:Buffer.from(bytes);
  const unreadable=()=>reject(422,'Could not read this workbook. Upload an Excel .xlsx file.');
  // End of central directory: within the last 64 KiB + 22 bytes.
  let end=-1;
  for(let i=buf.length-22;i>=Math.max(0,buf.length-65557);i--)if(buf.readUInt32LE(i)===0x06054b50){end=i;break;}
  if(end<0)throw unreadable();
  const entries=buf.readUInt16LE(end+10),directory=buf.readUInt32LE(end+16);
  if(entries===0xffff || directory===0xffffffff)throw reject(413,'This workbook is too large. Split it into smaller files.');
  if(entries>maxEntries)throw reject(413,'This workbook has too many parts. Save it again from Excel, or split it.');
  let at=directory,left=maxTotal;
  for(let n=0;n<entries;n++){
    if(at+46>buf.length || buf.readUInt32LE(at)!==0x02014b50)throw unreadable();
    const method=buf.readUInt16LE(at+10),packed=buf.readUInt32LE(at+20);
    const nameLength=buf.readUInt16LE(at+28),extraLength=buf.readUInt16LE(at+30),commentLength=buf.readUInt16LE(at+32);
    const local=buf.readUInt32LE(at+42);
    if(packed===0xffffffff || local===0xffffffff)throw reject(413,'This workbook is too large. Split it into smaller files.');
    if(local+30>buf.length || buf.readUInt32LE(local)!==0x04034b50)throw unreadable();
    const start=local+30+buf.readUInt16LE(local+26)+buf.readUInt16LE(local+28);
    if(start+packed>buf.length)throw unreadable();
    const data=buf.subarray(start,start+packed);
    let size;
    if(method===0)size=data.length;
    else if(method===8){
      try{size=inflateRawSync(data,{maxOutputLength:left+1}).length;}
      catch(error){if(error?.code==='ERR_BUFFER_TOO_LARGE' || error instanceof RangeError)throw reject(413,'This workbook unpacks to more than '+Math.round(maxTotal/1048576)+' MB. Split it into smaller files.');throw unreadable();}
    }else throw unreadable();
    left-=size;
    if(left<0)throw reject(413,'This workbook unpacks to more than '+Math.round(maxTotal/1048576)+' MB. Split it into smaller files.');
    at+=46+nameLength+extraLength+commentLength;
  }
}
