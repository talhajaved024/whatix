// Contact profile photos of one inbox, remembered for a few minutes.
//
// Every row with an avatar that scrolls into view (the chat list, the Assign
// Contacts popup) asks for its photo, and a browser asks again every two
// minutes while the row stays on screen. Each of those used to be one WAHA
// call, per admin and per tab. Now WAHA is asked once per contact per `ttlMs`,
// whoever asks, and requests arriving together share one lookup.
//
// - `lookup(chatId)` resolves with the photo's address, or null when the contact
//   has no photo to show. It throws when WAHA could not answer: that is not
//   remembered, so the next request tries again.
// - "No photo" is remembered like a photo: most contacts have none to show.
// - Number isolation: the answers belong to the phone the session is paired to
//   (`account`). Another phone on the same session name, or reset() (the number
//   was removed), starts from nothing, and a lookup still under way for the old
//   phone is not kept.
// - At most `max` contacts are held; the oldest answer goes first.
export function profilePhotos({lookup,ttlMs=5*60*1000,max=5000,now=Date.now}){
  const known=new Map(),asking=new Map();   // chatId -> {url, at} ; chatId -> promise
  let gen=0,owner;
  function reset(){gen++;known.clear();asking.clear();}
  async function get(chatId,account){
    if(owner!==undefined && owner!==account)reset();
    owner=account;
    const hit=known.get(chatId);
    if(hit && now()-hit.at<ttlMs)return hit.url;
    let pending=asking.get(chatId);
    if(pending)return pending;
    const startedGen=gen;
    pending=(async()=>{
      const url=await lookup(chatId);
      if(startedGen===gen){
        known.delete(chatId);
        if(known.size>=max)known.delete(known.keys().next().value);
        known.set(chatId,{url,at:now()});
      }
      return url;
    })().finally(()=>{if(asking.get(chatId)===pending)asking.delete(chatId);});
    asking.set(chatId,pending);
    return pending;
  }
  return {get,reset,get size(){return known.size;}};
}
