import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';

// Content-Security-Policy for the built app (production only: the dev server
// injects inline scripts). Scripts and connections stay on this site; images
// and media may also come from https (WhatsApp profile photos, media links)
// and from blob:/data: (local previews, voice notes). frame-ancestors cannot
// be set from a <meta> tag: the web server adds it (deploy/reference/Caddyfile).
export const contentSecurityPolicy=["default-src 'self'","script-src 'self'","style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:","media-src 'self' data: blob: https:","font-src 'self' data:",
  "connect-src 'self' wss:","frame-src 'self'","worker-src 'self' blob:","object-src 'none'","base-uri 'none'","form-action 'self'"].join('; ');
const securityPolicy={name:'whatix-security-policy',apply:'build',
  transformIndexHtml:html=>html.replace('<meta charset="UTF-8" />','<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="'+contentSecurityPolicy+'" />\n    <meta name="referrer" content="no-referrer" />')};

// Each production build gets its own ID (10 December 2026): compiled into the app as
// __WHATIX_BUILD__ and written beside it as /version.json. An open tab compares the two
// (src/NewerBuild.jsx) and offers a reload once a newer frontend is deployed. A rebuild of
// unchanged files in Docker reuses its cached layer, so the ID, and no notice is shown.
// The dev server uses 'dev', which never checks.
const buildId=Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,8);
const buildVersion={name:'whatix-build-version',
  config:(_config,{command})=>({define:{__WHATIX_BUILD__:JSON.stringify(command==='build'?buildId:'dev')}}),
  generateBundle(){this.emitFile({type:'asset',fileName:'version.json',source:JSON.stringify({build:buildId})});}};

// ws:true also forwards the team-chat WebSocket (/api/team-chat) to the backend.
export default defineConfig({plugins:[react(),securityPolicy,buildVersion],server:{port:5173,proxy:{'/api':{target:'http://127.0.0.1:8080',changeOrigin:true,ws:true}}}});
