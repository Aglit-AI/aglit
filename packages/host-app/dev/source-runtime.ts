import type { CustomerLocalProvider } from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import { shellQuote } from '../electron/customer-mac-guest-provisioning';
import { captureDevelopmentSource, captureDevelopmentNativeResources } from './source-packet.cjs';

const stageSource = String.raw`
const fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process'),crypto=require('crypto');
let input='';process.stdin.on('data',b=>{input+=b;if(input.length>64*1024**2)process.exit(1)});
process.stdin.on('end',()=>{let incoming;try{
 const data=JSON.parse(input),home=os.homedir(),uid=process.getuid(),profile=path.join(home,'Library/Application Support/Aglit Customer Guest/profile');
 const ownerFile=path.join(profile,'native-local-owner.json'),st=fs.lstatSync(ownerFile);
 if(!st.isFile()||st.isSymbolicLink()||st.uid!==uid||(st.mode&63)||st.nlink!==1||st.size>4096)throw Error();
 const owner=JSON.parse(fs.readFileSync(ownerFile,'utf8'));
 if(owner.kind!=='customer-local-guest-owner-v1'||owner.guestUid!==uid||['installationId','hostBinding','vmId','enrollmentRevision'].some(k=>owner[k]!==data.owner[k]))throw Error();
 const manifest=data.manifest;
 if(manifest.kind!=='aglit-local-development-source-v1'||!Array.isArray(manifest.files)||manifest.files.length<1||manifest.files.length>10000||!/^[a-f0-9]{40}$/.test(manifest.baseCommit))throw Error();
 const files=manifest.files.map(row=>{if(typeof row.path!=='string'||row.path.startsWith('/')||row.path.split('/').some(p=>!p||p==='..'||p==='.git'||p==='.env'||p==='node_modules')||
  !Number.isSafeInteger(row.bytes)||row.bytes<0||row.bytes>128*1024**2||!/^[a-f0-9]{64}$/.test(row.sha256))throw Error();return row.path;});
 if(new Set(files).size!==files.length||manifest.files.reduce((n,row)=>n+row.bytes,0)>512*1024**2)throw Error();
 let root=path.join(home,'Library/Application Support/Aglit Host Development');
 const directory=p=>{if(!fs.existsSync(p))fs.mkdirSync(p,{mode:448});const st=fs.lstatSync(p);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==uid||(st.mode&18)||fs.realpathSync(p)!==p)throw Error();};
 directory(root);root=path.join(root,'sources');directory(root);root=path.join(root,owner.vmId);directory(root);
 incoming=fs.mkdtempSync(path.join(root,'.incoming-'));fs.chmodSync(incoming,448);
 const archive=Buffer.from(data.archive,'base64');if(archive.length>48*1024**2||crypto.createHash('sha256').update(archive).digest('hex')!==data.archiveSha256)throw Error();
 const tar=path.join(incoming,'source.tar.gz');fs.writeFileSync(tar,archive,{flag:'wx',mode:384});
 const listed=cp.execFileSync('/usr/bin/tar',['-tzf',tar],{encoding:'utf8',maxBuffer:4*1024**2}).trim().split('\n').sort();
 if(JSON.stringify(listed)!==JSON.stringify(files.slice().sort()))throw Error();
 const unpacked=path.join(incoming,'unpacked');directory(unpacked);cp.execFileSync('/usr/bin/tar',['-xzf',tar,'-C',unpacked,'--no-same-owner','--no-same-permissions']);
 for(const row of manifest.files){const file=path.join(unpacked,row.path),st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.uid!==uid||st.nlink!==1||st.size!==row.bytes||crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==row.sha256)throw Error();}
 const workspace=path.join(root,'workspace');directory(workspace);
 const write=(file,bytes)=>{let dir=workspace;for(const segment of path.relative(workspace,path.dirname(file)).split('/').filter(Boolean)){dir=path.join(dir,segment);directory(dir)}
  if(fs.existsSync(file)){const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.uid!==uid||st.nlink!==1)throw Error();if(fs.readFileSync(file).equals(bytes))return;}
  const temp=file+'.'+crypto.randomUUID();fs.writeFileSync(temp,bytes,{flag:'wx',mode:384});fs.renameSync(temp,file);};
 for(const row of manifest.files)write(path.join(workspace,row.path),fs.readFileSync(path.join(unpacked,row.path)));
 if(data.fleet?.kind!=='aglit-fleet-public-key-exclusions-v1'||!Array.isArray(data.fleet.publicKeys)||data.fleet.publicKeys.length<1||data.fleet.publicKeys.length>100)throw Error();
 for(const key of data.fleet.publicKeys)if(typeof key!=='string'||key.includes('PRIVATE KEY')||crypto.createPublicKey(key).asymmetricKeyType!=='rsa')throw Error();
 write(path.join(workspace,'aglit-development-source.json'),Buffer.from(JSON.stringify(manifest)));
 write(path.join(workspace,'aglit-development-fleet-exclusions.json'),Buffer.from(JSON.stringify(data.fleet)));
 const nativeNames=['screen-capture-helper','screen-capture-helper.app/Contents/Info.plist','screen-capture-helper.app/Contents/_CodeSignature/CodeResources','screen-capture-helper.app/Contents/MacOS/screen-capture-helper'];
 if(!Array.isArray(data.nativeResources)||data.nativeResources.length!==nativeNames.length)throw Error('Development capture resources required');
 for(const [i,row] of data.nativeResources.entries()){
  if(row.name!==nativeNames[i]||typeof row.bytes!=='string'||row.bytes.length>24*1024**2)throw Error('Closed development capture resource required');
  const bytes=Buffer.from(row.bytes,'base64');if(!bytes.length||crypto.createHash('sha256').update(bytes).digest('hex')!==row.sha256)throw Error('Development capture bytes changed');
  const file=path.join(workspace,'packages/desktop-app/dist-dev-electron/desktop-app/bin',row.name);
  write(file,bytes);fs.chmodSync(file,row.name.endsWith('.plist')||row.name.endsWith('/CodeResources')?384:448);
 }
 const helper=path.join(workspace,'packages/desktop-app/dist-dev-electron/desktop-app/bin/screen-capture-helper.app');
 cp.execFileSync('/usr/bin/codesign',['--verify','--strict','-R','=identifier \"ai.aglit.desktop.screen-capture-helper\" and anchor apple generic and certificate leaf[subject.OU] = \"8DVJD3J343\"',helper]);
 cp.execFileSync('/usr/bin/python3',[path.join(workspace,'scripts/deploy/managed-macos-tcc.py'),'--customer-guest-bootstrap'],{stdio:['ignore','ignore','pipe']});
 process.stdout.write('staged');
}catch{process.exitCode=1}finally{if(incoming)fs.rmSync(incoming,{recursive:true,force:true})}});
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
 const oauthVersion=require(path.join(source,'packages/host-setup-shared/src/contracts/oauth-proxy-release.cjs')).oauthProxyLibraryRelease.version;
 const oauthDirectory=path.join(runtime,'oauth-proxy-'+oauthVersion);
 const env={HOME:home,USER:os.userInfo().username,LOGNAME:os.userInfo().username,PATH:path.dirname(node)+':'+tools+':/usr/bin:/bin:/usr/sbin:/sbin',
  NODE_ENV:'development',AGLIT_LOCAL_GUEST:'1',...(data.provider!=='codex'?{AGLIT_DEV_OAUTH_PROXY_DIRECTORY:oauthDirectory}:{}),CI:'1',CSC_NAME:'-',MCP_MODE:'false',AGLIT_DEV_USER_DATA_PATH:profile,AGLIT_DEV_ELECTRON_USER_DATA_PATH:profile,
  AGLIT_DEV_SERVER_PORT:'49117',AGLIT_DEV_REMOTE_ACCESS_SERVER_PORT:'49118',AGLIT_DEV_REMOTE_CHAT_PORT:'49119',AGLIT_DEV_REMOTE_WEBHOOK_PORT:'49120',AGLIT_DEV_ELECTRON_BRIDGE_PORT:'49121',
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
 if(!loaded){
  if(data.provider!=='codex'&&!fs.existsSync(oauthDirectory))run(node,[path.join(source,'scripts/dev/stage-oauth-proxy.mjs'),oauthDirectory],source);
  notify('dependencies');
  run(pnpm,['install','--filter','@aglit-ai/desktop-app...','--frozen-lockfile','--ignore-scripts','--package-import-method=clone'],source);
  run(node,['-e','require(require.resolve("electron/install"))'],packageDir);
  notify('build');run(pnpm,['run','build:deps:raw'],packageDir);
 }
 // The hidden native WebRTC renderer consumes the same source Vite surface as
 // ordinary local development; an API-only guest cannot publish an RTC answer.
 const rendererJob=job+'.renderer',rendererPlist=path.join(stage,'renderer.plist');
 const vite=path.join(path.dirname(require.resolve('vite/package.json',{paths:[packageDir]})),'bin/vite.js');
 const rendererSpec={Label:rendererJob,ProgramArguments:[node,vite,'--host','127.0.0.1','--port','5174','--strictPort'],WorkingDirectory:packageDir,EnvironmentVariables:env,
  RunAtLoad:true,KeepAlive:false,ProcessType:'Background',Nice:19,StandardOutPath:path.join(stage,'renderer.stdout'),StandardErrorPath:path.join(stage,'renderer.stderr')};
 if(fs.existsSync(rendererPlist)){
  const old=JSON.parse(cp.execFileSync('/usr/bin/plutil',['-convert','json','-o','-',rendererPlist],{encoding:'utf8'}));
  if(canonical(old)!==canonical(rendererSpec))throw Error('Original source renderer launcher preserved');
 }else{
  const json=rendererPlist+'.json';fs.writeFileSync(json,JSON.stringify(rendererSpec),{flag:'wx',mode:384});
  cp.execFileSync('/usr/bin/plutil',['-convert','xml1','-o',rendererPlist,json]);fs.chmodSync(rendererPlist,384);fs.unlinkSync(json);
 }
 if(cp.spawnSync('/bin/launchctl',['print','gui/'+uid+'/'+rendererJob],{stdio:'ignore'}).status!==0)
  cp.execFileSync('/bin/launchctl',['bootstrap','gui/'+uid,rendererPlist]);
 notify('start');
 const rendererDeadline=Date.now()+120000;
 for(;;){
  const status=cp.spawnSync('/bin/launchctl',['print','gui/'+uid+'/'+rendererJob],{encoding:'utf8'});
  if(Date.now()>=rendererDeadline||status.status!==0||/last exit code = [1-9][0-9]*/.test(status.stdout))throw Error('Development source renderer unavailable');
  try{
   const response=await fetch('http://127.0.0.1:5174/?aglitRemoteDesktopHost=1',{signal:AbortSignal.timeout(3000),redirect:'error'});
   if(response.ok&&response.headers.get('content-type')?.includes('text/html')){
    const html=await response.text();if(html.length<1048576&&html.includes('/src/main.tsx'))break;
   }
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
  if(fs.existsSync(plist)){const old=JSON.parse(cp.execFileSync('/usr/bin/plutil',['-convert','json','-o','-',plist],{encoding:'utf8'}));if(canonical(old)!==canonical(spec)){const corrected={...old,EnvironmentVariables:{...old.EnvironmentVariables,MCP_MODE:'false'}};if(old.EnvironmentVariables?.MCP_MODE!=='true'||canonical(corrected)!==canonical(spec))throw Error('Original source launcher preserved');const update=plist+'.'+crypto.randomUUID()+'.json';fs.writeFileSync(update,JSON.stringify(spec),{flag:'wx',mode:384});const next=update+'.plist';cp.execFileSync('/usr/bin/plutil',['-convert','xml1','-o',next,update]);fs.chmodSync(next,384);fs.renameSync(next,plist);fs.unlinkSync(update)}}
  else{const json=plist+'.json';fs.writeFileSync(json,JSON.stringify(spec),{flag:'wx',mode:384});cp.execFileSync('/usr/bin/plutil',['-convert','xml1','-o',plist,json]);fs.chmodSync(plist,384);fs.unlinkSync(json)}
  cp.execFileSync('/bin/launchctl',['bootstrap','gui/'+uid,plist]);
 }
 notify('start');
 const runtimeDeadline=Date.now()+300000;
 for(;;){
  if(JSON.stringify(privateJson(path.join(profile,'native-local-owner.json')))!==JSON.stringify(owner))throw Error();
  const status=cp.spawnSync('/bin/launchctl',['print','gui/'+uid+'/'+job],{encoding:'utf8'});
  if(Date.now()>=runtimeDeadline||status.status!==0||/last exit code = [1-9][0-9]*/.test(status.stdout))throw Error('Development source runtime unavailable');
  try{const result=await fetch('http://127.0.0.1:49117/health',{signal:AbortSignal.timeout(3000),redirect:'error'});if(result.ok){const health=await result.json();
    if(health.localGuestSafe===true){process.stdout.write(JSON.stringify({state:'ready',source:manifest.baseCommit,vmId:owner.vmId}));return}}}catch{}
  await new Promise(resolve=>setTimeout(resolve,1000));
 }
}catch{process.stderr.write(JSON.stringify({kind:'aglit-development-source-failed-v1',phase})+'\n');process.exitCode=1}});
`;

export async function startDevelopmentSourceRuntime(deps: {
  rpc(command: string, input?: Buffer): Promise<string>; node: string;
  owner: { installationId: string; hostBinding: string }; vmId: string; revision: string; provider: CustomerLocalProvider; accountId: string; browserAccountId?: string; model: string;
}) {
  const packet=captureDevelopmentSource();
  const nativeResources=await captureDevelopmentNativeResources();
  if(await deps.rpc(deps.node+' -e '+shellQuote(stageSource),Buffer.from(JSON.stringify({
    ...packet,nativeResources,owner:{...deps.owner,vmId:deps.vmId,enrollmentRevision:deps.revision},
  })))!=='staged')throw Error('Development guest source preparation failed');
  const result=JSON.parse(await deps.rpc(deps.node+' -e '+shellQuote(startSource),Buffer.from(JSON.stringify({
    ...deps.owner,vmId:deps.vmId,enrollmentRevision:deps.revision,accountId:deps.accountId,provider:deps.provider,...(deps.browserAccountId?{browserAccountId:deps.browserAccountId}:{}),model:deps.model,
  }))));
  if(result.state!=='ready'||result.vmId!==deps.vmId||!/^[a-f0-9]{40}$/.test(result.source))throw Error('Actual development guest runtime unavailable');
}
