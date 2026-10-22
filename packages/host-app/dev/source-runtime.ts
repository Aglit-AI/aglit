import type { CustomerLocalProvider } from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import { startHostSourceServices } from './host-source-services';
import path from 'node:path';
import { shellQuote } from '../electron/customer-mac-guest-provisioning';
import { captureDevelopmentSource, captureDevelopmentNativeResources } from './source-packet.cjs';

const stageSource = String.raw`
const fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process'),crypto=require('crypto');
let input='';process.stdin.on('data',b=>{input+=b;if(input.length>64*1024**2)process.exit(1)});
process.stdin.on('end',()=>{let incoming,phase='stage-input';try{
 const data=JSON.parse(input),home=os.homedir(),uid=process.getuid(),profile=path.join(home,'Library/Application Support/Aglit Customer Guest/profile');
 phase='stage-owner';const ownerFile=path.join(profile,'native-local-owner.json'),st=fs.lstatSync(ownerFile);
 if(!st.isFile()||st.isSymbolicLink()||st.uid!==uid||(st.mode&63)||st.nlink!==1||st.size>4096)throw Error();
 const owner=JSON.parse(fs.readFileSync(ownerFile,'utf8'));
 if(owner.kind!=='customer-local-guest-owner-v1'||owner.guestUid!==uid||['installationId','hostBinding','vmId','enrollmentRevision'].some(k=>owner[k]!==data.owner[k]))throw Error();
 phase='stage-manifest';const manifest=data.manifest;
 if(typeof data.compiledRuntime!=='string'||!/^packages\/desktop-app\/dist-dev-electron\/host-builds\/[a-f0-9]{64}$/.test(data.compiledRuntime))throw Error('Original host-compiled runtime required');
 if(manifest.kind!=='aglit-local-development-transfer-v1'||!Array.isArray(manifest.files)||manifest.files.length<1||manifest.files.length>10000||!/^[a-f0-9]{40}$/.test(manifest.baseCommit))throw Error();
 const files=manifest.files.map(row=>{if(typeof row.path!=='string'||row.path.startsWith('/')||row.path.split('/').some(p=>!p||p==='..'||p==='.git'||p==='.env'||p==='node_modules')||
  !Number.isSafeInteger(row.bytes)||row.bytes<0||row.bytes>128*1024**2||!/^[a-f0-9]{64}$/.test(row.sha256))throw Error();return row.path;});
 if(new Set(files).size!==files.length||manifest.files.reduce((n,row)=>n+row.bytes,0)>512*1024**2)throw Error();
 const sourceManifest=data.sourceManifest;
 if(!sourceManifest||Object.keys(sourceManifest).sort().join(',')!=='baseCommit,files,kind'||sourceManifest.kind!=='aglit-local-development-source-v1'||sourceManifest.baseCommit!==manifest.baseCommit||!Array.isArray(sourceManifest.files)||sourceManifest.files.length<1||sourceManifest.files.length>10000)throw Error('Source-only development manifest required');
 const sourcePaths=new Set();
 for(const row of sourceManifest.files){
  if(!row||Object.keys(row).sort().join(',')!=='bytes,path,sha256'||typeof row.path!=='string'||row.path.split('/').slice(0,-1).some(part=>/^(?:dist(?:-.*)?|node_modules|\.cache)$/.test(part))||sourcePaths.has(row.path))throw Error('Source-only development inputs required');
  const transferred=manifest.files.find(entry=>entry.path===row.path);
  if(!transferred||transferred.bytes!==row.bytes||transferred.sha256!==row.sha256)throw Error('Original development source transfer required');sourcePaths.add(row.path);
 }
 if(typeof data.compiledRuntime!=='string'||!/^packages\/desktop-app\/dist-dev-electron\/host-builds\/[a-f0-9]{64}$/.test(data.compiledRuntime))throw Error('Original host-compiled runtime required');

 phase='stage-directory';let root=path.join(home,'Library/Application Support/Aglit Host Development');
 const directory=p=>{if(!fs.existsSync(p))fs.mkdirSync(p,{mode:448});const st=fs.lstatSync(p);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==uid||(st.mode&18)||fs.realpathSync(p)!==p)throw Error();};
 directory(root);root=path.join(root,'sources');directory(root);root=path.join(root,owner.vmId);directory(root);
 incoming=fs.mkdtempSync(path.join(root,'.incoming-'));fs.chmodSync(incoming,448);
 phase='stage-archive';const archive=Buffer.from(data.archive,'base64');if(data.archiveFormat!=='tar.xz'||!archive.subarray(0,6).equals(Buffer.from('fd377a585a00','hex'))||archive.length>48*1024**2||crypto.createHash('sha256').update(archive).digest('hex')!==data.archiveSha256)throw Error();
 const tar=path.join(incoming,'source.tar.xz');fs.writeFileSync(tar,archive,{flag:'wx',mode:384});
 phase='stage-list';const listed=cp.execFileSync('/usr/bin/tar',['-tf',tar],{encoding:'utf8',maxBuffer:4*1024**2}).trim().split('\n').sort();
 if(JSON.stringify(listed)!==JSON.stringify(files.slice().sort()))throw Error();
 phase='stage-unpack';const unpacked=path.join(incoming,'unpacked');directory(unpacked);cp.execFileSync('/usr/bin/tar',['-xf',tar,'-C',unpacked,'--no-same-owner','--no-same-permissions']);
 phase='stage-payload';for(const row of manifest.files){const file=path.join(unpacked,row.path),st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.uid!==uid||st.nlink!==1||st.size!==row.bytes||crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==row.sha256)throw Error();}
 if(JSON.stringify(JSON.parse(fs.readFileSync(path.join(unpacked,data.compiledRuntime,'source-manifest.json'),'utf8')))!==JSON.stringify(sourceManifest))throw Error('Compiled source manifest differs');
 phase='stage-worker';const sourceHash=crypto.createHash('sha256');
 for(const row of sourceManifest.files){sourceHash.update(row.path+'\0');sourceHash.update(fs.readFileSync(path.join(unpacked,row.path)));}
 const worker=JSON.parse(fs.readFileSync(path.join(unpacked,data.compiledRuntime,'desktop-app/customer-development-worker.json'),'utf8'));
 if(Object.keys(worker).sort().join(',')!=='files,kind,source,sourceSha256'||worker.kind!=='aglit-development-customer-worker-v1'||worker.source!==sourceManifest.baseCommit||worker.sourceSha256!==sourceHash.digest('hex')||!Array.isArray(worker.files)||worker.files.length!==2)throw Error('Original source-bound worker receipt required');
 const workerPaths=['electron/customer-mac-guest-worker.js','electron/customer-gemini-worker.js'];
 for(const [index,row]of worker.files.entries()){
  if(!row||Object.keys(row).sort().join(',')!=='bytes,path,sha256'||row.path!==workerPaths[index])throw Error('Original worker closure required');
  const bytes=fs.readFileSync(path.join(unpacked,data.compiledRuntime,'desktop-app',row.path));
  if(bytes.length!==row.bytes||crypto.createHash('sha256').update(bytes).digest('hex')!==row.sha256)throw Error('Compiled worker changed');
 }

 phase='stage-workspace';const workspace=path.join(root,'workspace');directory(workspace);
 const write=(file,bytes)=>{let dir=workspace;for(const segment of path.relative(workspace,path.dirname(file)).split('/').filter(Boolean)){dir=path.join(dir,segment);directory(dir)}
  if(fs.existsSync(file)){const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.uid!==uid||st.nlink!==1)throw Error();if(fs.readFileSync(file).equals(bytes))return;}
  const temp=file+'.'+crypto.randomUUID();fs.writeFileSync(temp,bytes,{flag:'wx',mode:384});fs.renameSync(temp,file);};
 for(const row of manifest.files)write(path.join(workspace,row.path),fs.readFileSync(path.join(unpacked,row.path)));
 phase='stage-fleet';if(data.fleet?.kind!=='aglit-fleet-public-key-exclusions-v1'||!Array.isArray(data.fleet.publicKeys)||data.fleet.publicKeys.length<1||data.fleet.publicKeys.length>100)throw Error();
 for(const key of data.fleet.publicKeys)if(typeof key!=='string'||key.includes('PRIVATE KEY')||crypto.createPublicKey(key).asymmetricKeyType!=='rsa')throw Error();
 write(path.join(workspace,'aglit-development-source.json'),Buffer.from(JSON.stringify(sourceManifest)));
 write(path.join(workspace,'aglit-development-transfer.json'),Buffer.from(JSON.stringify(manifest)));
 write(path.join(workspace,'aglit-development-fleet-exclusions.json'),Buffer.from(JSON.stringify(data.fleet)));
 phase='stage-native';const nativeNames=['screen-capture-helper','screen-capture-helper.app/Contents/Info.plist','screen-capture-helper.app/Contents/_CodeSignature/CodeResources','screen-capture-helper.app/Contents/MacOS/screen-capture-helper'];
 if(!Array.isArray(data.nativeResources)||data.nativeResources.length!==nativeNames.length)throw Error('Development capture resources required');
 for(const [i,row] of data.nativeResources.entries()){
  if(row.name!==nativeNames[i]||typeof row.bytes!=='string'||row.bytes.length>24*1024**2)throw Error('Closed development capture resource required');
  const bytes=Buffer.from(row.bytes,'base64');if(!bytes.length||crypto.createHash('sha256').update(bytes).digest('hex')!==row.sha256)throw Error('Development capture bytes changed');
  const file=path.join(workspace,'packages/desktop-app/dist-dev-electron/desktop-app/bin',row.name);
  write(file,bytes);fs.chmodSync(file,row.name.endsWith('.plist')||row.name.endsWith('/CodeResources')?384:448);
 }
 const helper=path.join(workspace,'packages/desktop-app/dist-dev-electron/desktop-app/bin/screen-capture-helper.app');
 phase='stage-signature';cp.execFileSync('/usr/bin/codesign',['--verify','--strict','-R','=identifier \"ai.aglit.desktop.screen-capture-helper\" and anchor apple generic and certificate leaf[subject.OU] = \"8DVJD3J343\"',helper]);
 phase='stage-permissions';cp.execFileSync('/usr/bin/python3',[path.join(workspace,'scripts/deploy/managed-macos-tcc.py'),'--customer-guest-bootstrap'],{stdio:['ignore','ignore','pipe']});
 process.stdout.write('staged');
}catch{process.stderr.write(JSON.stringify({kind:'aglit-development-source-failed-v1',phase})+'\n');process.exitCode=1}finally{if(incoming)fs.rmSync(incoming,{recursive:true,force:true})}});
`;

/** Development starts the repository's real watcher/supervisor in the enrolled
 * guest. No public-release manifest, signed app stand-in or synthetic health. */
const startSource = String.raw`
const fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process');
let input='';process.stdin.on('data',b=>{input+=b;if(input.length>8192)process.exit(1)});
process.stdin.on('end',async()=>{let phase='source';try{
 const data=JSON.parse(input),home=os.homedir(),uid=process.getuid(),root=path.join(home,'Library/Application Support/Aglit Host Development');
 const profile=path.join(home,'Library/Application Support/Aglit Customer Guest/profile');
 const privateJson=file=>{const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.uid!==uid||(st.mode&63)||st.nlink!==1||st.size>1048576)throw Error();return JSON.parse(fs.readFileSync(file,'utf8'))};
 const owner=privateJson(path.join(profile,'native-local-owner.json'));
 if(!/^VirtualMac/.test(cp.execFileSync('/usr/sbin/sysctl',['-n','hw.model'],{encoding:'utf8'}))||owner.kind!=='customer-local-guest-owner-v1'||owner.guestUid!==uid||
   ['installationId','hostBinding','vmId','enrollmentRevision'].some(k=>owner[k]!==data[k])||!['codex','grok','muse','antigravity','claude'].includes(data.provider))throw Error();
 const source=path.join(root,'sources',owner.vmId,'workspace'),manifest=privateJson(path.join(source,'aglit-development-source.json'));
 if(typeof data.compiledRuntime!=='string'||!/^packages\/desktop-app\/dist-dev-electron\/host-builds\/[a-f0-9]{64}$/.test(data.compiledRuntime))throw Error('Original host-compiled runtime required');
 if(manifest.kind!=='aglit-local-development-source-v1'||!/^[a-f0-9]{40}$/.test(manifest.baseCommit)||!fs.existsSync(path.join(source,'packages/sdk/package.json')))throw Error();
 const runtime=path.join(root,'runtime'),node=path.join(runtime,'node-v25.6.0-darwin-arm64/bin/node'),tools=path.join(runtime,'pnpm-12.6.0'),pnpm=path.join(tools,'pnpm');
 const crypto=require('crypto');
 if(!fs.existsSync(tools))fs.mkdirSync(tools,{mode:448});
 if(!fs.existsSync(pnpm)){
  const archive=path.join(tools,'pnpm.tgz');if(!fs.existsSync(archive))cp.execFileSync('/usr/bin/curl',['--disable','--fail','--silent','--show-error','--proto','=https','--max-redirs','0','--max-filesize','21755915','--output',archive,'https://registry.npmjs.org/@pnpm/exe.darwin-arm64/-/exe.darwin-arm64-12.6.0.tgz']);
  if(crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex')!=='d109f1b2c56dac94978a6ad7bcdbe18809d1f43980f15ceeaef2875b468c0b78')throw Error();
  const binary=cp.execFileSync('/usr/bin/tar',['-xzOf',archive,'package/pnpm'],{maxBuffer:42650993});
  if(crypto.createHash('sha256').update(binary).digest('hex')!=='3a4b2674fc12ff655113b32ea58ef25d83fff48fc9bb217789a50de316a822d4')throw Error();
  fs.writeFileSync(pnpm,binary,{flag:'wx',mode:320});
 }
 if(crypto.createHash('sha256').update(fs.readFileSync(pnpm)).digest('hex')!=='3a4b2674fc12ff655113b32ea58ef25d83fff48fc9bb217789a50de316a822d4')throw Error();
 for(const name of ['user.npmrc','global.npmrc']){const file=path.join(tools,name);if(!fs.existsSync(file))fs.writeFileSync(file,'',{flag:'wx',mode:384});else if(fs.readFileSync(file).length)throw Error();}
 if(data.phoneBridgeOrigin!==undefined){const u=new URL(data.phoneBridgeOrigin);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.pathname!=='/'||u.search||u.hash)throw Error('Invalid native phone bridge');}
 const oauthVersion=require(path.join(source,'packages/host-setup-shared/src/contracts/oauth-proxy-release.cjs')).oauthProxyLibraryRelease.version;
 const oauthDirectory=path.join(runtime,'oauth-proxy-'+oauthVersion);
 const env={HOME:home,USER:os.userInfo().username,LOGNAME:os.userInfo().username,PATH:path.dirname(node)+':'+tools+':/usr/bin:/bin:/usr/sbin:/sbin',
  AGLIT_DEV_PREBUILT_ENTRY:path.join(source,data.compiledRuntime,'desktop-app/electron/main.js'),AGLIT_DEV_AUTO_RESTART:'0',
  NODE_ENV:'development',AGLIT_LOCAL_GUEST:'1',...(data.provider!=='codex'?{AGLIT_DEV_OAUTH_PROXY_DIRECTORY:oauthDirectory}:{}),CI:'1',CSC_NAME:'-',MCP_MODE:'false',AGLIT_DEV_USER_DATA_PATH:profile,AGLIT_DEV_ELECTRON_USER_DATA_PATH:profile,
  AGLIT_DEV_SERVER_PORT:'49117',AGLIT_DEV_REMOTE_ACCESS_SERVER_PORT:'49118',AGLIT_DEV_REMOTE_CHAT_PORT:'49119',AGLIT_DEV_REMOTE_WEBHOOK_PORT:'49120',AGLIT_DEV_ELECTRON_BRIDGE_PORT:'49121',
  ...(data.phoneBridgeOrigin?{AGLIT_HOST_IOS_DEVICE_BRIDGE_URL:data.phoneBridgeOrigin}:{}),
  AGLIT_API_SDK_USE_XPC:'0',AGLIT_DISABLE_AUTO_UPDATER:'1',AGLIT_AUTO_INSTALL_UPDATES:'0',
  NPM_CONFIG_USERCONFIG:path.join(tools,'user.npmrc'),NPM_CONFIG_GLOBALCONFIG:path.join(tools,'global.npmrc'),npm_config_manage_package_manager_versions:'false',
  XDG_CONFIG_HOME:path.join(tools,'config'),XDG_CACHE_HOME:path.join(tools,'cache'),XDG_DATA_HOME:path.join(tools,'data'),XDG_STATE_HOME:path.join(tools,'state')};
 const canonical=value=>JSON.stringify(value,(_,entry)=>entry&&typeof entry==='object'&&!Array.isArray(entry)?Object.fromEntries(Object.entries(entry).sort(([a],[b])=>a.localeCompare(b))):entry);
 const stage=path.join(root,'source-runtime',owner.vmId);fs.mkdirSync(stage,{recursive:true,mode:448});
 const job='ai.aglit.development.guest.'+owner.vmId,plist=path.join(stage,'runtime.plist'),log=path.join(stage,'build.log');
 const notify=value=>{phase=value;process.stderr.write(JSON.stringify({kind:'aglit-development-source-progress-v1',phase:value})+'\n')};
 const run=(exe,args,cwd)=>{const fd=fs.openSync(log,'a',384);try{const r=cp.spawnSync(exe,args,{cwd,env,stdio:['ignore',fd,fd]});if(r.status!==0)throw Error('Development source command failed')}finally{fs.closeSync(fd)}};
 const packageDir=path.join(source,'packages/desktop-app');
 const loaded=cp.spawnSync('/bin/launchctl',['print','gui/'+uid+'/'+job],{stdio:'ignore'}).status===0;
 if(loaded){const old=JSON.parse(cp.execFileSync('/usr/bin/plutil',['-convert','json','-o','-',plist],{encoding:'utf8'}));
  if(old.EnvironmentVariables?.AGLIT_DEV_PREBUILT_ENTRY!==env.AGLIT_DEV_PREBUILT_ENTRY)throw Error('Stop and reopen development before selecting another host-compiled runtime');
 }
 if(!loaded){
  if(data.provider!=='codex'&&!fs.existsSync(oauthDirectory))run(node,[path.join(source,'scripts/dev/stage-oauth-proxy.mjs'),oauthDirectory],source);
  notify('dependencies');
  run(pnpm,['install','--filter','@aglit-ai/desktop-app...','--frozen-lockfile','--ignore-scripts','--package-import-method=clone'],source);
  run(node,['-e','require(require.resolve("electron/install"))'],packageDir);
 }
 const rendererJob=job+'.renderer';
 if(cp.spawnSync('/bin/launchctl',['print','gui/'+uid+'/'+rendererJob],{stdio:'ignore'}).status===0)throw Error('Stop and reopen the development VM before adopting physical-host UI');
 notify('start');
 for(;;){
  try{const response=await fetch('http://127.0.0.1:5174/?aglitRemoteDesktopHost=1',{signal:AbortSignal.timeout(3000),redirect:'error'});
   if(response.ok&&(await response.text()).includes('/src/main.tsx'))break;
  }catch{}
  await new Promise(resolve=>setTimeout(resolve,1000));
 }
 const ledger=privateJson(path.join(profile,'provider-account-copies',data.provider+'.json'));
 if(data.browserAccountId){const browser=privateJson(path.join(profile,'provider-account-copies/codex.json'));if(browser.state!=='ready'||browser.provider!=='codex'||browser.accountId!==data.browserAccountId||['installationId','hostBinding','vmId'].some(k=>browser[k]!==owner[k]))throw Error();}
 if(ledger.state!=='ready'||ledger.provider!==data.provider||ledger.accountId!==data.accountId||['installationId','hostBinding','vmId'].some(k=>ledger[k]!==owner[k]))throw Error();
 const selection={kind:'customer-mac-model-selection-v1',installationId:owner.installationId,hostBinding:owner.hostBinding,vmId:owner.vmId,
  enrollmentRevision:owner.enrollmentRevision,provider:data.provider,accountId:data.accountId,model:data.model,...(data.browserAccountId?{browserAccountId:data.browserAccountId}:{}),guestUid:uid};
 const selected=path.join(profile,'mac-model-selection.json');
 if(fs.existsSync(selected)){if(JSON.stringify(privateJson(selected))!==JSON.stringify(selection))throw Error('Original selection preserved')}
 else fs.writeFileSync(selected,JSON.stringify(selection),{flag:'wx',mode:384});
 if(!loaded){
  const spec={Label:job,ProgramArguments:[node,path.join(packageDir,'scripts/run-dev-electron.js')],WorkingDirectory:packageDir,EnvironmentVariables:env,
   RunAtLoad:true,KeepAlive:false,ProcessType:'Background',Nice:19,StandardOutPath:path.join(stage,'runtime.stdout'),StandardErrorPath:path.join(stage,'runtime.stderr')};
  if(fs.existsSync(plist)){const old=JSON.parse(cp.execFileSync('/usr/bin/plutil',['-convert','json','-o','-',plist],{encoding:'utf8'}));if(canonical(old)!==canonical(spec)){const corrected={...old,EnvironmentVariables:{...old.EnvironmentVariables,MCP_MODE:'false',AGLIT_DEV_PREBUILT_ENTRY:env.AGLIT_DEV_PREBUILT_ENTRY,AGLIT_DEV_AUTO_RESTART:'0',...(data.phoneBridgeOrigin?{AGLIT_HOST_IOS_DEVICE_BRIDGE_URL:data.phoneBridgeOrigin}:{})}};if(loaded||canonical(corrected)!==canonical(spec))throw Error('Original source launcher preserved');const update=plist+'.'+crypto.randomUUID()+'.json';fs.writeFileSync(update,JSON.stringify(spec),{flag:'wx',mode:384});const next=update+'.plist';cp.execFileSync('/usr/bin/plutil',['-convert','xml1','-o',next,update]);fs.chmodSync(next,384);fs.renameSync(next,plist);fs.unlinkSync(update)}}
  else{const json=plist+'.json';fs.writeFileSync(json,JSON.stringify(spec),{flag:'wx',mode:384});cp.execFileSync('/usr/bin/plutil',['-convert','xml1','-o',plist,json]);fs.chmodSync(plist,384);fs.unlinkSync(json)}
  cp.execFileSync('/bin/launchctl',['bootstrap','gui/'+uid,plist]);
 }
 notify('start');
 const assertLauncher=()=>{
  const result=cp.spawnSync('/bin/launchctl',['print','gui/'+uid+'/'+job],{encoding:'utf8',maxBuffer:65536});
  let status;
  if(result.error||result.signal)status='inspection-unavailable';
  else if(result.status!==0)status='unloaded';
  else{
   const state=result.stdout.match(/^\s*state\s*=\s*([^\r\n]+)$/m)?.[1]?.trim();
   const ran=/^\s*runs\s*=\s*[1-9][0-9]*\s*$/m.test(result.stdout)||/^\s*last exit code\s*=/m.test(result.stdout)||/^\s*last terminating signal\s*=/m.test(result.stdout);
   if(!state)status='inspection-unavailable';
   else if(state==='exited'||state==='not running'&&ran)status='exited';
  }
  if(status){process.stderr.write(JSON.stringify({kind:'aglit-development-launcher-failed-v1',phase:'start',status})+'\n');throw Error('Development launcher unavailable');}
 };
 for(;;){
  if(JSON.stringify(privateJson(path.join(profile,'native-local-owner.json')))!==JSON.stringify(owner))throw Error();
  let healthy=false;
  try{const result=await fetch('http://127.0.0.1:49117/health',{signal:AbortSignal.timeout(3000),redirect:'error'});if(result.ok)healthy=(await result.json()).localGuestSafe===true;}catch{}
  if(healthy){
   const consent=JSON.parse(cp.execFileSync('/usr/bin/python3',[path.join(source,'scripts/deploy/managed-macos-tcc.py'),'--resolve-customer-capture-prompts-only'],{encoding:'utf8',stdio:['ignore','pipe','pipe'],maxBuffer:16384}));
   if(consent.success!==true)throw Error('Customer capture consent unavailable');
   process.stdout.write(JSON.stringify({state:'ready',source:manifest.baseCommit,vmId:owner.vmId}));return;
  }
  // Keep normal scheduling/retries unbounded; fail only on actual native launcher closure.
  assertLauncher();
  await new Promise(resolve=>setTimeout(resolve,1000));
 }
}catch{process.stderr.write(JSON.stringify({kind:'aglit-development-source-failed-v1',phase})+'\n');process.exitCode=1}});
`;

export async function startDevelopmentSourceRuntime(deps: {
  rpc(command: string, input?: Buffer): Promise<string>; node: string;
  ssh: readonly string[]; destination:string; signal:AbortSignal; assertLive():Promise<void>;
  owner: { installationId: string; hostBinding: string }; vmId: string; revision: string; provider: CustomerLocalProvider; accountId: string; browserAccountId?: string; model: string;
}) {
  const packet=await captureDevelopmentSource(deps.signal);
  const nativeResources=await captureDevelopmentNativeResources();
  const stagedInput=Buffer.from(JSON.stringify({
    ...packet,nativeResources,owner:{...deps.owner,vmId:deps.vmId,enrollmentRevision:deps.revision},
  }));
  if(stagedInput.length>64*1024**2)throw Error('Development source and native resources exceed the guest input bound');
  if(await deps.rpc(deps.node+' -e '+shellQuote(stageSource),stagedInput)!=='staged')throw Error('Development guest source preparation failed');
  const services=await startHostSourceServices({root:path.resolve(__dirname,'../../..'),ssh:deps.ssh,destination:deps.destination,signal:deps.signal,assertLive:deps.assertLive});
  try {
  const result=JSON.parse(await deps.rpc(deps.node+' -e '+shellQuote(startSource),Buffer.from(JSON.stringify({
    ...deps.owner,vmId:deps.vmId,enrollmentRevision:deps.revision,accountId:deps.accountId,provider:deps.provider,...(deps.browserAccountId?{browserAccountId:deps.browserAccountId}:{}),model:deps.model,compiledRuntime:packet.compiledRuntime,
    ...(process.env.AGLIT_HOST_IOS_DEVICE_BRIDGE_URL ? {phoneBridgeOrigin:process.env.AGLIT_HOST_IOS_DEVICE_BRIDGE_URL}:{}),
  }))));
  if(result.state!=='ready'||result.vmId!==deps.vmId||!/^[a-f0-9]{40}$/.test(result.source))throw Error('Actual development guest runtime unavailable');
  return services;
  }catch(error){await services.close();throw error;}
}
