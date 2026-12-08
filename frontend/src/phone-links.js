// Phone numbers in message text (linkify.jsx), and the request to open a chat with one.
// Found without a phone library, so the main bundle stays small:
// - Pakistani mobiles however people write them: 03214567895, 0321-4567895,
//   0321 4567895, +92 321 4567895, 0092 321 4567895, 923214567895.
// - Any other number only when written with "+" (8 to 15 digits, as WhatsApp numbers are).
//   A bare run of digits (an order number, an amount, a CNIC) is left alone.
// - Spaces and dashes may separate the groups; dots never (decimals, dates).
// - The number must stand on its own: not glued to letters or longer digit runs.
// The phone is returned as WhatsApp wants it: country code and number, digits only.
const PK_MOBILE=String.raw`(?:\+ ?92|0092|92|0)[ -]?3\d{2}[ -]?\d{7}`;
const WITH_PLUS=String.raw`\+[1-9][\d -]{6,17}\d`;
// The character before is captured (no lookbehind: older Safari cannot parse one).
const pattern=new RegExp(String.raw`(^|[^\w+])(${PK_MOBILE}|${WITH_PLUS})(?![\d\w])`,'g');
export const MAY_HAVE_PHONE=/\+ ?[1-9]|\d{7}/;
// "03214567895" -> "923214567895"; "00923..." -> "923..."; "+44 20 ..." -> "4420...".
export function phoneDigits(written){
  let digits=written.replace(/\D/g,'');
  if(digits.startsWith('00'))digits=digits.slice(2);
  else if(digits.startsWith('0'))digits='92'+digits.slice(1);
  return /^[1-9]\d{7,14}$/.test(digits)?digits:null;
}
// [{index, written, phone}] in the order they appear.
export function findPhones(text){
  if(typeof text!=='string' || !MAY_HAVE_PHONE.test(text))return [];
  const found=[];
  for(const match of text.matchAll(pattern)){
    const written=match[2].trimEnd(),phone=phoneDigits(written);
    if(phone)found.push({index:match.index+match[1].length,written,phone});
  }
  return found;
}
// A number pressed in a message: the open chat view takes it (App.jsx), whichever
// window the message was in (customer chat, pop-up chat, team chat).
export const OPEN_NUMBER='whatix:open-number';
export const openNumber=phone=>window.dispatchEvent(new CustomEvent(OPEN_NUMBER,{detail:{phone}}));
