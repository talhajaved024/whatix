// Creates a key for the sending API (src/external-api.js): `npm run api-key`.
//
// The KEY goes to the other application only (its server-side settings; never into a
// web page, a mobile app or a repository). Whatix keeps only the SHA-256 DIGEST: put it
// in EXTERNAL_API_KEY_SHA256 on the server. To rotate, list the new digest beside the
// old one (comma-separated), move the other application to the new key, then remove the
// old digest. Lost keys cannot be recovered: make a new one.
import {generateApiKey} from '../src/external-api.js';

const {key,hash}=generateApiKey();
console.log('API key (give it to the other application, shown only now):');
console.log('  '+key);
console.log('');
console.log('For the Whatix server settings:');
console.log('  EXTERNAL_API_KEY_SHA256='+hash);
