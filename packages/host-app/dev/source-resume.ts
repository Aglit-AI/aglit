// Development-only read admission. Never repairs a receipt, starts a process,
// imports an account, or changes a workspace used by an existing native job.
import { shellQuote } from '../electron/customer-mac-guest-provisioning';

export const developmentSourceIdleSource = String.raw`
function assertDevelopmentSourceIdle(source){
 const imageRoot=path.join(source,'packages/desktop-app/.cache/dev-electron-dist')+path.sep;
 if(cp.execFileSync('/bin/ps',['-axo','comm='],{encoding:'utf8',maxBuffer:1024*1024}).split('\n').some(p=>p.trim().startsWith(imageRoot)))throw Error('Existing development executable remains in use');
 const ports=cp.spawnSync('/usr/sbin/lsof',['-nP','-iTCP:49117-49121','-sTCP:LISTEN','-Fp'],{encoding:'utf8',maxBuffer:16384});
 if(ports.error||ports.signal||ports.status!==1||ports.stdout.trim()||ports.stderr.trim())throw Error('Existing development listener remains in use');
}
`;

const probe = developmentSourceIdleSource + String.raw`
const fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process'),crypto=require('crypto');
let input='';process.stdin.on('data',b=>{input+=b;if(input.length>4*1024**2)process.exit(1)});
process.stdin.on('end',async()=>{let phase='resume-owner';try{
 const data=JSON.parse(input),uid=process.getuid(),home=os.homedir(),root=path.join(home,'Library/Application Support/Aglit Host Development');
 const profile=path.join(home,'Library/Application Support/Aglit Customer Guest/profile'),source=path.join(root,'sources',data.owner.vmId,'workspace');
 const directory=p=>{const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==uid||(s.mode&18)||fs.realpathSync(p)!==p)throw Error()};
 const read=(file,maximum=4*1024**2)=>{let parent=path.dirname(file);while(parent!==home){directory(parent);parent=path.dirname(parent)}const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const s=fs.fstatSync(fd);if(!s.isFile()||s.uid!==uid||s.nlink!==1||(s.mode&63)||s.size<0||s.size>maximum||fs.realpathSync(file)!==file)throw Error();const bytes=fs.readFileSync(fd);const after=fs.fstatSync(fd),leaf=fs.lstatSync(file);if(['dev','ino','size','mtimeMs','ctimeMs','mode'].some(k=>s[k]!==after[k]||s[k]!==leaf[k]))throw Error();return bytes}finally{fs.closeSync(fd)}};
 const json=file=>JSON.parse(read(file));
 if(uid!==501||!/^VirtualMac[0-9,]+$/.test(cp.execFileSync('/usr/sbin/sysctl',['-n','hw.model'],{encoding:'utf8'}).trim()))throw Error();
 const job='ai.aglit.development.guest.'+data.owner.vmId;
 const state=cp.spawnSync('/bin/launchctl',['print','gui/'+uid+'/'+job],{encoding:'utf8',maxBuffer:65536});
 if(state.error||state.signal)throw Error();
 if(state.status!==0){if(!/Could not find service/.test(state.stderr))throw Error();assertDevelopmentSourceIdle(source);process.stdout.write(JSON.stringify({state:'absent'}));return;}
 const owner=json(path.join(profile,'native-local-owner.json'));
 if(owner.kind!=='customer-local-guest-owner-v1'||owner.guestUid!==uid||Object.keys(owner).sort().join(',')!=='enrollmentRevision,guestUid,hostBinding,installationId,kind,vmId'||['installationId','hostBinding','vmId','enrollmentRevision'].some(k=>owner[k]!==data.owner[k]))throw Error();
 phase='resume-plist';const plistFile=path.join(root,'source-runtime',owner.vmId,'runtime.plist');read(plistFile);
 const plist=JSON.parse(cp.execFileSync('/usr/bin/plutil',['-convert','json','-o','-',plistFile],{encoding:'utf8',maxBuffer:65536}));
 const expectedNode=path.join(root,'runtime/node-v25.6.0-darwin-arm64/bin/node');
 if(JSON.stringify(plist.ProgramArguments)!==JSON.stringify([expectedNode,path.join(source,'packages/desktop-app/scripts/run-dev-electron.js')])||plist.WorkingDirectory!==path.join(source,'packages/desktop-app')||
    plist.EnvironmentVariables?.AGLIT_DEV_USER_DATA_PATH!==profile||plist.EnvironmentVariables?.AGLIT_DEV_ELECTRON_USER_DATA_PATH!==profile||plist.EnvironmentVariables?.AGLIT_LOCAL_GUEST!=='1'||
    plist.EnvironmentVariables?.AGLIT_DEV_SIGNED_CUSTOMER_CONTAINER!=='1'||plist.EnvironmentVariables?.NODE_ENV!=='development')throw Error();
 if(!/^packages\/desktop-app\/dist-dev-electron\/host-builds\/[a-f0-9]{64}$/.test(data.packet.compiledRuntime)||plist.Label!==job||plist.EnvironmentVariables?.AGLIT_DEV_PREBUILT_ENTRY!==path.join(source,data.packet.compiledRuntime,'desktop-app/electron/main.js'))throw Error('Existing development source differs; stop its original runtime before updating');
 if(!data.account){process.stdout.write(JSON.stringify({state:'loaded'}));return;}
 phase='resume-manifest';if(JSON.stringify(json(path.join(source,'aglit-development-source.json')))!==JSON.stringify(data.packet.sourceManifest)||JSON.stringify(json(path.join(source,'aglit-development-transfer.json')))!==JSON.stringify(data.packet.manifest))throw Error();
 phase='resume-files';for(const row of data.packet.manifest.files){if(typeof row.path!=='string'||row.path.startsWith('/')||row.path.split('/').some(p=>!p||p==='..'||p==='.'||p==='node_modules'))throw Error();const bytes=read(path.join(source,row.path),128*1024**2);if(bytes.length!==row.bytes||crypto.createHash('sha256').update(bytes).digest('hex')!==row.sha256)throw Error();}
 phase='resume-selection';const selection=json(path.join(profile,'mac-model-selection.json'));
 if(selection.kind!=='customer-mac-model-selection-v1'||selection.guestUid!==uid||selection.provider!=='codex'||selection.accountId!==data.account.accountId||selection.browserAccountId!==data.account.browserAccountId||selection.model!==data.account.model||['installationId','hostBinding','vmId','enrollmentRevision'].some(k=>selection[k]!==owner[k]))throw Error();
 phase='resume-account';const copied=json(path.join(profile,'provider-account-copies/codex.json'));
 if(copied.version!==1||copied.state!=='ready'||copied.provider!=='codex'||copied.accountId!==data.account.accountId||['installationId','hostBinding','vmId'].some(k=>copied[k]!==owner[k]))throw Error();
 // Normal official token refresh may change bytes. Preserve that login while
 // retaining the same private native account binding and canonical token shape.
 phase='resume-credential';const credential=read(path.join(home,'.codex/auth.json'),1048576);
 try{const auth=JSON.parse(credential.toString('utf8'));if(auth.auth_mode!=='chatgpt'||!auth.tokens?.access_token||!auth.tokens?.refresh_token||!auth.tokens?.id_token)throw Error()}finally{credential.fill(0)}
 phase='resume-vendor';if(data.account.native){
  for(const [names,id,team,version]of [[['Google Chrome.app'],'com.google.Chrome','EQHXZ8M8AV',data.account.native.chrome],[['Codex.app','ChatGPT.app'],'com.openai.codex','2DC432GLL2',data.account.native.codex]]){
   const app=names.flatMap(name=>['/Applications',path.join(home,'Applications')].map(dir=>path.join(dir,name))).find(p=>fs.existsSync(p));
   if(!app||fs.lstatSync(app).isSymbolicLink()||fs.realpathSync(app)!==app)throw Error();
   cp.execFileSync('/usr/bin/codesign',['--verify','--deep','--strict','-R','=identifier "'+id+'" and anchor apple generic and certificate leaf[subject.OU] = "'+team+'"',app],{stdio:'ignore'});
   if(cp.execFileSync('/usr/libexec/PlistBuddy',['-c','Print :CFBundleShortVersionString',path.join(app,'Contents/Info.plist')],{encoding:'utf8'}).trim()!==version)throw Error('Native vendor version changed; bootstrap requires an idle original runtime');
  }
 }
 phase='resume-capture';const capture=path.join(source,'packages/desktop-app/dist-dev-electron/desktop-app/bin/screen-capture-helper.app');
 cp.execFileSync('/usr/bin/codesign',['--verify','--strict','-R','=identifier "ai.aglit.desktop.screen-capture-helper" and anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"',capture],{stdio:'ignore'});
 phase='resume-container';const app=path.join(source,'packages/desktop-app/.cache/dev-electron-dist/Aglit AI (Dev).app');
 require(path.join(source,'packages/desktop-app/scripts/customer-development-electron.cjs')).verifySignedContainer({app,workspace:source,compiledRuntime:data.packet.compiledRuntime});
 phase='resume-listener';const listener=cp.spawnSync('/usr/sbin/lsof',['-nP','-iTCP:49117','-sTCP:LISTEN','-Fp'],{encoding:'utf8',maxBuffer:4096});
 const pids=[...new Set((listener.stdout.match(/^p[0-9]+$/gm)||[]).map(v=>v.slice(1)))];
 if(listener.error||listener.signal||listener.status!==0||pids.length!==1)throw Error('Existing development runtime is not ready');
 const launcher=state.stdout.match(/^\s*pid\s*=\s*([0-9]+)\s*$/m)?.[1];if(!launcher)throw Error('Existing development runtime is not running');
 const occurrence=cp.execFileSync('/bin/ps',['-p',pids[0],'-o','lstart=,ppid=,uid=,comm='],{encoding:'utf8',maxBuffer:4096}).trim();
 phase='resume-image';const executable=cp.execFileSync('/bin/ps',['-p',pids[0],'-o','comm='],{encoding:'utf8',maxBuffer:4096}).trim();
 const node=path.join(root,'runtime/node-v25.6.0-darwin-arm64/bin/node');
 const image=path.join(app,'Contents/MacOS/Electron'),alias=path.join(path.dirname(app),'Electron.app');
 if(executable===node){if(fs.realpathSync(node)!==node)throw Error();}
 else{
  const aliasImage=path.join(alias,'Contents/MacOS/Electron');
  if(executable!==image&&executable!==aliasImage)throw Error();
  if(executable===aliasImage){
   const link=fs.lstatSync(alias);
   if(!link.isSymbolicLink()||link.uid!==uid||link.nlink!==1||fs.readlinkSync(alias)!=='Aglit AI (Dev).app'||fs.realpathSync(alias)!==app)throw Error('Original development executable alias required');
  }
  // Both accepted spellings must resolve to the same already verified signed
  // container image; a different app or arbitrary symlink grants no custody.
  if(fs.realpathSync(image)!==image||fs.realpathSync(executable)!==image)throw Error();
 }
 phase='resume-ancestry';let ancestor=pids[0];for(let depth=0;ancestor!==launcher&&depth<16;depth++){
  const row=cp.execFileSync('/bin/ps',['-p',ancestor,'-o','uid=,ppid='],{encoding:'utf8',maxBuffer:256}).trim().split(/\s+/);
  if(row.length!==2||row[0]!==String(uid)||!/^\d+$/.test(row[1])||Number(row[1])<2)throw Error();ancestor=row[1];
 }
 if(ancestor!==launcher)throw Error('Original development launcher ancestry required');
 const launcherOccurrence=cp.execFileSync('/bin/ps',['-p',launcher,'-o','lstart=,ppid=,uid=,comm='],{encoding:'utf8',maxBuffer:4096}).trim();
 const canonical=value=>JSON.stringify(value,(_,entry)=>entry&&typeof entry==='object'&&!Array.isArray(entry)?Object.fromEntries(Object.entries(entry).sort(([a],[b])=>a.localeCompare(b))):entry);
 const assertContinuity=()=>{
  const current=cp.spawnSync('/bin/launchctl',['print','gui/'+uid+'/'+job],{encoding:'utf8',maxBuffer:65536});
  const listeners=cp.spawnSync('/usr/sbin/lsof',['-nP','-iTCP:49117','-sTCP:LISTEN','-Fp'],{encoding:'utf8',maxBuffer:4096});
  if(current.error||current.signal||current.status!==0||current.stdout.match(/^\s*pid\s*=\s*([0-9]+)\s*$/m)?.[1]!==launcher||
     listeners.error||listeners.signal||listeners.status!==0||JSON.stringify([...new Set(listeners.stdout.match(/^p[0-9]+$/gm)||[])])!==JSON.stringify(pids.map(id=>'p'+id))||
     cp.execFileSync('/bin/ps',['-p',launcher,'-o','lstart=,ppid=,uid=,comm='],{encoding:'utf8',maxBuffer:4096}).trim()!==launcherOccurrence||
     cp.execFileSync('/bin/ps',['-p',pids[0],'-o','lstart=,ppid=,uid=,comm='],{encoding:'utf8',maxBuffer:4096}).trim()!==occurrence||
     JSON.stringify(json(path.join(profile,'native-local-owner.json')))!==JSON.stringify(owner)||JSON.stringify(json(path.join(profile,'mac-model-selection.json')))!==JSON.stringify(selection)||
     JSON.stringify(json(path.join(profile,'provider-account-copies/codex.json')))!==JSON.stringify(copied)||
     canonical(JSON.parse(cp.execFileSync('/usr/bin/plutil',['-convert','json','-o','-',plistFile],{encoding:'utf8',maxBuffer:65536})))!==canonical(plist))throw Error('Original development continuity changed');
 };
 for(;;){
  phase='resume-continuity';assertContinuity();
  phase='resume-health';let ready=false;
  try{
   const response=await fetch('http://127.0.0.1:49117/health',{redirect:'error'});
   const health=await response.json();
   if(!health||typeof health!=='object'||Array.isArray(health)||health.localGuestSafe===false)throw Error('Original development scope is not safe');
   if(response.status===503){
    if(health.server!=='deploy-supervisor'||!['starting','unavailable'].includes(health.status)||health.localGuestSafe!==undefined)throw Error('Unknown development health state');
   }else{
    if(!response.ok||!['ok','starting','degraded'].includes(health.status)||health.localGuestSafe!==true)throw Error('Original development scope is not ready');
    ready=true;
   }
  }catch(error){if(!['ECONNREFUSED','ECONNRESET'].includes(error?.cause?.code))throw error;}
  phase='resume-continuity';assertContinuity();
  if(ready)break;
  await new Promise(resolve=>setTimeout(resolve,1000));
 }
 process.stdout.write(JSON.stringify({state:'ready',source:data.packet.sourceManifest.baseCommit,vmId:owner.vmId}));
}catch{process.stderr.write(JSON.stringify({kind:'aglit-development-source-failed-v1',phase})+'\n');process.exitCode=1}});
`;

export async function probeDevelopmentSourceRuntime(deps: {
  rpc(command:string,input?:Buffer):Promise<string>; node:string;
  owner:{installationId:string;hostBinding:string;vmId:string;enrollmentRevision:string};
  packet:{compiledRuntime:string;sourceManifest:unknown;manifest:unknown};
  account?:{accountId:string;browserAccountId?:string;model:string;native?:{chrome:string;codex:string}};
}):Promise<{state:'absent'|'loaded'|'ready';source?:string;vmId?:string}> {
 const job='gui/501/ai.aglit.development.guest.'+deps.owner.vmId;
 const image='"$HOME/Library/Application Support/Aglit Host Development/sources/'+deps.owner.vmId+'/workspace/packages/desktop-app/.cache/dev-electron-dist/"';
 const command='if test ! -e '+deps.node+'; then state=$(/bin/launchctl print '+shellQuote(job)+' 2>&1); aglit_resume_exit=$?; test "$aglit_resume_exit" -ne 0 && printf "%s" "$state" | /usr/bin/grep -F "Could not find service" >/dev/null || exit 1; '+
  'if /bin/ps -axo comm= | /usr/bin/grep -F '+image+' >/dev/null; then exit 1; fi; ports=$(/usr/sbin/lsof -nP -iTCP:49117-49121 -sTCP:LISTEN -Fp 2>&1); aglit_resume_exit=$?; test "$aglit_resume_exit" = 1 && test -z "$ports" || exit 1; /bin/cat >/dev/null; printf \'{"state":"absent"}\'; '+
  'else test ! -L '+deps.node+' && test "$(/usr/bin/shasum -a 256 '+deps.node+' | /usr/bin/cut -d " " -f 1)" = b7512d27cbbe6127b514d9993280a628bf7c56f963fd1cf3be8020b888e0dfba && '+deps.node+' -e '+shellQuote(probe)+'; fi';
 const result=JSON.parse(await deps.rpc(command,Buffer.from(JSON.stringify({owner:deps.owner,packet:{compiledRuntime:deps.packet.compiledRuntime,sourceManifest:deps.packet.sourceManifest,manifest:deps.packet.manifest},...(deps.account?{account:deps.account}:{})}))));
 if(!result||!['absent','loaded','ready'].includes(result.state)||Object.keys(result).sort().join(',')!==(result.state==='ready'?'source,state,vmId':'state')||result.state==='ready'&&(result.vmId!==deps.owner.vmId||typeof result.source!=='string'||!/^[a-f0-9]{40}$/.test(result.source)))throw Error('Original development resume proof unavailable');
 return result;
}
