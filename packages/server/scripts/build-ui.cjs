
'use strict';
// Standalone browser build: never load operator .env files or hosted OAuth values.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
async function buildUi(root,out){
 const {build,runnerImport}=await import('vite');
 const react=(await import('@vitejs/plugin-react-swc')).default;
 const desktop=path.join(root,'packages/desktop-app'),packages=path.join(root,'packages');
 const {module:{consoleLocales}}=await runnerImport(path.join(desktop,'vite-console-locales.ts'));
 const aliases={
  react:fs.realpathSync(path.join(root,'node_modules/react')),
  'react-dom':fs.realpathSync(path.join(root,'node_modules/react-dom')),
  'highlight.js':path.join(root,'node_modules/highlight.js'),
  '@aglit-ai/runtime-api/provider/teams':path.join(packages,'runtime-api/provider/teams.cjs'),
  '@aglit-ai/runtime-api/provider/codex-voice-names':path.join(packages,'runtime-api/provider/codex-voice-names.cjs'),
  '@aglit-ai/runtime-api/provider/codex-voice':path.join(packages,'runtime-api/provider/codex-voice.cjs'),
  '@aglit-ai/crypto':path.join(packages,'crypto/src'),
  '@aglit-ai/shared-ui':path.join(packages,'shared-ui/src/index.ts'),
 };
 for(const name of ['browser-remote-session-client','mobile-remote-session-client','browser-remote-session-manager','browser-native-bootstrap','browser-device-identity'])aliases['@aglit-ai/public-api-client/'+name]=path.join(packages,'public-api-client/src',name+'.ts');
 aliases['@aglit-ai/public-api-client']=path.join(packages,'public-api-client/src/index.ts');
 for(const name of ['desktop-oauth-callback','customer-host-store'])aliases['@aglit-ai/host-setup-shared/'+name]=path.join(packages,'host-setup-shared/src/contracts',name+'.cjs');
 for(const name of ['device-control','device-metadata-refresh','pipeline-native-execution'])aliases['@aglit-ai/types/'+name]=path.join(packages,'types/src',name+'.ts');
 aliases['@aglit-ai/types/managed-message-hints.json']=path.join(packages,'types/src/managed-message-hints.json');
 aliases['@aglit-ai/types/generated']=path.join(packages,'types/src/generated');
 aliases['@aglit-ai/types']=path.join(packages,'types/src/index.ts');
 aliases['@/shared']=path.join(desktop,'shared');
 for(const name of ['components','hooks','pages','services','stores','types'])aliases['@/'+name]=path.join(packages,'runtime-ui/src',name);
 aliases['@']=path.join(packages,'runtime-ui/src');
 const inputs=new Set();
 const define={
  __AGLIT_STANDALONE_SERVER__:'true',
  __AGLIT_HOSTED_LOCAL_APP__:'true',__AGLIT_SUBDOMAIN_PROXY_PORT__:'window.location.port',
  'import.meta.env.VITE_PUBLIC_API_BASE_URL':'window.location.origin',
  'import.meta.env.VITE_API_BASE_URL':'window.location.origin',
  'import.meta.env.VITE_PUBLIC_CHAT_BASE_URL':'window.location.origin',
  'import.meta.env.VITE_APP_HOST':'window.location.origin',
  'import.meta.env.VITE_DOMAIN_NAME':'window.location.hostname',
  'import.meta.env.VITE_APP_SCHEME':'"aglit-ai"',
  'import.meta.env.VITE_GOOGLE_WEB_CLIENT_ID':'""',
  'import.meta.env.VITE_APPLE_CLIENT_ID':'""',
 };
 await build({configFile:false,envDir:false,envPrefix:[],root:desktop,base:'/remote-access/',publicDir:false,logLevel:'warn',
  plugins:[react(),consoleLocales(),{name:'server-ui-license-inputs',moduleParsed(info){inputs.add(info.id.split('?')[0]);}},{name:'server-remove-unused-firebase-default',enforce:'pre',transform(code,id){
   if(!id.replace(/\\/g,'/').includes('/@excalidraw/excalidraw/'))return null;
   return code.replace(/VITE_APP_FIREBASE_CONFIG\s*:\s*'[^']*'/g,"VITE_APP_FIREBASE_CONFIG:'{}'");
  }}],define,resolve:{dedupe:['react','react-dom'],extensions:['.mts','.ts','.tsx','.mjs','.js','.jsx','.json'],alias:aliases},
  oxc:{jsx:{development:false}},build:{outDir:path.join(out,'assets'),emptyOutDir:false,watch:null,sourcemap:false,reportCompressedSize:false,minify:true,rollupOptions:{input:path.join(desktop,'index.html')}}
 });
 for(const name of ['logo-icon.png','startup-triangle-overlay-vertical.svg']){
  const file=[path.join(desktop,'public',name),path.join(root,'packages/web-app/public',name)].find(p=>fs.existsSync(p));
  if(file)fs.copyFileSync(file,path.join(out,'assets',name));
 }
 const files={};
 function visit(dir){for(const row of fs.readdirSync(dir,{withFileTypes:true})){
  const file=path.join(dir,row.name);
  if(row.isDirectory())visit(file);else if(row.isFile()&&!row.isSymbolicLink())files[path.relative(out,file).split(path.sep).join('/')]=crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');else throw Error('UI links or special files rejected');
 }}
 visit(path.join(out,'assets'));
 fs.writeFileSync(path.join(out,'ui-manifest.json'),JSON.stringify({version:1,files}));
 return {base:root,inputs:[...inputs]};
}
module.exports={buildUi};
