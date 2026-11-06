#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync,execFileSync}=require('node:child_process');
const {ORIGIN,digest,privateJson}=require('./runtime.cjs');
async function prepare(){
 const root=path.resolve(__dirname,'../..');
 const sourceSha=await require('../deploy/verify-public-api-release-source.cjs').verifyReleaseSource(root);
 const registration=privateJson(path.join(os.homedir(),'.aglit-ai/staging/public-config.json'));
 if(Object.keys(registration).sort().join(',')!=='appleClientId,googleLoginWebClientId,googleToolsWebClientId,origin,version'||registration.version!==1||registration.origin!==ORIGIN||registration.appleClientId!=='ai.aglit.signin.staging'||
  ![registration.googleLoginWebClientId,registration.googleToolsWebClientId].every(value=>typeof value==='string'&&/^[0-9]+-[a-zA-Z0-9-]+\.apps\.googleusercontent\.com$/.test(value))||registration.googleLoginWebClientId===registration.googleToolsWebClientId)throw Error('Explicit distinct staging public OAuth registrations required');
 const output=path.join(os.homedir(),'.aglit-ai/pipelines/public-api-staging');fs.mkdirSync(output,{recursive:true,mode:0o700});
 const receipt=JSON.parse(fs.readFileSync(path.join(output,'worker-build.json'),'utf8'));
 if(receipt.version!==1||receipt.sourceSha!==sourceSha)throw Error('Successful worker build from this exact integrated source is required');
 for(const name of ['public-api/public-api-worker.js','notification/notification-capability-worker.js'])if(receipt.files?.[name]!==digest(path.join(root,'packages/public-api/dist/bundle',name)))throw Error('Staging worker differs from its original successful build receipt');
 const lock=path.join(output,'prepare.lock');fs.mkdirSync(lock,{mode:0o700});
 try{
  const artifact=path.join(output,'artifact');
  if(fs.existsSync(artifact)){
   if(fs.realpathSync(artifact)!==artifact||path.dirname(artifact)!==output)throw Error('Original staging output required');
   fs.rmSync(artifact,{recursive:true});
  }
  fs.mkdirSync(artifact,{mode:0o700});
  fs.writeFileSync(path.join(artifact,'public-registration.json'),JSON.stringify(registration));
  const worker=path.join(root,'packages/public-api/dist/bundle/public-api/public-api-worker.js');
  if(!fs.existsSync(worker))throw Error('Build the source-bound Public API candidate before staging');
  fs.copyFileSync(worker,path.join(artifact,'public-api-worker.mjs'));
  const notification=path.join(root,'packages/public-api/dist/bundle/notification/notification-capability-worker.js');
  if(!fs.existsSync(notification))throw Error('Build the source-bound notification capability worker before staging');
  fs.copyFileSync(notification,path.join(artifact,'notification-capability-worker.mjs'));
  const template=require('smol-toml').parse(fs.readFileSync(path.join(root,'packages/public-api/wrangler.toml'),'utf8'));
  if((template.services||[]).some(s=>s.binding!=='NOTIFICATION_CAPABILITIES'))throw Error('Every staged service binding needs a qualified local implementation');
  fs.writeFileSync(path.join(artifact,'bindings.json'),JSON.stringify({compatibilityDate:template.compatibility_date,compatibilityFlags:template.compatibility_flags,
   kvNamespaces:template.kv_namespaces.map(b=>b.binding),r2Buckets:(template.r2_buckets||[]).map(b=>b.binding),
   durableObjects:Object.fromEntries(template.durable_objects.bindings.map(b=>{
    if(b.script_name)throw Error('Staging requires a local implementation for each Durable Object');
    return[b.name,{className:b.class_name,useSQLite:true,unsafeUniqueKey:'aglit-staging:'+b.class_name}];
   }))},null,2));
  // Build a separate production-mode UI; the production candidate remains untouched.
  const desktop=path.join(root,'packages/desktop-app'),renderer=path.join(output,'renderer');
  for(const key of Object.keys(process.env))if(key.startsWith('VITE_'))delete process.env[key];
  Object.assign(process.env,{NODE_ENV:'production',AGLIT_VITE_MAIN_ENTRY_ONLY:'1',AGLIT_VITE_BUILD_OUT_DIR:renderer,
   VITE_PUBLIC_API_BASE_URL:ORIGIN+'/api',VITE_PUBLIC_CHAT_BASE_URL:ORIGIN,VITE_APP_HOST:ORIGIN,VITE_DOMAIN_NAME:'staging.aglit.ai',VITE_APP_SCHEME:'aglit-ai-staging',VITE_GOOGLE_WEB_CLIENT_ID:registration.googleLoginWebClientId,VITE_APPLE_CLIENT_ID:registration.appleClientId});
  const {build,loadConfigFromFile,mergeConfig}=await import('vite');
  const loaded=await loadConfigFromFile({command:'build',mode:'production'},path.join(desktop,'vite.config.ts'),undefined,'warn');
  if(!loaded)throw Error('Canonical renderer build configuration required');
  await build(mergeConfig(loaded.config,{root:desktop,configFile:false,envDir:false,build:{outDir:renderer,emptyOutDir:true,watch:null},define:{
   __AGLIT_HOSTED_LOCAL_APP__:'true','import.meta.env.VITE_PUBLIC_API_BASE_URL':JSON.stringify(ORIGIN+'/api'),
   'import.meta.env.VITE_PUBLIC_CHAT_BASE_URL':JSON.stringify(ORIGIN),'import.meta.env.VITE_APP_HOST':JSON.stringify(ORIGIN),'import.meta.env.VITE_DOMAIN_NAME':JSON.stringify('staging.aglit.ai'),'import.meta.env.VITE_APP_SCHEME':JSON.stringify('aglit-ai-staging'),'import.meta.env.VITE_GOOGLE_WEB_CLIENT_ID':JSON.stringify(registration.googleLoginWebClientId),'import.meta.env.VITE_APPLE_CLIENT_ID':JSON.stringify(registration.appleClientId)}}));
  const copy=spawnSync(process.execPath,[path.join(root,'packages/public-api/scripts/copy-chat-dist.cjs')],{cwd:root,stdio:'inherit',env:{...process.env,AGLIT_SKIP_DESKTOP_CHAT_BUILD:'1',AGLIT_REMOTE_ACCESS_SOURCE_DIST_DIR:renderer,AGLIT_REMOTE_ACCESS_DIST_DIR:path.join(artifact,'assets')}});
  if(copy.status!==0)throw Error('Staging renderer asset preparation failed');
  for(const name of ['runtime.cjs','install.cjs'])fs.copyFileSync(path.join(__dirname,name),path.join(artifact,name));
  const files={};
  function inventory(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){
   const f=path.join(dir,e.name);if(e.isSymbolicLink())throw Error('Staging artifacts cannot contain links');
   if(e.isDirectory())inventory(f);else if(e.isFile())files[path.relative(artifact,f).split(path.sep).join('/')]=digest(f);else throw Error('Regular staging artifacts required');
  }}
  inventory(artifact);
  fs.writeFileSync(path.join(artifact,'manifest.json'),JSON.stringify({version:1,origin:ORIGIN,sourceSha,createdAt:new Date().toISOString(),files},null,2));
  if(execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()!==sourceSha)throw Error('Source changed while preparing staging');
  console.log('Prepared staging candidate '+sourceSha+' at '+artifact);return artifact;
 }finally{fs.rmdirSync(lock);}
}
module.exports={prepare};if(require.main===module)prepare().catch(e=>{console.error(e.message);process.exitCode=1;});
