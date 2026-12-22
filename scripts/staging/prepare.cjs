#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {ORIGIN,digest,manifestAt,privateJson}=require('./runtime.cjs');
const {verifyWebsiteEnvironment}=require('./website-environment.cjs');
async function prepare({reuseOnly=false}={}){
 const root=path.resolve(__dirname,'../..');
 const source=await require('./source.cjs').verifyStagingSource(root);
 const {sourceSha}=source;
 const registration=privateJson(path.join(os.homedir(),'.aglit-ai/staging/public-config.json'));
 if(Object.keys(registration).sort().join(',')!=='appleClientId,googleLoginWebClientId,googleToolsWebClientId,origin,version'||registration.version!==1||registration.origin!==ORIGIN||registration.appleClientId!=='ai.aglit.signin.staging'||
  ![registration.googleLoginWebClientId,registration.googleToolsWebClientId].every(value=>typeof value==='string'&&/^[0-9]+-[a-zA-Z0-9-]+\.apps\.googleusercontent\.com$/.test(value))||registration.googleLoginWebClientId===registration.googleToolsWebClientId)throw Error('Explicit distinct staging public OAuth registrations required');
 const output=path.join(os.homedir(),'.aglit-ai/pipelines/public-api-staging');fs.mkdirSync(output,{recursive:true,mode:0o700});
 const serverBuild=privateJson(path.join(os.homedir(),'.aglit-ai/staging/server-build.json'));
 if(serverBuild.version!==1||serverBuild.qualificationOnly!==true||!path.isAbsolute(serverBuild.publisherPublicKeyFile)||!/^[a-f0-9]{64}$/.test(serverBuild.publisherKeySha256))throw Error('Explicit nonpublished server qualification authority required');
 const publisher=crypto.createPublicKey(fs.readFileSync(serverBuild.publisherPublicKeyFile));
 if(publisher.asymmetricKeyType!=='ed25519'||crypto.createHash('sha256').update(publisher.export({format:'der',type:'spki'})).digest('hex')!==serverBuild.publisherKeySha256)throw Error('Qualification public authority differs');
 // The exact source, public registrations, qualification key and build runtime
 // must match before reusing a prepared candidate.
 const cacheKey=crypto.createHash('sha256').update(JSON.stringify({
  source,registration,publisherKeySha256:serverBuild.publisherKeySha256,
  node:process.versions.node,platform:process.platform,arch:process.arch
 })).digest('hex');
 const lock=path.join(output,'prepare.lock');fs.mkdirSync(lock,{mode:0o700});
 // The disk monitor stops the build group with SIGTERM. Node's default
 // signal exit skips finally, leaving the next registered build locked out.
 // Only the standalone builder owns process signals. Never clear a prior
 // lock on startup or unlink a replacement directory.
 const owner=fs.lstatSync(lock,{bigint:true});
 function release(){
  const current=fs.lstatSync(lock,{bigint:true,throwIfNoEntry:false});
  if(current?.dev===owner.dev&&current.ino===owner.ino)fs.rmdirSync(lock);
 }
 function stop(signal){
  try{release();}finally{process.exit(128+os.constants.signals[signal]);}
 }
 if(require.main===module){
  process.once('SIGTERM',stop);
  process.once('SIGINT',stop);
 }
 try{
  const artifact=path.join(output,'artifact');
  if(fs.existsSync(artifact)){
   if(fs.realpathSync(artifact)!==artifact||path.dirname(artifact)!==output)throw Error('Original staging output required');
   let cached;
   try{cached=manifestAt(artifact);}catch{/* An incomplete or changed output is rebuilt. */}
   if(cached?.cacheKey===cacheKey&&cached.sourceSha===sourceSha){
    verifyWebsiteEnvironment(fs.readFileSync(path.join(artifact,'website/web-environment.js'),'utf8'),ORIGIN);
    console.log('Reused verified staging candidate '+sourceSha+' at '+artifact);return artifact;
   }
   if(!reuseOnly)fs.rmSync(artifact,{recursive:true});
  }
  if(reuseOnly)throw Error('Verified staging artifact for this source is unavailable. Run Build first.');
  fs.mkdirSync(artifact,{mode:0o700});
  fs.writeFileSync(path.join(artifact,'public-registration.json'),JSON.stringify(registration));
  const server=path.join(root,'packages/server'),serverDist=path.join(server,'dist');
  require('../deploy/package-build-dependencies.cjs').ensurePackageDependencies(server);
  require('./server-output.cjs').resetGeneratedServerOutput(root);
  function run(file,args){const result=spawnSync(process.execPath,[file,...args],{cwd:root,stdio:'inherit',env:process.env});if(result.status!==0)throw Error('Canonical server build/pack failed; retained output requires inspection');}
  run(path.join(server,'scripts/build.cjs'),['--qualification-only','--edition','ee','--license-public-key',serverBuild.publisherPublicKeyFile]);
  const classification=JSON.parse(fs.readFileSync(path.join(serverDist,'build-classification.json'),'utf8'));
  if(classification.qualificationOnly!==true||classification.publisherKeySha256!==serverBuild.publisherKeySha256)throw Error('Server qualification classification differs');
  const packages=path.join(output,'server-package');fs.mkdirSync(packages,{recursive:true,mode:0o700});
  const packageName='aglit-ai-server-'+JSON.parse(fs.readFileSync(path.join(server,'package.json'),'utf8')).version+'.tgz';
  const packed=path.join(packages,packageName);
  if(fs.existsSync(packed)){if(fs.realpathSync(packed)!==packed)throw Error('Original package output required');fs.unlinkSync(packed);}
  run(path.join(server,'scripts/pack.cjs'),['--outdir',packages]);
  fs.copyFileSync(packed,path.join(artifact,'server.tgz'));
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
  // Phone JavaScript updates (expo-updates) are served from this website at /mobile-updates/.
  // A failed or skipped export never blocks the website: phones keep the JavaScript they have.
  const mobileUpdate=spawnSync(process.execPath,[path.join(root,'packages/mobile-app/scripts/export-web-update.cjs'),'--out',path.join(artifact,'assets','mobile-updates')],
   {cwd:root,stdio:'inherit',env:process.env,timeout:20*60*1000});
  if(mobileUpdate.status!==0)console.warn('[mobile-update] Staging phone update export did not complete; continuing without it');
  // expo-updates downloads only absolute asset URLs, and the Staging runtime serves this file as-is.
  for(const platform of ['ios','android']){
   const manifestFile=path.join(artifact,'assets','mobile-updates',platform,'manifest.json');
   if(!fs.existsSync(manifestFile))continue;
   const manifest=JSON.parse(fs.readFileSync(manifestFile,'utf8'));
   for(const asset of [manifest.launchAsset,...(manifest.assets||[])])asset.url=new URL(asset.url,ORIGIN).href;
   fs.writeFileSync(manifestFile,JSON.stringify(manifest)+'\n');
  }
  // Browser sessions return to the Console alias after OAuth on the registered account origin.
  const website=path.join(root,'packages/web-app');
  const consoleOrigin='https://console.'+new URL(registration.origin).hostname;
  const websiteEnv={...process.env,VITE_APP_HOST:consoleOrigin,VITE_PUBLIC_CHAT_BASE_URL:consoleOrigin,
   VITE_PUBLIC_API_BASE_URL:'/api',VITE_OAUTH_CALLBACK_ORIGIN:registration.origin,VITE_CLI_INSTALL_COMMAND:''};
  const previousEnv=process.env;
  try{
   process.env=websiteEnv;
   const websiteConfig=await loadConfigFromFile({command:'build',mode:'production'},path.join(website,'vite.config.ts'),undefined,'warn');
   if(!websiteConfig)throw Error('Canonical website build configuration required');
   await build(mergeConfig(websiteConfig.config,{root:website,configFile:false,envDir:false,build:{outDir:path.join(artifact,'website'),emptyOutDir:true,watch:null}}));
  }finally{process.env=previousEnv;}
  verifyWebsiteEnvironment(fs.readFileSync(path.join(artifact,'website/web-environment.js'),'utf8'),ORIGIN);
  for(const name of ['http-front.cjs','console-routes.generated.cjs'])fs.copyFileSync(path.join(server,'src',name),path.join(artifact,name));
  for(const name of [
   'runtime.cjs','output-equivalence.cjs','install.cjs','transfer-custody.cjs','host-services.cjs','open-orange-package-lock.json',
   'cutover-journal.cjs',
  ])fs.copyFileSync(path.join(__dirname,name),path.join(artifact,name));
  fs.copyFileSync(path.join(root,'packages/cli/src/server-open-orange.cjs'),path.join(artifact,'open-orange.cjs'));
  for(const name of ['server-engine-supervisor.cjs','server-engine.cjs','server-engine-tls.cjs','server-profile-file.cjs'])
   fs.copyFileSync(path.join(root,'packages/cli/src',name),path.join(artifact,name));
  const files={};
  function inventory(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){
   const f=path.join(dir,e.name);if(e.isSymbolicLink())throw Error('Staging artifacts cannot contain links');
   if(e.isDirectory())inventory(f);else if(e.isFile())files[path.relative(artifact,f).split(path.sep).join('/')]=digest(f);else throw Error('Regular staging artifacts required');
  }}
  inventory(artifact);
  fs.writeFileSync(path.join(artifact,'manifest.json'),JSON.stringify({version:2,engine:'@aglit-ai/server',qualificationOnly:true,licenseMode:'unlicensed-local-login-ledger',services:['public-api','notification-capabilities'],origin:ORIGIN,...source,cacheKey,createdAt:new Date().toISOString(),files},null,2));
  if(JSON.stringify(await require('./source.cjs').verifyStagingSource(root))!==JSON.stringify(source))throw Error('Source changed while preparing staging');
  console.log('Prepared staging candidate '+sourceSha+' at '+artifact);return artifact;
 }finally{
  process.off('SIGTERM',stop);
  process.off('SIGINT',stop);
  release();
 }
}
module.exports={prepare};if(require.main===module)prepare().catch(e=>{console.error(e.message);process.exitCode=1;});
