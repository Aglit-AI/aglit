/// <reference path="./customer-python-source.d.ts" />
import customerGuestPermissionProgram from '../../../scripts/deploy/managed-macos-tcc.py';
import customerGuestVendorPolicyProgram from '../../../scripts/deploy/managed-macos-customer-vendor-policy.py';
import customerGuestCliPermissionProgram from '../../../scripts/deploy/managed-macos-customer-cli-permissions.py';
import { customerGuestBrowserBootstrapSource } from './customer-guest-browser-bootstrap';
import { spawn } from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import { isIP } from 'node:net';
import { gzipSync } from 'node:zlib';
import type { NativeCustomerGuestEnrollment } from '../electron/customer-mac-guest-authority';
import { customerGuestSshOptions, runCustomerGuestCommand, shellQuote } from './customer-mac-guest-provisioning';
import { validateLocalMacGuestOptions } from '../electron/local-mac-guest';
import {admittedCustomerGuestBaseline} from '../electron/customer-development-guest-baseline';
import {parseCustomerCliBootstrap} from '../../host-setup-shared/src/contracts/customer-cli-bootstrap.cjs';
import macHostTransport from '../../host-setup-shared/src/contracts/customer-mac-host-transport.json';
import { customerMacCodexRelease, customerNativePublicAssetsSource } from '../../host-setup-shared/src/contracts/customer-native-public-assets';
import {customerMacVendorZipInspection} from './customer-mac-vendor-zip';
import { blackHoleGuestInstallCommand, type GuestBlackHoleReceipt } from '../../host-setup-shared/src/contracts/guest-blackhole-installer.cjs';

export interface CustomerGuestNativeInstalledReceipt {
  state: 'installed';
  chrome: { version: string; installedByBootstrap: boolean };
  codex: { version: string; installedByBootstrap: boolean };
  microphoneCable: GuestBlackHoleReceipt;
  runtimeHandoff: 'unverified';
  guidedSteps: readonly string[];
}

// Fixed vendor installation program executed only inside the enrolled fresh VM.
// Public URLs match the official Codex CLI installer and shared Chrome bootstrap.
function nativeBootstrapProgram(permissions: boolean, cliPermissions = false) { return customerNativePublicAssetsSource + customerGuestBrowserBootstrapSource + String.raw`
const fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process'),crypto=require('crypto');
const run=(exe,args,input)=>{const r=cp.spawnSync(exe,args,{input,encoding:'utf8',maxBuffer:1024*1024,timeout:exe==='/usr/sbin/system_profiler'?15000:undefined,env:{HOME:os.homedir(),PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}});if(r.error||r.status!==0){const error=Error('Native prerequisite command failed');error.nativeCommand=path.basename(exe);error.nativeStatus=r.status;error.timedOut=r.error?.code==='ETIMEDOUT';if(installPhase==='vendor-policy')for(const line of String(r.stderr??'').slice(0,4096).split('\n'))try{const failure=JSON.parse(line);if(Object.keys(failure).sort().join(',')==='controls,kind,nativeErrorCode,phase'&&failure.kind==='aglit-customer-vendor-policy-failed-v1'&&['preflight','enrollment','sudo','native-read','native-authorize','native-set','readback','ax-permission','ax-layout','ax-needs-auth','ax-restore','ax-context','ax-runtime','ax-image','ax-signature','ax-responsibility','ax-db-read','ax-db-write','ax-grant-check','ax-trust','ax-open','ax-pane-pending','ax-scroll','ax-select','ax-action-uncertain','ax-selection-pending','ax-auth-observe','ax-auth-credential','ax-auth-submit','ax-auth-account-mismatch','ax-auth-preferences','ax-auth-format','ax-auth-directory','ax-auth-keychain-metadata','ax-auth-keychain','ax-auth-enrollment'].includes(failure.phase)&&(failure.nativeErrorCode===null||Number.isSafeInteger(failure.nativeErrorCode))&&Array.isArray(failure.controls)&&failure.controls.length<=8&&failure.controls.every(row=>row&&Object.keys(row).sort().join(',')==='label,role,value'&&Object.values(row).every(v=>typeof v==='string'&&v.length<=120&&!/[\x00-\x1f]/.test(v)))){error.vendorPolicyPhase=failure.phase;error.vendorPolicyErrorCode=failure.nativeErrorCode;error.vendorPolicyControls=failure.controls}}catch{}throw error}return r.stdout.trim()};
let stage,mounted,installPhase='admission',installStep='admission';
const progress=phase=>{installPhase=phase;process.stderr.write(JSON.stringify({kind:'aglit-guest-prerequisite-progress-v1',phase})+'\n')};
const cleanup=()=>{if(mounted){try{run('/usr/bin/hdiutil',['detach',mounted,'-quiet'])}catch{}mounted=undefined}if(stage){fs.rmSync(stage,{recursive:true,force:true});stage=undefined}};
process.on('SIGHUP',()=>{cleanup();process.exit(1)});process.on('SIGTERM',()=>{cleanup();process.exit(1)});
let input='';process.stdin.on('data',b=>{input+=b;if(input.length>4096)process.exit(1)});
process.stdin.on('end',()=>{try{
 if(!/^VirtualMac/.test(run('/usr/sbin/sysctl',['-n','hw.model']))||run('/usr/bin/uname',['-m'])!=='arm64')throw Error('Fresh Apple Silicon VM required');
 const uid=process.getuid();const root=path.join(os.homedir(),'Library/Application Support/Aglit Customer Guest');
 const st=fs.lstatSync(root);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==uid||(st.mode&63))throw Error('Private guest installation required');
 const profile=path.join(root,'profile'),pst=fs.lstatSync(profile);if(!pst.isDirectory()||pst.isSymbolicLink()||pst.uid!==uid||(pst.mode&63)||fs.realpathSync(profile)!==profile)throw Error('Private enrolled guest profile required');
 const request=JSON.parse(input);if(!request||typeof request!=='object'||Array.isArray(request))throw Error('Native guest enrollment required');
 const {nativeBaseline,cliTransportSha256,...expected}=request;
 if(cliTransportSha256!==undefined&&(nativeBaseline!==undefined||typeof cliTransportSha256!=='string'||!/^[a-f0-9]{64}$/.test(cliTransportSha256)))throw Error('Closed CLI transport launcher required');
 ${permissions ? `if(!nativeBaseline)throw Error('Reviewed packaged guest baseline required');` : ''}
 if(nativeBaseline!==undefined){
  if(!nativeBaseline||typeof nativeBaseline!=='object'||Array.isArray(nativeBaseline))throw Error('Closed packaged guest baseline required');
  const legacy=Object.hasOwn(nativeBaseline,'runtimeReleaseKeyId');
  const keys='baselineFingerprint,bundleId,publisherTeamId,sourceCommit,version'+(legacy?',runtimeReleaseFeedUrl,runtimeReleaseKeyId':'');
  if(Object.values(nativeBaseline).some(value=>typeof value!=='string'||value.length<1||value.length>512)||Object.keys(nativeBaseline).sort().join(',')!==keys.split(',').sort().join(',')||nativeBaseline.bundleId!=='ai.aglit.desktop'||nativeBaseline.publisherTeamId!=='8DVJD3J343'||!/^[a-f0-9]{40}$/.test(nativeBaseline.sourceCommit)||!/^[a-f0-9]{64}$/.test(nativeBaseline.baselineFingerprint)||!/^\d+\.\d+\.\d+$/.test(nativeBaseline.version)||legacy&&(!/^[a-f0-9]{64}$/.test(nativeBaseline.runtimeReleaseKeyId)||!/^https:\/\/github\.com\/[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+\.git#runtime-production\/darwin\/arm64\/[A-Za-z0-9_-]+$/.test(nativeBaseline.runtimeReleaseFeedUrl)))throw Error('Closed packaged guest baseline required');
 }
 if(!expected||Object.keys(expected).sort().join(',')!=='enrollmentRevision,hostBinding,installationId,kind,vmId'||expected.kind!=='customer-local-guest-owner-v1')throw Error('Native guest enrollment required');
 const ownerFile=path.join(profile,'native-local-owner.json');
 const readOwner=()=>{const fd=fs.openSync(ownerFile,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const st=fs.fstatSync(fd);if(!st.isFile()||st.uid!==uid||st.nlink!==1||(st.mode&511)!==384||st.size<1||st.size>4096)throw Error('Private native enrollment required');const value=fs.readFileSync(fd,'utf8'),after=fs.fstatSync(fd),current=fs.lstatSync(ownerFile);if(after.size!==st.size||after.mtimeMs!==st.mtimeMs||after.ctimeMs!==st.ctimeMs||current.dev!==st.dev||current.ino!==st.ino)throw Error('Native guest enrollment changed');return JSON.parse(value);}finally{fs.closeSync(fd)}};
 const owner=readOwner();
 if(Object.keys(owner).sort().join(',')!=='enrollmentRevision,guestUid,hostBinding,installationId,kind,vmId'||owner.guestUid!==uid||Object.entries(expected).some(([key,value])=>owner[key]!==value))throw Error('Native guest enrollment changed');
 stage=fs.mkdtempSync(path.join(root,'native-install-'));fs.chmodSync(stage,448);
 const applications=path.join(os.homedir(),'Applications');if(!fs.existsSync(applications))fs.mkdirSync(applications,{mode:448});
 const ast=fs.lstatSync(applications);if(!ast.isDirectory()||ast.isSymbolicLink()||ast.uid!==uid||fs.realpathSync(applications)!==applications)throw Error('Guest Applications ownership invalid');
 const verify=(app,id,team)=>{
  if(fs.lstatSync(app).isSymbolicLink())throw Error('Vendor app cannot be a symbolic link');
  run('/usr/bin/codesign',['--verify','--deep','--strict','-R','=identifier "'+id+'" and anchor apple generic and certificate leaf[subject.OU] = "'+team+'"',app]);
  run('/usr/sbin/spctl',['--assess','--type','execute',app]);
  const version=run('/usr/libexec/PlistBuddy',['-c','Print :CFBundleShortVersionString',path.join(app,'Contents/Info.plist')]);
  if(!version||version.length>128||/[\x00-\x1f]/.test(version))throw Error('Invalid vendor version');return version;
 };
 const vendorUpdateRequired=()=>{const error=new Error('Reviewed official vendor installer required');error.code='AGLIT_VENDOR_UPDATE_REQUIRED';throw error};
 const install=(names,id,team,url,maxBytes,downloadSha256,downloadVersion,archiveKind='dmg')=>{
  for(const name of names)for(const dir of ['/Applications',applications]){const app=path.join(dir,name);if(fs.existsSync(app))return{app,version:verify(app,id,team),installedByBootstrap:false};}
  const dmg=path.join(stage,'vendor.dmg');
  run('/usr/bin/curl',['--disable','--fail','--silent','--show-error','--proto','=https','--max-redirs','0','--max-filesize',String(maxBytes),'--output',dmg,url]);
  const size=fs.statSync(dmg).size;if(size<1||size>maxBytes)throw Error('Vendor download size invalid');
  const fd=fs.openSync(dmg,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{
  const admitted=fs.fstatSync(fd);if(!admitted.isFile()||admitted.uid!==uid||admitted.nlink!==1||admitted.size!==size)throw Error('Private vendor download required');
  const digest=()=>{const before=fs.fstatSync(fd),hash=crypto.createHash('sha256'),buffer=Buffer.alloc(1024*1024);let offset=0;
   while(offset<size){const count=fs.readSync(fd,buffer,0,Math.min(buffer.length,size-offset),offset);if(!count)throw Error('Vendor download changed');hash.update(buffer.subarray(0,count));offset+=count;}
   const after=fs.fstatSync(fd);if(after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs)throw Error('Vendor download changed');return hash.digest('hex');};
  const downloadedDigest=digest();if(downloadSha256&&downloadedDigest!==downloadSha256)vendorUpdateRequired();
  // DiskImageMounter adds com.apple.diskimages.recentcksum on first attach,
  // changing ctime without changing installer bytes. Retain held inode/owner,
  // size and mtime admission and compare the entire held file's SHA-256.
  const stableDownload=()=>{const st=fs.fstatSync(fd),named=fs.lstatSync(dmg);if(st.size!==admitted.size||st.mtimeMs!==admitted.mtimeMs||st.uid!==admitted.uid||st.nlink!==1||named.dev!==st.dev||named.ino!==st.ino||digest()!==downloadedDigest)throw Error('Vendor download changed');};
  stableDownload();
  const extracted=path.join(stage,'verified-app');fs.mkdirSync(extracted,{mode:448});
  let name,source;
  if(archiveKind==='zip'){
   if(!downloadSha256||!downloadVersion)throw Error('Reviewed official vendor installer required');
   const receipt=JSON.parse(run('/usr/bin/python3',['-I','-c',${JSON.stringify(customerMacVendorZipInspection)},dmg,extracted,downloadSha256]));
   if(!receipt||Object.keys(receipt).sort().join(',')!=='app,entries,expandedBytes,links'||!names.includes(receipt.app)||!Array.isArray(receipt.links))throw Error('Reviewed official vendor installer required');
   stableDownload();run('/usr/bin/ditto',['-x','-k',dmg,extracted]);stableDownload();
   name=receipt.app;source=path.join(extracted,name);
   const roots=fs.readdirSync(extracted);if(roots.length!==1||roots[0]!==name||fs.lstatSync(source).isSymbolicLink())throw Error('Reviewed official vendor installer required');
   for(const relative of receipt.links){const link=path.join(extracted,relative);if(!fs.lstatSync(link).isSymbolicLink()||!fs.realpathSync(link).startsWith(source+path.sep))throw Error('Reviewed official vendor installer required');}
  }else if(archiveKind==='dmg'){
   mounted=fs.mkdtempSync(path.join(stage,'mounted-'));fs.chmodSync(mounted,448);run('/usr/bin/hdiutil',['attach',dmg,'-readonly','-nobrowse','-mountpoint',mounted]);
   name=names.find(n=>fs.existsSync(path.join(mounted,n)));if(!name)throw Error('Official installer app missing');
   source=path.join(extracted,name);run('/usr/bin/ditto',[path.join(mounted,name),source]);
  }else throw Error('Reviewed official vendor installer required');
  // Normalize Finder/resource-fork metadata only on a private staged copy,
  // preserving quarantine and signatures before the unchanged native admission.
  for(const attribute of ['com.apple.FinderInfo','com.apple.ResourceFork'])run('/usr/bin/xattr',['-dr',attribute,source]);
  const sourceVersion=verify(source,id,team);if(downloadVersion&&sourceVersion!==downloadVersion)vendorUpdateRequired();stableDownload();
  const destination=path.join(applications,name);if(fs.existsSync(destination))throw Error('Vendor destination appeared during installation');
  run('/usr/bin/ditto',[source,destination]);
  const version=verify(destination,id,team);
  if(downloadVersion&&version!==downloadVersion)vendorUpdateRequired();stableDownload();
  if(mounted){run('/usr/bin/hdiutil',['detach',mounted,'-quiet']);mounted=undefined;}fs.unlinkSync(dmg);
  fs.rmSync(path.dirname(source),{recursive:true,force:true});
  return{app:destination,version,installedByBootstrap:true};
  }finally{fs.closeSync(fd)}
 };
 // A small guest is saturated for minutes after its first boots (load above 20 on two CPUs was
 // observed), and the System Settings automation below then fails. Give it up to five minutes to settle.
 {const settle=Date.now()+300000,idle=new Int32Array(new SharedArrayBuffer(4));while(os.loadavg()[0]>os.cpus().length*2&&Date.now()<settle)Atomics.wait(idle,0,0,5000);}
 progress('vendor-policy');installStep='vendor-policy';
 const managedPermissions=path.join(stage,'managed-permissions.py');fs.writeFileSync(managedPermissions,${JSON.stringify(customerGuestPermissionProgram)},{flag:'wx',mode:384});
 const vendorPolicy=path.join(stage,'vendor-policy.py');fs.writeFileSync(vendorPolicy,${JSON.stringify(customerGuestVendorPolicyProgram)},{flag:'wx',mode:384});
 const policy=JSON.parse(run('/usr/bin/python3',[vendorPolicy],JSON.stringify({...expected,...(nativeBaseline===undefined?{}:{nativeBaseline}),...(cliTransportSha256===undefined?{}:{cliTransportSha256})})));
 if(Object.keys(policy).sort().join(',')==='kind,state'&&policy.kind==='aglit-customer-vendor-policy-resume-v1'&&policy.state==='restart-required'){const error=Error('Guest setup login requires restart');error.code='AGLIT_GUEST_LOGIN_RESTART_REQUIRED';throw error;}
 if(policy.kind!=='aglit-customer-vendor-policy-v1'||policy.assessmentsEnabled!==true||policy.identifiedDevelopersEnabled!==true||policy.notarizedDevelopersEnabled!==true)throw Error('Guest vendor policy unavailable');
 progress('chrome');installStep='chrome';
 const chrome=install(['Google Chrome.app'],'com.google.Chrome','EQHXZ8M8AV','https://dl.google.com/chrome/mac/universal/stable/GGRO/googlechrome.dmg',512*1024*1024);
 // A versioned official asset keeps shipped setup independent of latest-release changes.
 // Different bytes still require review before extraction/copying.
 progress('codex');installStep='codex';
 const codex=install(['Codex.app','ChatGPT.app'],'com.openai.codex','2DC432GLL2',${JSON.stringify(customerMacCodexRelease.url)},2*1024*1024*1024,
  ${JSON.stringify(customerMacCodexRelease.sha256)},${JSON.stringify(customerMacCodexRelease.version)},${JSON.stringify(customerMacCodexRelease.archiveKind)});
 progress('computer-tools');installStep='helper-signature';
 const helper=path.join(codex.app,'Contents/Resources/cua_node/lib/node_modules/@oai/sky/Codex Computer Use.app');
 if(!fs.existsSync(helper))throw Error('Installed OpenAI app lacks the expected native computer helper');
 run('/usr/bin/codesign',['--verify','--deep','--strict','-R','=identifier "com.openai.sky.CUAService" and anchor apple generic and certificate leaf[subject.OU] = "2DC432GLL2"',helper]);
 installStep='public-assets';prepareCustomerNativePublicAssets({profile,resources:path.join(codex.app,'Contents/Resources'),vendorVersion:codex.version});
 // Both setup paths prepare Chrome policy after the original first-login
 // assistant has settled; checking forced preferences before login can fail.
 ${permissions ? `installStep='permission-grants';const permissions=path.join(stage,'permissions.py');fs.writeFileSync(permissions,${JSON.stringify(customerGuestPermissionProgram)},{flag:'wx',mode:384});run('/usr/bin/python3',[permissions,'--customer-guest-bootstrap']);
 // This program already runs beneath the original installed signed Node. Reuse
 // its existing AX custody only during setup; never add this to capture watches.
 installStep='first-login';const firstLogin=JSON.parse(run('/usr/bin/python3',[permissions,'--settle-customer-first-login-only']));
 if(firstLogin.success!==true||![0,1].includes(firstLogin.settledFirstLoginAssistants))throw Error('Native first-login setup unavailable');
 installStep='browser-policy';if(prepareCustomerGuestBrowser(chrome.app).launch!=='requested')throw Error('Native first-login setup unavailable');
 // Initial setup resolves only exact existing native capture consent.
 // Completed resume never enters this program.
 installStep='capture-consent';const captureConsent=JSON.parse(run('/usr/bin/python3',[permissions,'--resolve-customer-capture-prompts-only']));
 if(captureConsent.success!==true||!Number.isSafeInteger(captureConsent.allowedCaptureDialogs)||captureConsent.allowedCaptureDialogs<0)throw Error('Native capture consent unavailable');` : ''}
 ${cliPermissions ? `// A CLI-installed guest has no Desktop baseline. Grant its installed, publisher-signed runtime here;
 // the runtime's own Screen Control flow reports readiness.
 if(cliTransportSha256===undefined)throw Error('Closed CLI transport launcher required');
 installStep='permission-grants';const cliPermissions=path.join(stage,'cli-permissions.py');fs.writeFileSync(cliPermissions,${JSON.stringify(customerGuestCliPermissionProgram)},{flag:'wx',mode:384});
 const cliGrant=JSON.parse(run('/usr/bin/python3',['-I',cliPermissions]));if(cliGrant.success!==true)throw Error('Native capture consent unavailable');
 installStep='browser-policy';if(prepareCustomerGuestBrowser(chrome.app).launch!=='requested')throw Error('Native first-login setup unavailable');` : ''}
 const current=readOwner();if(JSON.stringify(current)!==JSON.stringify(owner))throw Error('Native guest enrollment changed');
 progress('microphone');installStep='microphone';
 const microphoneCable=JSON.parse(run('/bin/sh',['-c',${JSON.stringify(blackHoleGuestInstallCommand('interactive'))}]));
 if(microphoneCable.state==='awaiting-administrator'){const error=Error('Guest microphone installer needs approval');error.code='AGLIT_GUEST_MICROPHONE_APPROVAL_REQUIRED';throw error;}
 // An installed HAL bundle is not an active recording/playback endpoint. A
 // fresh driver may need one normal guest restart before CoreAudio sees it.
 const audio=JSON.parse(run('/usr/sbin/system_profiler',['SPAudioDataType','-json','-detailLevel','mini','-timeout','10']));
 const devices=Array.isArray(audio.SPAudioDataType)?audio.SPAudioDataType.flatMap(group=>Array.isArray(group?._items)?group._items:[]):[];
 const cables=devices.filter(device=>device?._name==='BlackHole 2ch'&&device.coreaudio_device_transport==='coreaudio_device_type_virtual'&&device.coreaudio_device_input===2&&device.coreaudio_device_output===2);
 if(cables.length!==1){const error=Error('Guest microphone endpoints unavailable');error.code=microphoneCable.installedByBootstrap&&microphoneCable.restartRequired?'AGLIT_GUEST_MICROPHONE_RESTART_REQUIRED':'AGLIT_GUEST_MICROPHONE_UNAVAILABLE';throw error;}
 microphoneCable.restartRequired=false;
 // No account/profile/config transfer. CODEX_HOME handoff remains unverified.
 process.stdout.write(JSON.stringify({state:'installed',chrome:{version:chrome.version,installedByBootstrap:chrome.installedByBootstrap},codex:{version:codex.version,installedByBootstrap:codex.installedByBootstrap},microphoneCable}));
}catch(error){const reasons=['Vendor download changed','Invalid vendor version','Vendor destination appeared during installation','Reviewed official vendor installer required'];process.stderr.write(JSON.stringify({kind:'aglit-guest-prerequisite-failed-v1',phase:installPhase,step:installStep,command:error?.nativeCommand??null,status:error?.nativeStatus??null,timedOut:error?.timedOut===true,reason:reasons.includes(error?.message)?error.message:null,nativeCode:['ENOENT','EEXIST','EACCES','ENOSPC'].includes(error?.code)?error.code:null,browserPhase:error?.browserPhase??null,browserPolicyPhase:error?.browserPolicyPhase??null,browserPolicyReason:error?.browserPolicyReason??null,vendorPolicyPhase:error?.vendorPolicyPhase??null,vendorPolicyErrorCode:error?.vendorPolicyErrorCode??null,vendorPolicyControls:error?.vendorPolicyControls??[]})+'\n');if(error?.code==='AGLIT_VENDOR_UPDATE_REQUIRED')process.stdout.write('vendor-update-required');if(error?.code==='AGLIT_GUEST_LOGIN_RESTART_REQUIRED')process.stdout.write('guest-login-restart-required');if(error?.code==='AGLIT_GUEST_MICROPHONE_RESTART_REQUIRED')process.stdout.write('guest-microphone-restart-required');if(error?.code==='AGLIT_GUEST_MICROPHONE_APPROVAL_REQUIRED')process.stdout.write('guest-microphone-approval-required');if(error?.code==='AGLIT_GUEST_MICROPHONE_UNAVAILABLE')process.stdout.write('guest-microphone-unavailable');process.exitCode=1}finally{cleanup()}});
`; }
export const customerGuestNativeBootstrapProgram = nativeBootstrapProgram(true);
// Source setup installs and verifies its native helper before the same permission bootstrap.
export const customerGuestDevelopmentNativeBootstrapProgram = nativeBootstrapProgram(false);
// CLI-installed guests: vendor prerequisites plus direct grants for the installed runtime.
export const customerGuestCliNativeBootstrapProgram = nativeBootstrapProgram(false, true);

// OpenSSH bounds a command packet to 256 KiB. Keep reviewed public program bytes
// compressed in argv; the original private identity continues to arrive on stdin.
function compressedNativeBootstrap(program:string):string {
  const bytes=Buffer.from(program,'utf8');
  const compressed=gzipSync(bytes,{level:9}).toString('base64');
  return `eval(require('node:zlib').gunzipSync(Buffer.from('${compressed}','base64'),{maxOutputLength:${bytes.length}}).toString('utf8'))`;
}
export const customerGuestNativeBootstrapLaunchProgram=compressedNativeBootstrap(customerGuestNativeBootstrapProgram);
export const customerGuestDevelopmentNativeBootstrapLaunchProgram=compressedNativeBootstrap(customerGuestDevelopmentNativeBootstrapProgram);
export const customerGuestCliNativeBootstrapLaunchProgram=compressedNativeBootstrap(customerGuestCliNativeBootstrapProgram);

/** Installation receipt only. Native permission, plugin and actual tool admission are separate. */
async function bootstrapCustomerGuestNativeAttempt(deps: {
  enrollment: NativeCustomerGuestEnrollment; privateIp: string;
  assertLive(): Promise<void>; assertConsent(): Promise<void>; signal: AbortSignal;
  progress?(phase: 'vendor-policy' | 'chrome' | 'codex' | 'computer-tools' | 'microphone'): void;
}, recoveryAllowed: boolean, audioRecoveryAllowed = true): Promise<CustomerGuestNativeInstalledReceipt> {
  if (isIP(deps.privateIp) !== 4 || !/^(10\.|192\.168\.)/.test(deps.privateIp))
    throw new Error('Enrolled private VM address required');
  const options = validateLocalMacGuestOptions(deps.enrollment.options);
  const artifact = deps.enrollment.artifact;
  let nativeBaseline: Record<string, string> | undefined;
  let cliTransportSha256: string | undefined;
  let launch: string;
  if (artifact.cliBootstrap) {
    // CLI-artifact guests carry no packaged Desktop baseline. Admit only the
    // original CLI descriptor and run vendor prerequisites under the
    // digest-pinned Host transport Node the CLI bootstrap installed. The
    // Desktop-only permission stage (receipt, consent helper, baseline Node) is
    // skipped; the CLI program instead grants the installed signed runtime, its
    // Screen Control helper and the OpenAI app directly, which is all an
    // unattended guest needs for that runtime's own Screen Control flow.
    const descriptor = parseCustomerCliBootstrap(artifact.cliBootstrap);
    if (artifact.nativeBaseline || artifact.sha256 !== descriptor.archiveSha256)
      throw new Error('Original CLI artifact required');
    // The vendor-policy Accessibility step admits this exact pinned Node as
    // its launcher instead of the development-guest runtime.
    cliTransportSha256 = macHostTransport.node.sha256;
    const node = '"$HOME/Library/Application Support/Aglit Customer Guest/host-transport-v1/node"';
    launch = 'set -eu; test "$(/usr/bin/shasum -a 256 ' + node + ' | /usr/bin/cut -c1-64)" = ' + shellQuote(macHostTransport.node.sha256) +
      '; exec ' + node + ' -e ' + shellQuote(customerGuestCliNativeBootstrapLaunchProgram);
  } else {
    const baseline = admittedCustomerGuestBaseline(artifact.nativeBaseline);
    if (baseline.sha256 !== artifact.sha256 || baseline.publisherTeamId !== deps.enrollment.publisherTeamId)
      throw new Error('Original enrolled packaged guest baseline required');
    nativeBaseline = { sourceCommit: baseline.sourceCommit, version: baseline.version,
      publisherTeamId: baseline.publisherTeamId, bundleId: baseline.bundleId, baselineFingerprint: baseline.baselineFingerprint,
      ...(baseline.kind === 'aglit-customer-native-guest-baseline-v1' ? {
        runtimeReleaseKeyId: baseline.runtimeReleaseKeyId, runtimeReleaseFeedUrl: baseline.runtimeReleaseFeedUrl,
      } : {}) };
    const node = '"$HOME/Library/Application Support/Aglit Customer Guest/Aglit AI.app/Contents/Resources/app.asar.unpacked/dist-electron/runtime/node"';
    launch = node + ' -e ' + shellQuote(customerGuestNativeBootstrapLaunchProgram);
  }
  await deps.assertLive(); await deps.assertConsent(); await deps.assertLive();
  if (deps.signal.aborted) throw new Error('Guest native installation cancelled');
  let output: string;
  try { output = await new Promise<string>((resolve, reject) => {
    const child = spawn('/usr/bin/ssh', [...customerGuestSshOptions(options, 'bootstrap'),
      `${options.sshUser}@${deps.privateIp}`, launch],
      { stdio: ['pipe', 'pipe', 'pipe'], signal: deps.signal });
    let output = ''; let exceeded = false;
    child.stdout.on('data', bytes => { output += bytes; if (output.length > 4096) { exceeded = true; child.kill(); } });
    let diagnostics = '';
    let nativeFailure: Readonly<{phase:string;step:string;command:string|null;status:number|null;timedOut:boolean}> | undefined;
    child.stderr.on('data', bytes => {
      diagnostics += bytes;
      if (diagnostics.length > 4096) { diagnostics = ''; return; }
      let end: number;
      while ((end = diagnostics.indexOf('\n')) >= 0) {
        const line = diagnostics.slice(0, end); diagnostics = diagnostics.slice(end + 1);
        try { const event = JSON.parse(line);
          if (Object.keys(event).sort().join(',') === 'kind,phase' && event.kind === 'aglit-guest-prerequisite-progress-v1' &&
              ['vendor-policy','chrome','codex','computer-tools','microphone'].includes(event.phase)) deps.progress?.(event.phase);
          if (Object.keys(event).sort().join(',') === 'browserPhase,browserPolicyPhase,browserPolicyReason,command,kind,nativeCode,phase,reason,status,step,timedOut,vendorPolicyControls,vendorPolicyErrorCode,vendorPolicyPhase' &&
              event.kind === 'aglit-guest-prerequisite-failed-v1' &&
              ['admission','vendor-policy','chrome','codex','computer-tools','microphone'].includes(event.phase) &&
              ['admission','vendor-policy','chrome','codex','helper-signature','public-assets','permission-grants','first-login','browser-policy','capture-consent','microphone'].includes(event.step) &&
              (event.command === null || ['python3','bash','sh','codesign','spctl','curl','hdiutil','ditto','xattr','PlistBuddy','system_profiler'].includes(event.command)) &&
              (event.status === null || Number.isInteger(event.status) && event.status >= 0 && event.status <= 255) && typeof event.timedOut === 'boolean') {
            nativeFailure = Object.freeze({phase:event.phase,step:event.step,
              command:event.command,status:event.status,timedOut:event.timedOut});
            console.warn(JSON.stringify({kind:'aglit-customer-native-prerequisite-failure-v1',...nativeFailure}));
          }
        } catch { /* Vendor output and errors never cross into the product. */ }
      }
    });
    child.stdin.on('error', () => child.kill());
    child.once('error', () => { reject(new Error('Guest native installation transport unavailable')); });
    child.once('close', code => { if (code !== 0 || exceeded) reject(Object.assign(new Error(output==='guest-microphone-approval-required' ? 'Approve the BlackHole microphone installer inside your mini computer, then retry setup.' : output==='guest-microphone-unavailable' ? 'The BlackHole microphone cable is installed but its recording and playback endpoints are unavailable. Restart your mini computer, then retry setup.' : output==='guest-microphone-restart-required' ? 'Mini computer microphone setup requires restart' : output==='guest-login-restart-required' ? 'Mini computer setup login requires restart' : output==='vendor-update-required'
      ? 'The official AI app download changed. Update Aglit before continuing setup.'
      : 'Guest native prerequisite installation failed; review the VM vendor installer and retry'),{nativeFailure})); else resolve(output); });
    child.stdin.end(JSON.stringify({kind:'customer-local-guest-owner-v1',installationId:deps.enrollment.owner.installationId,
      hostBinding:deps.enrollment.owner.hostBinding,vmId:options.vmId,enrollmentRevision:deps.enrollment.revision,nativeBaseline,cliTransportSha256}));
  });
  } catch(error) {
    if(!(error instanceof Error))throw error;
    const audioRestart=error.message==='Mini computer microphone setup requires restart';
    if(!audioRestart&&error.message!=='Mini computer setup login requires restart')throw error;
    if(audioRestart?!audioRecoveryAllowed:!recoveryAllowed)throw Error(audioRestart
      ? 'The microphone cable is still unavailable after restarting your mini computer. Retry setup after checking its audio devices.'
      : 'Mini computer desktop is still locked after setup recovery');
    if(audioRestart)deps.progress?.('microphone');
    await deps.assertLive();await deps.assertConsent();
    const before=await observeSetupBoot(options,deps.privateIp,deps.signal);
    await runCustomerGuestCommand('/usr/bin/ssh',[...customerGuestSshOptions(options),`${options.sshUser}@${deps.privateIp}`,
      'sudo -n /sbin/shutdown -r now'],deps.assertLive,deps.signal,15000);
    // A two-CPU guest is saturated for minutes after a reboot (load above 60 was
    // observed), so both the wait and each probe need room.
    const deadline=performance.now()+420000;
    while(performance.now()<deadline){
      await delay(2000,undefined,{signal:deps.signal});await deps.assertLive();await deps.assertConsent();
      let after:string;try{after=await observeSetupBoot(options,deps.privateIp,deps.signal)}catch{deps.signal.throwIfAborted();continue}
      if(after!==before)return bootstrapCustomerGuestNativeAttempt(deps,audioRestart?recoveryAllowed:false,audioRestart?false:audioRecoveryAllowed);
    }
    throw Error(audioRestart?'Mini computer microphone setup restart did not complete':'Mini computer setup restart did not complete');
  }
  await deps.assertLive();
  return parseCustomerGuestNativeInstalledReceipt(output);
}

export function bootstrapCustomerGuestNative(deps:Parameters<typeof bootstrapCustomerGuestNativeAttempt>[0]):Promise<CustomerGuestNativeInstalledReceipt>{
  return bootstrapCustomerGuestNativeAttempt(deps,true);
}

async function observeSetupBoot(options:ReturnType<typeof validateLocalMacGuestOptions>,ip:string,signal:AbortSignal):Promise<string>{
  return new Promise((resolve,reject)=>{
    const child=spawn('/usr/bin/ssh',[...customerGuestSshOptions(options),`${options.sshUser}@${ip}`,
      '/usr/sbin/sysctl -n kern.boottime'],{stdio:['ignore','pipe','ignore'],signal});
    let output='';const timer=setTimeout(()=>child.kill('SIGKILL'),30000);
    child.stdout.on('data',bytes=>{output+=bytes;if(output.length>256)child.kill('SIGKILL')});
    child.once('error',error=>{clearTimeout(timer);reject(error)});
    child.once('close',code=>{clearTimeout(timer);const match=/^\{ sec = ([0-9]+), usec = [0-9]+ \}/.exec(output);
      code===0&&output.length<=256&&match?resolve(match[1]):reject(Error('Original mini computer boot unavailable'))});
  });
}

export function parseCustomerGuestNativeInstalledReceipt(output: string): CustomerGuestNativeInstalledReceipt {
  const result = JSON.parse(output);
  const vendor = (v: unknown): v is { version: string; installedByBootstrap: boolean } => {
    const p = v as { version: string; installedByBootstrap: boolean };
    return Boolean(p && Object.keys(p).sort().join(',') === 'installedByBootstrap,version' &&
      typeof p.version === 'string' && p.version.length > 0 && p.version.length <= 128 &&
      typeof p.installedByBootstrap === 'boolean');
  };
  const cable = result?.microphoneCable;
  if (!result || Object.keys(result).sort().join(',') !== 'chrome,codex,microphoneCable,state' || result.state !== 'installed' ||
      !vendor(result.chrome) || !vendor(result.codex) || !cable ||
      Object.keys(cable).sort().join(',') !== 'installedByBootstrap,restartRequired,state,version' ||
      !['installed', 'awaiting-administrator'].includes(cable.state) || typeof cable.version !== 'string' ||
      !/^[0-9.]{1,128}$/.test(cable.version) || typeof cable.installedByBootstrap !== 'boolean' ||
      typeof cable.restartRequired !== 'boolean') throw new Error('Invalid native prerequisite receipt');
  return { ...result, runtimeHandoff: 'unverified', guidedSteps: [
    ...(cable.state === 'awaiting-administrator' ? [
      'Finish the BlackHole 2ch installer inside your mini computer and approve its macOS administrator prompt.',
    ] : []),
    ...(cable.restartRequired ? [
      'Save your work, then restart your mini computer to activate its microphone cable.',
    ] : []),
  ] };
}
