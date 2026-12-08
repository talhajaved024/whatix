// Web addresses in a message become links that open in a new tab (customer chats,
// the pop-up chat windows and team chat).
// - Only http and https addresses, and ones starting with "www.", are linked. The
//   address is parsed first: anything else (javascript:, data:, a malformed one)
//   stays plain text, and so does one carrying a user name or password, which is
//   how "https://bank.com@evil.example" hides where it really goes.
// - The link shows exactly the text that was written; nothing is fetched to preview it.
// - noopener/noreferrer: the opened page gets no handle on this window and is not
//   told the Whatix address it came from.
// Phone numbers (phone-links.js: Pakistani mobiles however written, others with +)
// become buttons that open a chat with that number here (openNumber, App.jsx). A number
// inside a web address stays part of the address.
import {findPhones,MAY_HAVE_PHONE,openNumber} from './phone-links.js';
const pattern=/\b(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;
const MAX_LENGTH=2000;

function target(written){
  if(written.length>MAX_LENGTH)return null;
  try{
    const url=new URL(/^www\./i.test(written)?'https://'+written:written);
    if(url.protocol!=='http:' && url.protocol!=='https:')return null;
    if(url.username || url.password || !url.hostname.includes('.'))return null;
    return url.href;
  }catch{return null;}
}

const phoneButton=(key,written,phone)=><button key={key} type="button" className="msg-phone" title={'Open a chat with +'+phone}
  aria-label={'Open a chat with +'+phone} onClick={event=>{event.stopPropagation();openNumber(phone);}}>{written}</button>;
// Text with its addresses and phone numbers as links: the text itself when it has none
// (so callers that compare or measure strings are unaffected), else an array of strings and links.
export function linkify(text){
  if(typeof text!=='string' || text.length<5)return text;
  const urls=/https?:\/\/|www\./i.test(text),phones=MAY_HAVE_PHONE.test(text);
  if(!urls && !phones)return text;
  const parts=[];
  let last=0;
  // Phone numbers in the plain text from `from` to `to` (between addresses).
  const addPhones=(from,to)=>{
    if(!phones)return;
    for(const found of findPhones(text.slice(from,to))){
      const at=from+found.index;
      if(at>last)parts.push(text.slice(last,at));
      parts.push(phoneButton('p'+at,found.written,found.phone));
      last=at+found.written.length;
    }
  };
  for(const match of urls?text.matchAll(pattern):[]){
    let written=match[0];
    // Punctuation that ends the sentence, not the address; a closing bracket only when it was never opened.
    for(;;){
      const end=written.at(-1);
      if(/[.,;:!?…'"]/.test(end) || (end===')' && !written.includes('(')) || (end===']' && !written.includes('[')))written=written.slice(0,-1);
      else break;
    }
    const href=target(written);
    if(!href)continue;
    addPhones(last,match.index);
    if(match.index>last)parts.push(text.slice(last,match.index));
    parts.push(<a key={match.index} className="msg-link" href={href} target="_blank" rel="noopener noreferrer nofollow">{written}</a>);
    last=match.index+written.length;
  }
  addPhones(last,text.length);
  if(!parts.length)return text;
  if(last<text.length)parts.push(text.slice(last));
  return parts;
}
