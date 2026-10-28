// Development-only entry for an already enrolled MAS VM. It never creates or
// starts a VM, installs a public baseline, imports accounts, or edits Host state.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { isIP } from 'node:net';
import requestSchema from './existing-mac-store-source.schema.json';
import recordSchema from '../../host-setup-shared/src/contracts/customer-mac-store-guest.schema.json';
import vendorSchema from '../../../scripts/vm/mac/customer-vendor-consumer.schema.json';
import { parseFactoryJson, validateCustomerMacFactorySourceValue } from '../electron/customer-mac-factory-contract';
import { customerPhysicalHostBinding } from '../../host-setup-shared/src/native/local-host-hardware';
import { customerGuestSshOptions,customerGuestStopCommand, shellQuote } from '../electron/customer-mac-guest-provisioning';
import { customerDevelopmentNodePreparation } from './guest-prerequisites';
import { captureDevelopmentSource } from './source-packet.cjs';
import { startDevelopmentSourceRuntime } from './source-runtime';
import {customerSourceLeaseLauncher} from './source-lease-launcher';
import {openExistingMacStoreSourceHost} from './existing-mac-store-source-host';
import {SourceDevelopmentDiagnostics} from './source-diagnostics';

type Request = ({profile:'base';developmentProfileId?:never}|{profile?:'development';developmentProfileId:string}) & { kind: string; nativeVmId: string; configurationSha256: string;
  physicalHostUuid: string; guestUuid: string; guestIp: string; enginePid: number; enrollmentRevision: string;
  accountId: string; model: string; leaseMinutes: number };
const unavailable = () => Error('Original enrolled MAS development guest unavailable');
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const stamp = (s: fs.Stats) => [s.dev,s.ino,s.size,s.uid,s.mode,s.nlink,s.mtimeMs,s.ctimeMs].join(':');
function read(file: string, maximum = 1048576): Buffer {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const before = fs.fstatSync(fd);
    if (!before.isFile() || before.uid !== process.getuid?.() || before.nlink !== 1 || (before.mode & 0o777) !== 0o600 ||
        before.size < 1 || before.size > maximum || fs.realpathSync(file) !== file) throw unavailable();
    const bytes = fs.readFileSync(fd);
    if (stamp(fs.fstatSync(fd)) !== stamp(before) || stamp(fs.lstatSync(file)) !== stamp(before)) { bytes.fill(0); throw unavailable(); }
    return bytes;
  } finally { fs.closeSync(fd); }
}
function json(file: string, maximum?: number) { const bytes = read(file, maximum); try { return JSON.parse(bytes.toString('utf8')); } finally { bytes.fill(0); } }
function directory(file: string) {
  const s = fs.lstatSync(file);
  if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== process.getuid?.() || (s.mode & 0o077) || fs.realpathSync(file) !== file) throw unavailable();
}
const native = (file: string, args: string[], maximum = 32768) => execFileSync(file,args,{encoding:'utf8',timeout:5000,maxBuffer:maximum,stdio:['ignore','pipe','pipe']});

// No credentials or SDK tokens leave this fixed read program. The existing
// receipt hash is checked in memory; only closed native identity metadata exits.
const inspectGuest = String.raw`
const fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process'),crypto=require('crypto');
let input='';process.stdin.on('data',b=>{input+=b;if(input.length>8192)process.exit(1)});process.stdin.on('end',()=>{try{
 const d=JSON.parse(input),uid=process.getuid(),home=os.homedir(),root=path.join(home,'Library/Application Support/Aglit Customer Guest/profile');
 const read=(file,max)=>{const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const s=fs.fstatSync(fd);if(!s.isFile()||s.uid!==uid||s.nlink!==1||(s.mode&511)!==384||s.size<1||s.size>max||fs.realpathSync(file)!==file)throw Error();return fs.readFileSync(fd)}finally{fs.closeSync(fd)}};
 const json=file=>{const b=read(file,16384);try{return JSON.parse(b.toString('utf8'))}finally{b.fill(0)}};
 if(uid!==501||!/^VirtualMac[0-9,]+$/.test(cp.execFileSync('/usr/sbin/sysctl',['-n','hw.model'],{encoding:'utf8'}).trim()))throw Error();
 const registry=cp.execFileSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8',maxBuffer:32768});
 const uuid=registry.match(/"IOPlatformUUID"\s*=\s*"([A-Fa-f0-9-]{36})"/)?.[1]?.toLowerCase();if(uuid!==d.guestUuid)throw Error();
 const owner=json(path.join(root,'native-local-owner.json'));
 if(Object.keys(owner).sort().join(',')!=='enrollmentRevision,guestUid,hostBinding,installationId,kind,vmId'||owner.kind!=='customer-local-guest-owner-v1'||owner.guestUid!==uid||['installationId','hostBinding','vmId','enrollmentRevision'].some(k=>owner[k]!==d[k]))throw Error();
 const selection=json(path.join(root,'mac-model-selection.json'));
 if(Object.keys(selection).sort().join(',')!=='accountId,browserAccountId,enrollmentRevision,guestUid,hostBinding,installationId,kind,model,provider,vmId'||selection.kind!=='customer-mac-model-selection-v1'||selection.provider!=='codex'||selection.accountId!==d.accountId||selection.browserAccountId!==d.accountId||selection.model!==d.model||selection.guestUid!==uid||['installationId','hostBinding','vmId','enrollmentRevision'].some(k=>selection[k]!==owner[k]))throw Error();
 const receipt=json(path.join(root,'provider-account-copies/codex.json'));
 if(Object.keys(receipt).sort().join(',')!=='accountId,hostBinding,installationId,provider,sha,state,version,vmId'||receipt.version!==1||receipt.state!=='ready'||receipt.provider!=='codex'||receipt.accountId!==d.accountId||['installationId','hostBinding','vmId'].some(k=>receipt[k]!==owner[k]))throw Error();
 const credential=read(path.join(home,'.codex/auth.json'),1048576);try{if(crypto.createHash('sha256').update(credential).digest('hex')!==receipt.sha)throw Error();const auth=JSON.parse(credential.toString('utf8'));if(auth.auth_mode!=='chatgpt'||auth.OPENAI_API_KEY||!auth.tokens?.id_token||!auth.tokens?.access_token||!auth.tokens?.refresh_token)throw Error()}finally{credential.fill(0)}
 const listeners=cp.spawnSync('/usr/sbin/lsof',['-nP','-iTCP:49117-49121','-iTCP:49281','-sTCP:LISTEN','-Fp'],{encoding:'utf8',maxBuffer:16384});
 if(listeners.error||listeners.signal||![0,1].includes(listeners.status)||listeners.stderr.trim())throw Error();
 const idle=listeners.status===1&&!listeners.stdout.trim();
 if(d.requireIdle&&!idle)throw Error();
 process.stdout.write(JSON.stringify({kind:'aglit-existing-mas-source-inspection-v1',owner,selection,publicRuntimeIdle:idle}));
}catch{process.exitCode=1}});`;

const launcher = String.raw`
const fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process');let input='';process.stdin.on('data',b=>{input+=b;if(input.length>8192)process.exit(1)});process.stdin.on('end',async()=>{try{
 const d=JSON.parse(input),home=os.homedir(),uid=process.getuid(),base=path.join(home,'Library/Application Support/Aglit Host Development'),workspace=path.join(base,'sources',d.vmId,'workspace'),label='ai.aglit.development.guest.'+d.vmId,target='gui/'+uid+'/'+label;
 const observed=cp.spawnSync('/bin/launchctl',['print',target],{encoding:'utf8',maxBuffer:65536});if(d.stop&&observed.status!==0&&!observed.error&&!observed.signal&&/Could not find service/.test(observed.stderr)){process.stdout.write('closed');return;}
 const specFile=path.join(base,'source-runtime',d.vmId,'runtime.plist'),st=fs.lstatSync(specFile);if(!st.isFile()||st.isSymbolicLink()||st.uid!==uid||(st.mode&63)||st.nlink!==1)throw Error();
 const spec=JSON.parse(cp.execFileSync('/usr/bin/plutil',['-convert','json','-o','-',specFile],{encoding:'utf8',maxBuffer:65536}));
 if(spec.Label!==label||spec.EnvironmentVariables?.AGLIT_DEV_SOURCE_LEASE!==d.sourceLeaseId||spec.EnvironmentVariables?.AGLIT_DEV_PREBUILT_ENTRY!==path.join(workspace,d.compiledRuntime,'desktop-app/electron/main.js')||JSON.stringify(spec.ProgramArguments)!==JSON.stringify([path.join(base,'runtime/node-v25.6.0-darwin-arm64/bin/node'),'-e',${JSON.stringify(customerSourceLeaseLauncher)},String(d.sourceLeaseDeadline),path.join(workspace,'packages/desktop-app/scripts/run-dev-electron.js')]))throw Error();
 const state=cp.execFileSync('/bin/launchctl',['print',target],{encoding:'utf8',maxBuffer:65536}),pid=state.match(/^\s*pid\s*=\s*([0-9]+)\s*$/m)?.[1];if(!pid)throw Error();
 const occurrence=cp.execFileSync('/bin/ps',['-p',pid,'-o','lstart=,ppid=,uid=,comm='],{encoding:'utf8',maxBuffer:4096}).trim();
 if(d.stop){if(d.pid!==undefined&&(d.pid!==pid||d.occurrence!==occurrence))throw Error();cp.execFileSync('/bin/launchctl',['bootout',target],{stdio:'ignore'});
  for(let n=0;n<120;n++){const child=cp.spawnSync('/bin/ps',['-p',pid,'-o','lstart=,ppid=,uid=,comm='],{encoding:'utf8',maxBuffer:4096});const listeners=cp.spawnSync('/usr/sbin/lsof',['-nP','-iTCP:49117-49121','-iTCP:49281','-sTCP:LISTEN','-Fp'],{encoding:'utf8',maxBuffer:16384});if(child.status===1&&!child.stdout.trim()&&listeners.status===1&&!listeners.stdout.trim()&&!listeners.stderr.trim()){process.stdout.write('closed');return;}await new Promise(r=>setTimeout(r,250));}throw Error();
 }process.stdout.write(JSON.stringify({pid,occurrence}));
}catch{process.exitCode=1}});`;

/** CLI arguments identify a local development request, never a remote authority.
 * Native host, signed engine, held disk, original records and guest SSH identity
 * are independently verified before any source build or guest mutation. */
export async function existingMacStoreSourceDevelopment(requestFile: string, mode: 'inspect' | 'run'|'run-host', caller: AbortSignal,requestClose:()=>void=()=>{},diagnostics=new SourceDevelopmentDiagnostics()) {
  diagnostics.at('request');
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || process.getuid?.() !== 501 || process.env.NODE_ENV !== 'development' || !['inspect','run','run-host'].includes(mode)) throw unavailable();
  const requestBytes=read(requestFile,8192);let request:Request;try{request=parseFactoryJson(requestBytes.toString('utf8')) as Request}finally{requestBytes.fill(0)}validateCustomerMacFactorySourceValue(request,requestSchema);
  if (isIP(request.guestIp) !== 4) throw unavailable();
  diagnostics.at('native-admission');
  const sourceLeaseDeadline=Date.now()+request.leaseMinutes*60000;
  const signal=AbortSignal.any([caller,AbortSignal.timeout(request.leaseMinutes*60000)]);
  const base = path.join(os.homedir(),'Library/Containers/ai.aglit.desktop.store/Data/Library/Application Support/Aglit Customer Host');
  // Select the original namespace; never move records or rebind their owner.
  const profile = request.profile==='base'?base:path.join(base,'Development Profiles',request.developmentProfileId), vm = path.join(base,'store-native-vms',request.nativeVmId);
  directory(profile); directory(vm); directory(path.join(profile,'controller-setup-v1'));
  const recordFile = path.join(profile,'controller-setup-v1/customer-mac-store-guest-v1.json');
  const records = json(recordFile), record = records.current;
  validateCustomerMacFactorySourceValue(record,{...recordSchema,properties:{...recordSchema.properties,bootstrapReceipt:{anyOf:[vendorSchema.$defs.receipt,{const:null}]}}});
  if (record.state !== 'enrolled' || record.nativeVmId !== request.nativeVmId || record.vmId !== 'aglit-'+request.nativeVmId || record.owner.uid !== 501 || record.configurationSha256 !== request.configurationSha256 || record.bootstrapReceipt.actualGuestUuid !== request.guestUuid) throw unavailable();
  const configFile=path.join(vm,'configuration.json'),identity=path.join(vm,'identity'),knownHosts=path.join(vm,'known_hosts');
  const originalRecord=JSON.stringify(record),files=[configFile,identity,knownHosts],expected=[request.configurationSha256,record.identitySha256,record.knownHostsSha256];
  const checks=()=>files.forEach((file,i)=>{const b=read(file,16384);try{if(hash(b)!==expected[i])throw unavailable()}finally{b.fill(0)}});checks();
  const registry=native('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice']);
  if (registry.match(/"IOPlatformUUID"\s*=\s*"([A-F0-9-]{36})"/)?.[1] !== request.physicalHostUuid || customerPhysicalHostBinding(registry,profile) !== record.owner.hostBinding) throw unavailable();
  const engine=native('/bin/ps',['-p',String(request.enginePid),'-o','comm=']).trim();
  if(path.basename(engine)!=='store-vm-engine'||fs.realpathSync(engine)!==engine)throw unavailable();
  native('/usr/bin/codesign',['--verify','--strict','-R','=anchor apple generic and identifier "ai.aglit.desktop.store.vm-engine" and certificate leaf[subject.OU] = "JXF6MR68Q8" and certificate leaf[field.1.2.840.113635.100.6.1.2] exists',engine]);
  if(native('/bin/ps',['-p',String(request.enginePid),'-o','uid=']).trim()!=='501')throw unavailable();
  const occurrence=native('/bin/ps',['-p',String(request.enginePid),'-o','lstart=,ppid=,uid=,comm=']).trim();
  const assertLive=async()=>{signal.throwIfAborted();checks();if(JSON.stringify(json(recordFile).current)!==originalRecord||native('/bin/ps',['-p',String(request.enginePid),'-o','lstart=,ppid=,uid=,comm=']).trim()!==occurrence||native('/usr/sbin/lsof',['-nP','-t','-a','-p',String(request.enginePid),'--',path.join(vm,'disk.img')]).trim()!==String(request.enginePid))throw unavailable()};
  await assertLive();
  const ssh=['-F','/dev/null',...customerGuestSshOptions({vmId:record.vmId,sshUser:'admin',sshIdentityFile:identity,sshKnownHostsFile:knownHosts,guestApiPort:49117})];
  const destination='admin@'+request.guestIp;
  const rpc=(command:string,input?:Buffer,cleanup=false)=>new Promise<string>(async(resolve,reject)=>{
    try{if(!cleanup)await assertLive()}catch{reject(unavailable());return}
    const child=spawn('/usr/bin/ssh',[...ssh,destination,command],{stdio:['pipe','pipe','pipe']});let output='',failed=false,kill:NodeJS.Timeout|undefined;
    let diagnosticLine='',discardLine=false,diagnosticRecords=0;
    child.stderr.on('data',bytes=>{for(const character of bytes.toString()){
      if(character==='\n'){if(!discardLine&&diagnosticRecords<64){if(diagnosticLine.startsWith('{"kind":"aglit-development-')){diagnosticRecords++;diagnostics.guest(diagnosticLine);}const errorClass=diagnosticLine.match(/^(Error|TypeError|RangeError|ReferenceError|SyntaxError)(?: \[[A-Z_]+\])?:/)?.[1];if(errorClass){diagnosticRecords++;console.info(JSON.stringify({kind:'aglit-development-guest-error-class-v1',errorClass}));}}diagnosticLine='';discardLine=false;}
      else if(!discardLine){diagnosticLine+=character;if(diagnosticLine.length>512){diagnosticLine='';discardLine=true;}}
    }});
    const abort=()=>{failed=true;child.kill('SIGTERM');kill??=setTimeout(()=>child.kill('SIGKILL'),2000)};
    if(!cleanup){signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort()}
    const timeout=setTimeout(abort,cleanup?45000:Math.max(30000,request.leaseMinutes*60000));
    child.stdout.on('data',b=>{output+=b.toString();if(output.length>65536)abort()});child.stdin.on('error',abort);child.on('error',abort);
    child.once('close',(code,exitSignal)=>{clearTimeout(timeout);if(kill)clearTimeout(kill);signal.removeEventListener('abort',abort);if(failed||code!==0){console.info(JSON.stringify({kind:'aglit-development-guest-rpc-exit-v1',code,signal:exitSignal,aborted:failed}));reject(unavailable());}else resolve(output)});child.stdin.end(input);
  });
  const publicNode='"$HOME/Library/Application Support/Aglit Customer Guest/Aglit AI.app/Contents/Resources/app.asar.unpacked/dist-electron/runtime/node"';
  const binding={installationId:record.owner.installationId,hostBinding:record.owner.hostBinding,vmId:record.vmId,enrollmentRevision:request.enrollmentRevision,guestUuid:request.guestUuid,accountId:request.accountId,model:request.model};
  diagnostics.at('guest-inspection');
  const inspection=JSON.parse(await rpc(publicNode+' -e '+shellQuote(inspectGuest),Buffer.from(JSON.stringify({...binding,requireIdle:mode==='run'}))));
  if(inspection.kind!=='aglit-existing-mas-source-inspection-v1')throw unavailable();
  if(mode==='inspect')return {kind:'aglit-existing-mas-source-ready-v1',publicRuntimeIdle:inspection.publicRuntimeIdle,vmId:record.vmId,requiresSourceDependencyClosure:true};
  if(mode==='run-host'&&!inspection.publicRuntimeIdle){
    diagnostics.at('public-runtime-stop');
    // Normal runtime-only cleanup, after the original native VM/guest/owner and
    // completed selection/receipt admission. Never use Host Stop or terminate
    // the VZ engine: those actions save the whole mini computer.
    await rpc('/bin/sh -c '+shellQuote(customerGuestStopCommand(record.vmId)));
    const deadline=Date.now()+30000;let idle=false;
    do{try{const result=JSON.parse(await rpc(publicNode+' -e '+shellQuote(inspectGuest),Buffer.from(JSON.stringify({...binding,requireIdle:true}))));idle=result.kind==='aglit-existing-mas-source-inspection-v1'&&result.publicRuntimeIdle===true;}catch{await assertLive();}if(!idle)await new Promise(resolve=>setTimeout(resolve,250));}while(!idle&&Date.now()<deadline);
    if(!idle)throw unavailable();
  }
  // Only official development tooling is prepared. Existing native enrollment,
  // vendor apps, public baseline, provider credentials and receipts stay intact.
  diagnostics.at('node-preparation');
  if(await rpc('/bin/sh -c '+shellQuote(customerDevelopmentNodePreparation))!=='ready')throw unavailable();
  diagnostics.at('source-packet');
  const packet=await captureDevelopmentSource(signal),node='"$HOME/Library/Application Support/Aglit Host Development/runtime/node-v25.6.0-darwin-arm64/bin/node"';
  const sourceLeaseId=randomUUID();
  let runtime:Awaited<ReturnType<typeof startDevelopmentSourceRuntime>>|undefined,held:{pid:string;occurrence:string}|undefined;
  let host:Awaited<ReturnType<typeof openExistingMacStoreSourceHost>>|undefined;
  try{
    runtime=await startDevelopmentSourceRuntime({packet,rpc,node,ssh,destination,signal,assertLive,diagnostics,owner:record.owner,vmId:record.vmId,revision:request.enrollmentRevision,sourceLeaseId,sourceLeaseDeadline,provider:'codex',accountId:request.accountId,browserAccountId:request.accountId,model:request.model});
    diagnostics.at('source-launcher');
    held=JSON.parse(await rpc(node+' -e '+shellQuote(launcher),Buffer.from(JSON.stringify({vmId:record.vmId,compiledRuntime:packet.compiledRuntime,sourceLeaseId,sourceLeaseDeadline}))));
    if(mode==='run-host'){diagnostics.at('host-window');host=await openExistingMacStoreSourceHost({root:path.resolve(__dirname,'../../..'),leaseId:sourceLeaseId,
      options:{vmId:record.vmId,sshUser:'admin',sshIdentityFile:identity,sshKnownHostsFile:knownHosts,guestApiPort:49117},
      guestIp:request.guestIp,signal,assertLive,sourceUiOrigin:runtime.sourceUiOrigin,requestClose});}
    diagnostics.at('lease');
    console.info(JSON.stringify({kind:'aglit-existing-mas-source-running-v1',vmId:record.vmId,source:packet.sourceManifest.baseCommit,sourceUiOrigin:runtime.sourceUiOrigin()?.origin,leaseMinutes:request.leaseMinutes}));
    await new Promise<void>(resolve=>{const done=()=>{clearTimeout(timer);signal.removeEventListener('abort',done);process.stdin.removeListener('end',done);resolve()};const timer=setTimeout(done,request.leaseMinutes*60000);signal.addEventListener('abort',done,{once:true});process.stdin.once('end',done);process.stdin.resume();if(signal.aborted)done()});
  }catch(error){diagnostics.failed();throw error;}finally{
    diagnostics.at('cleanup');
    // Close exactly the source services and the launcher occurrence this call
    // positively observed. No generic process-name kill or public app mutation.
    let serviceFailure=false;try{await host?.close()}catch{serviceFailure=true}try{await runtime?.close()}catch{serviceFailure=true}
    // The private source lease binds cleanup even if startup failed after launch.
    if(await rpc(node+' -e '+shellQuote(launcher),Buffer.from(JSON.stringify({vmId:record.vmId,compiledRuntime:packet.compiledRuntime,sourceLeaseId,sourceLeaseDeadline,...held,stop:true})),true)!=='closed'||serviceFailure)throw unavailable();
  }
  return {kind:'aglit-existing-mas-source-closed-v1',vmId:record.vmId};
}
