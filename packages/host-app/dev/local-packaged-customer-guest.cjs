'use strict';
// Development build only. No VM, accounts, publication, release receipts or
// production builder admission. Compile the real packaged production entry.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
const schema=require('./local-packaged-customer-guest-input.schema.json');
const root=path.resolve(__dirname,'../../..'),desktop=path.join(root,'packages/desktop-app');
const native=require('../../../scripts/deploy/customer-mac-native-guest.cjs');
const {nativeGuestTree}=require('../../../scripts/deploy/package-customer-mac-native-guest.cjs');
const {parseInspectionFailure}=require('../../../scripts/deploy/windows-release-inspector.cjs');
const need=value=>{if(!value)throw Error('Closed local customer guest development build required');};
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const pinned={bytes:655013584,sha256:'dc286bf5c88f464b5a310289bd2c10a67d15522eaf8cc84213bc0f9f1440fd78',sourceCommit:'65084525896783567f48eecf59a890164c393d81',baselineFingerprint:'d28d5b0940eb92f3def85ff88be397c365414403ec0e68d13cacb57554d8d6d1'};
function parse(value){
 need(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===schema.required.slice().sort().join(','));
 for(const [key,rule]of Object.entries(schema.properties)){const x=value[key];need(typeof x==='string'&&!/[\x00-\x1f\x7f]/.test(x)&&(!rule.const||x===rule.const)&&(!rule.pattern||new RegExp(rule.pattern).test(x))&&(!rule.minLength||x.length>=rule.minLength)&&(!rule.maxLength||x.length<=rule.maxLength));}
 for(const key of ['publicBaselineArchive','publicBaselineDescriptor'])need(path.isAbsolute(value[key])&&path.resolve(value[key])===value[key]);
 return value;
}
function physical(){
 need(process.platform==='darwin'&&process.arch==='arm64'&&process.getuid()===501&&process.geteuid()===501);
 const observed=native.command('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice']).match(/"IOPlatformUUID"\s*=\s*"([A-F0-9-]{36})"/)?.[1];
 need(observed==='5945F500-1E21-577A-B356-AC3C6654A236');
}
function frozen(source){native.frozen(source);need(root.startsWith('/Users/allen/Projects/aglit-task-worktrees/')&&native.command('/usr/bin/git',['-C',root,'branch','--show-current']).startsWith('codex/'));}
function paths(value){const stage=path.join(root,'packages/host-app/.dev/local-packaged-customer-guest',value.outputId);return{stage,output:path.join(stage,'output'),fleet:path.join(stage,'customer-fleet-public-keys.json'),state:path.join(stage,'build-state.json'),artifact:path.join(stage,'artifact')};}
function write(file,value){const fd=fs.openSync(file,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(value,null,2)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function publicInputs(value){
 const descriptor=native.held(value.publicBaselineDescriptor,16384),archive=native.hashed(value.publicBaselineArchive,2147483648);
 try{const d=JSON.parse(descriptor.bytes);for(const [key,x]of Object.entries(pinned))need(d[key]===x);need(d.kind==='aglit-customer-native-guest-archive-v2'&&d.publisherTeamId==='8DVJD3J343'&&d.bundleId==='ai.aglit.desktop'&&d.version==='5.0.15150'&&archive.bytes===pinned.bytes&&archive.sha256===pinned.sha256);descriptor.assertCurrent();archive.assertCurrent();return{descriptor,archive,close(){descriptor.close();archive.close()}};}catch(error){descriptor.close();archive.close();throw error;}
}
function retiredBuild(){throw Object.assign(Error('This Agle-only local guest compiler is retired. Use the configured Desktop Pipeline on its assigned original runner with normal source admission.'),{code:'AGLIT_LOCAL_GUEST_BUILD_RETIRED'});}
function sourceVersion(source){
 need(typeof source==='string'&&/^[a-f0-9]{40}$/.test(source));
 const manifest=JSON.parse(native.command('/usr/bin/git',['-C',root,'show',source+':packages/desktop-app/package.json']));
 need(manifest.name==='@aglit-ai/desktop-app'&&typeof manifest.version==='string'&&/^[0-9]+\.[0-9]+\.[0-9]+$/.test(manifest.version));return manifest.version;
}
function assertAppSource(info,source){const expectedVersion=sourceVersion(source);need(info.gitCommit===source&&info.dirty===false&&!Object.hasOwn(info,'runtimeReleaseFeedUrl')&&info.version===expectedVersion);}
function appInfo(app,source){
 const resources=native.resources(app);need(!fs.readdirSync(resources).includes('python-standalone'));native.publisher(app);native.command('/usr/bin/codesign',['--verify','--deep','--strict','-R','=identifier "ai.aglit.desktop" and anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"',app]);
 const file=native.held(path.join(resources,'app.asar.unpacked/dist-electron/desktop-app/build-info.json'),16777216);
 try{
  const info=JSON.parse(file.bytes),identity=require('../../../packages/desktop-app/scripts/utils/build-info-fingerprint').computeBuildIdentity(info);
  assertAppSource(info,source);need(info.fingerprint===identity.fingerprint&&info.buildId===identity.buildId);
  const asar=require(require.resolve('@electron/asar',{paths:[desktop]})),archive=path.join(resources,'app.asar');
  const extract=name=>{need(typeof name==='string'&&!name.split('/').some(x=>!x||x==='.'||x==='..')&&!/[\\:\x00-\x1f\x7f]/.test(name));const stat=asar.statFile(archive,name);need(!stat.link&&Number.isSafeInteger(stat.size)&&stat.size>0&&stat.size<=134217728);return asar.extractFile(archive,name)};
  need(Array.isArray(info.files)&&info.files.length>0&&info.files.length<=50000);const seen=new Set();
  for(const row of info.files){need(row&&Object.keys(row).sort().join(',')==='bytes,path,sha256'&&!seen.has(row.path)&&Number.isSafeInteger(row.bytes)&&row.bytes>0&&/^[a-f0-9]{64}$/.test(row.sha256));seen.add(row.path);const bytes=extract('dist-electron/desktop-app/'+row.path);need(bytes.length===row.bytes&&digest(bytes)===row.sha256);}
  for(const name of ['electron/main.js','electron/runtime-supervisor.js','electron/runtime-generation-supervisor.js','electron/customer-mac-guest-worker.js','electron/customer-mac-model-admission.js','bin/screen-capture-helper','bin/screen-capture-helper.app/Contents/MacOS/screen-capture-helper'])need(seen.has(name));
  const roots=new Set(['index.html','dialog-overlay.html','interactive-learning.html','screen-overlay.html','session-overlay.html','stream-dock.html']);
  const ui=asar.listPackage(archive).map(x=>x.replace(/^\//,'')).filter(x=>x.startsWith('dist/')&&(roots.has(x.slice(5))||/^dist\/assets\/[^/]+\.(?:js|css)$/.test(x))).sort((a,b)=>a.localeCompare(b)).map(name=>{const bytes=extract(name);return{path:'ui/'+name.slice(5),sha256:digest(bytes),bytes:bytes.length}});
  need(ui.some(row=>row.path==='ui/index.html')&&info.uiBuild&&info.uiBuild.fingerprint===digest(Buffer.from(JSON.stringify(ui.map(row=>[row.path,row.sha256,row.bytes]))))&&info.uiBuild.fileCount===ui.length&&info.uiBuild.bytes===ui.reduce((n,row)=>n+row.bytes,0));
  require('../../desktop-app/scripts/utils/packaged-runtime-module-closure.cjs').assertPackagedRuntimeModuleClosure(path.join(resources,'app.asar.unpacked'));
  for(const name of ['dist-electron/runtime/node','node_modules/better-sqlite3/prebuilds/darwin-arm64.node','dist-electron/desktop-app/bin/camera-capture-helper']){const h=native.held(path.join(resources,'app.asar.unpacked',name),268435456);try{h.assertCurrent()}finally{h.close()}}
  const codex=['node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex','node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/codex/codex'].filter(name=>fs.existsSync(path.join(resources,'app.asar.unpacked',name)));need(codex.length===1);
  require('../../../scripts/deploy/managed-chrome-extension-version.cjs').inspectPackagedExtension({directory:path.join(resources,'chrome-extension')});native.verifyCopiedFleet(app);file.assertCurrent();return info;
 }finally{file.close();}
}
function readState(file){
 retiredBuild();
 physical();need(path.isAbsolute(file)&&path.resolve(file)===file);const held=native.held(file,32768);try{
 const state=JSON.parse(held.bytes);need(Object.keys(state).sort().join(',')==='input,kind,sourceCommit'&&state.kind==='aglit-local-customer-guest-build-state-v1');
 parse(state.input);need(state.sourceCommit===state.input.sourceCommit&&file===paths(state.input).state);frozen(state.sourceCommit);held.assertCurrent();return state;
 }finally{held.close();}
}
async function build(input){
 retiredBuild();
 physical();const value=parse(input);frozen(value.sourceCommit);const location=paths(value);need(!fs.existsSync(location.stage));fs.mkdirSync(location.stage,{recursive:true,mode:0o700});native.directory(location.stage);
 const original=publicInputs(value);let phase='public-reference',privacyCategory;
 try{
 const fleet=native.publicFleet();try{fs.writeFileSync(location.fleet,fleet.bytes,{flag:'wx',mode:0o400});fleet.assertCurrent();}finally{fleet.close();}
 write(location.state,{kind:'aglit-local-customer-guest-build-state-v1',sourceCommit:value.sourceCommit,input:value});
 const pnpm=path.join(root,'packages/host-app/.dev/pnpm');need(digest(fs.readFileSync(pnpm))==='3a4b2674fc12ff655113b32ea58ef25d83fff48fc9bb217789a50de316a822d4');
 const version=require(path.join(desktop,'package.json')).version;
 const env={...process.env,NODE_ENV:'production',AGLIT_GITHUB_RELEASE:'1',AGLIT_GITHUB_RELEASE_PACKAGE:'desktop-app',AGLIT_PACKAGE_RELEASE_VERSION:version,
  AGLIT_BUNDLE_RUNTIME_PYTHON:'0',
  AGLIT_BUILD_RUNTIME_RELEASE:'1',AGLIT_SKIP_ELECTRON_TYPE_CHECK:'1',AGLIT_SKIP_API_DECLARATIONS:'1',AGLIT_ELECTRON_SOURCEMAP:'0',AGLIT_VITE_MINIFY:'1',
  VITE_PUBLIC_API_BASE_URL:'https://console.aglit.ai/api',AGLIT_CUSTOMER_OAUTH_PROXY_DIRECTORY:path.join(location.stage,'oauth-proxy'),
  AGLIT_LOCAL_PACKAGED_GUEST_BUILD_STATE:location.state,AGLIT_RELEASE_DIR:location.output,PATH:path.dirname(pnpm)+path.delimiter+process.env.PATH,npm_config_manage_package_manager_versions:'false'};
 // The ordinary writer observes the actual clean checkout. No caller-supplied
 // committed-source override may turn dirty input into clean build provenance.
 for(const key of Object.keys(env))if(/^AGLIT_DEPLOY_SOURCE_|^AGLIT_CUSTOMER_RUNTIME_PUBLIC_ENROLLMENT$|^AGLIT_RUNTIME_RELEASE_/.test(key))delete env[key];
 const log=fs.openSync(path.join(location.stage,'build.log'),'wx',0o600);
 const run=(next,program,args,cwd=desktop,extra={})=>{phase=next;console.info(JSON.stringify({kind:'aglit-local-customer-guest-build-progress-v1',phase}));const result=cp.spawnSync(program,args,{cwd,env:{...env,...extra},stdio:['ignore',log,log]});need(!result.error&&!result.signal&&result.status===0);};
 try{
 run('dependencies',pnpm,['install','--filter','@aglit-ai/desktop-app...','--frozen-lockfile','--ignore-scripts','--package-import-method=clone'],root);
 run('interfaces',pnpm,['--filter','@aglit-ai/types','run','generate:interfaces'],root);
 for(const [name,project]of [['types','tsconfig.json'],['crypto','tsconfig.json'],['crypto','tsconfig.esm.json'],['public-api-client','tsconfig.json']]){
  const cwd=path.join(root,'packages',name);run('shared',process.execPath,[require.resolve('typescript/bin/tsc',{paths:[cwd]}),'-p',project],cwd);
 }
 run('shared',process.execPath,[path.join(root,'packages/crypto/scripts/write-esm-package.cjs')],path.join(root,'packages/crypto'));
 run('sdk',process.execPath,[path.join(root,'packages/sdk/scripts/build-production.js')],path.join(root,'packages/sdk'));
 run('electron',process.execPath,['-e','require(require.resolve("electron/install"))']);
 for(const script of ['build-screen-capture-helper.js','build-camera-capture-helper.js','build-sdk-ipc-client.js','build-sdk-xpc-broker.js'])run('native',process.execPath,['scripts/'+script],desktop,{SKIP_CODE_SIGNING:'1'});
 run('native-modules',process.execPath,['scripts/smart-rebuild.js']);
 run('oauth',process.execPath,[path.join(root,'scripts/dev/stage-oauth-proxy.mjs'),env.AGLIT_CUSTOMER_OAUTH_PROXY_DIRECTORY],root);
 run('ui',pnpm,['run','build:ui']);run('api',process.execPath,['scripts/build-api.js']);run('electron',process.execPath,['scripts/build-electron-main.js']);
 run('runtime',pnpm,['run','prepare:runtime']);frozen(value.sourceCommit);
 run('build-info',process.execPath,['scripts/write-build-info.js']);frozen(value.sourceCommit);
 run('package',process.execPath,[require.resolve('electron-builder/cli.js',{paths:[desktop]}),'--projectDir',desktop,'--config',path.join(__dirname,'local-packaged-customer-guest-builder.config.cjs'),'--mac','--arm64','--dir','--publish','never'],desktop,{APPLE_SKIP_NOTARIZE:'1'});
 }finally{fs.closeSync(log);}
 phase='archive';frozen(value.sourceCommit);original.archive.assertCurrent();original.descriptor.assertCurrent();
 const app=path.join(location.output,'mac-arm64/Aglit AI.app');native.command('/usr/bin/codesign',['--verify','--deep','--strict','-R','=identifier "ai.aglit.desktop" and anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"',app]);
 const admitted=appInfo(app,value.sourceCommit),tree=nativeGuestTree(app,value.sourceCommit);fs.mkdirSync(location.artifact,{mode:0o700});const archive=path.join(location.artifact,'customer-development-guest-runtime.zip');
 native.command('/usr/bin/ditto',['-c','-k','--norsrc','--noextattr','--noqtn','--keepParent',app,archive],1048576,900000);need(nativeGuestTree(app,value.sourceCommit)===tree);const held=native.hashed(archive,2147483648);
 try{
  phase='privacy';const scan=cp.spawnSync('/usr/bin/python3',[path.join(root,'scripts/deploy/scan-public-native-guest.py'),archive,'mac',value.sourceCommit],{env:native.environment(),encoding:'utf8',stdio:['ignore','pipe','pipe'],maxBuffer:65536,timeout:1800000});
  if(scan.error||scan.signal||scan.status!==0){
   const rejection=parseInspectionFailure(scan.stderr||'','Native guest privacy rejected');
   privacyCategory=rejection?.category??'inspection-incomplete';
   const member=rejection?.diagnostic?.startsWith('Release member rejection: ')?JSON.parse(rejection.diagnostic.slice('Release member rejection: '.length)):null;
   write(path.join(location.artifact,'privacy-rejection.json'),{kind:'aglit-local-native-guest-privacy-rejection-v1',category:privacyCategory,
    ...(member?{memberNameSha256:member.memberNameSha256,memberBytes:member.memberBytes,line:member.line}:{})});
   throw Error('Native archive privacy was not admitted');
  }
  const privacy=JSON.parse(scan.stdout);
  need(privacy&&Object.keys(privacy).sort().join(',')==='archiveBytes,archiveSha256,kind,platform,sourceCommit'&&privacy.kind==='aglit-public-native-guest-privacy-v1'&&privacy.platform==='mac'&&privacy.sourceCommit===value.sourceCommit&&privacy.archiveBytes===held.bytes&&privacy.archiveSha256===held.sha256);
  held.assertCurrent();need(nativeGuestTree(app,value.sourceCommit)===tree);appInfo(app,value.sourceCommit);frozen(value.sourceCommit);
  write(path.join(location.artifact,'privacy-receipt.json'),privacy);
  write(path.join(location.artifact,'development-artifact.json'),{kind:'aglit-local-packaged-customer-guest-artifact-v1',sourceCommit:value.sourceCommit,version,bytes:held.bytes,sha256:held.sha256,publisherTeamId:'8DVJD3J343',bundleId:'ai.aglit.desktop',baselineFingerprint:admitted.fingerprint,appPath:app,archive});held.assertCurrent();return{kind:'aglit-local-customer-guest-build-completed-v1',artifact:location.artifact,sourceCommit:value.sourceCommit,bytes:held.bytes,sha256:held.sha256,installationVerified:false};
 }finally{held.close();}
 }catch{throw Object.assign(Error('Local customer guest development build stopped'),{phase,...(privacyCategory?{privacyCategory}:{})});}finally{original.close();}
}
module.exports={parse,paths,readState,build,frozen,appInfo,sourceVersion,assertAppSource};
if(require.main===module){void(async()=>{retiredBuild();need(process.argv.length===3);const held=native.held(process.argv[2],16384);let input;try{input=parse(JSON.parse(held.bytes));held.assertCurrent();}finally{held.close();}console.info(JSON.stringify(await build(input)));})().catch(error=>{if(error.code==='AGLIT_LOCAL_GUEST_BUILD_RETIRED'){console.error(error.message);process.exitCode=1;return;}console.error(JSON.stringify({kind:'aglit-local-customer-guest-build-failed-v1',phase:['public-reference','dependencies','interfaces','shared','sdk','electron','native','native-modules','oauth','ui','api','runtime','build-info','package','archive','privacy'].includes(error.phase)?error.phase:'admission',...(error.phase==='privacy'&&typeof error.privacyCategory==='string'&&/^[a-z][a-z0-9-]{0,63}$/.test(error.privacyCategory)?{category:error.privacyCategory}:{})}));process.exitCode=1;});}
