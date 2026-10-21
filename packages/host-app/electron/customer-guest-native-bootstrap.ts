import { spawn } from 'node:child_process';
import { isIP } from 'node:net';
import type { NativeCustomerGuestEnrollment } from './customer-mac-guest-authority';
import { customerGuestSshOptions, shellQuote } from './customer-mac-guest-provisioning';
import { validateLocalMacGuestOptions } from './local-mac-guest';
import { customerMacCodexRelease, customerNativePublicAssetsSource } from '../../host-setup-shared/src/contracts/customer-native-public-assets';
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
const guestSource = customerNativePublicAssetsSource + String.raw`
const fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process'),crypto=require('crypto');
const run=(exe,args,timeout=60000)=>{const r=cp.spawnSync(exe,args,{encoding:'utf8',timeout,maxBuffer:1024*1024,env:{HOME:os.homedir(),PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}});if(r.error||r.status!==0)throw Error('Native prerequisite command failed: '+path.basename(exe));return r.stdout.trim()};
let stage,mounted;
const cleanup=()=>{if(mounted){try{run('/usr/bin/hdiutil',['detach',mounted,'-quiet'],30000)}catch{}mounted=undefined}if(stage){fs.rmSync(stage,{recursive:true,force:true});stage=undefined}};
process.on('SIGHUP',()=>{cleanup();process.exit(1)});process.on('SIGTERM',()=>{cleanup();process.exit(1)});
let input='';process.stdin.on('data',b=>{input+=b;if(input.length>4096)process.exit(1)});
process.stdin.on('end',()=>{try{
 if(!/^VirtualMac/.test(run('/usr/sbin/sysctl',['-n','hw.model']))||run('/usr/bin/uname',['-m'])!=='arm64')throw Error('Fresh Apple Silicon VM required');
 const uid=process.getuid();const root=path.join(os.homedir(),'Library/Application Support/Aglit Customer Guest');
 const st=fs.lstatSync(root);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==uid||(st.mode&63))throw Error('Private guest installation required');
 const profile=path.join(root,'profile'),pst=fs.lstatSync(profile);if(!pst.isDirectory()||pst.isSymbolicLink()||pst.uid!==uid||(pst.mode&63)||fs.realpathSync(profile)!==profile)throw Error('Private enrolled guest profile required');
 const expected=JSON.parse(input);if(!expected||Object.keys(expected).sort().join(',')!=='enrollmentRevision,hostBinding,installationId,kind,vmId'||expected.kind!=='customer-local-guest-owner-v1')throw Error('Native guest enrollment required');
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
 const install=(names,id,team,url,maxBytes,downloadSha256,downloadVersion)=>{
  for(const name of names)for(const dir of ['/Applications',applications]){const app=path.join(dir,name);if(fs.existsSync(app))return{app,version:verify(app,id,team),installedByBootstrap:false};}
  const dmg=path.join(stage,'vendor.dmg');
  run('/usr/bin/curl',['--disable','--fail','--silent','--show-error','--proto','=https','--max-redirs','0','--connect-timeout','20','--max-time','240','--max-filesize',String(maxBytes),'--output',dmg,url],250000);
  const size=fs.statSync(dmg).size;if(size<1||size>maxBytes)throw Error('Vendor download size invalid');
  const fd=fs.openSync(dmg,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{
  const admitted=fs.fstatSync(fd);if(!admitted.isFile()||admitted.uid!==uid||admitted.nlink!==1||admitted.size!==size)throw Error('Private vendor download required');
  if(downloadSha256){const hash=crypto.createHash('sha256'),buffer=Buffer.alloc(1024*1024);let offset=0;
   while(offset<size){const count=fs.readSync(fd,buffer,0,Math.min(buffer.length,size-offset),offset);if(!count)throw Error('Vendor download changed');hash.update(buffer.subarray(0,count));offset+=count;}
   if(hash.digest('hex')!==downloadSha256)vendorUpdateRequired();}
  const stableDownload=()=>{const st=fs.fstatSync(fd),named=fs.lstatSync(dmg);if(st.size!==admitted.size||st.mtimeMs!==admitted.mtimeMs||st.ctimeMs!==admitted.ctimeMs||named.dev!==st.dev||named.ino!==st.ino)throw Error('Vendor download changed');};
  stableDownload();
  mounted=fs.mkdtempSync(path.join(stage,'mounted-'));fs.chmodSync(mounted,448);run('/usr/bin/hdiutil',['attach',dmg,'-readonly','-nobrowse','-mountpoint',mounted]);
  const name=names.find(n=>fs.existsSync(path.join(mounted,n)));if(!name)throw Error('Official installer app missing');
  const source=path.join(mounted,name),sourceVersion=verify(source,id,team);if(downloadVersion&&sourceVersion!==downloadVersion)vendorUpdateRequired();stableDownload();
  const destination=path.join(applications,name);if(fs.existsSync(destination))throw Error('Vendor destination appeared during installation');
  run('/usr/bin/ditto',[source,destination],120000);
  const version=verify(destination,id,team);
  if(downloadVersion&&version!==downloadVersion)vendorUpdateRequired();stableDownload();
  run('/usr/bin/hdiutil',['detach',mounted,'-quiet'],30000);mounted=undefined;fs.unlinkSync(dmg);
  return{app:destination,version,installedByBootstrap:true};
  }finally{fs.closeSync(fd)}
 };
 const chrome=install(['Google Chrome.app'],'com.google.Chrome','EQHXZ8M8AV','https://dl.google.com/chrome/mac/universal/stable/GGRO/googlechrome.dmg',512*1024*1024);
 // Mutable upstream URLs are accepted only for this actual reviewed release.
 // Future bytes require a reviewed installer update, before mounting/copying.
 const codex=install(['Codex.app','ChatGPT.app'],'com.openai.codex','2DC432GLL2',${JSON.stringify(customerMacCodexRelease.url)},2*1024*1024*1024,
  ${JSON.stringify(customerMacCodexRelease.sha256)},${JSON.stringify(customerMacCodexRelease.version)});
 const helper=path.join(codex.app,'Contents/Resources/cua_node/lib/node_modules/@oai/sky/Codex Computer Use.app');
 if(!fs.existsSync(helper))throw Error('Installed OpenAI app lacks the expected native computer helper');
 run('/usr/bin/codesign',['--verify','--deep','--strict','-R','=identifier "com.openai.sky.CUAService" and anchor apple generic and certificate leaf[subject.OU] = "2DC432GLL2"',helper]);
 prepareCustomerNativePublicAssets({profile,resources:path.join(codex.app,'Contents/Resources'),vendorVersion:codex.version});
 const current=readOwner();if(JSON.stringify(current)!==JSON.stringify(owner))throw Error('Native guest enrollment changed');
 const microphoneCable=JSON.parse(run('/bin/sh',['-c',${JSON.stringify(blackHoleGuestInstallCommand('interactive'))}],180000));
 // No account/profile/config transfer. CODEX_HOME handoff remains unverified.
 run('/usr/bin/open',[codex.app]);
 process.stdout.write(JSON.stringify({state:'installed',chrome:{version:chrome.version,installedByBootstrap:chrome.installedByBootstrap},codex:{version:codex.version,installedByBootstrap:codex.installedByBootstrap},microphoneCable}));
}catch(error){if(error?.code==='AGLIT_VENDOR_UPDATE_REQUIRED')process.stdout.write('vendor-update-required');process.exitCode=1}finally{cleanup()}});
`;

/** Installation receipt only. Native permission, plugin and actual tool admission are separate. */
export async function bootstrapCustomerGuestNative(deps: {
  enrollment: NativeCustomerGuestEnrollment; privateIp: string;
  assertLive(): Promise<void>; assertConsent(): Promise<void>; signal: AbortSignal;
}): Promise<CustomerGuestNativeInstalledReceipt> {
  if (isIP(deps.privateIp) !== 4 || !/^(10\.|192\.168\.)/.test(deps.privateIp))
    throw new Error('Enrolled private VM address required');
  const options = validateLocalMacGuestOptions(deps.enrollment.options);
  await deps.assertLive(); await deps.assertConsent(); await deps.assertLive();
  if (deps.signal.aborted) throw new Error('Guest native installation cancelled');
  const node = '"$HOME/Library/Application Support/Aglit Customer Guest/Aglit AI.app/Contents/Resources/app.asar.unpacked/dist-electron/runtime/node"';
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn('/usr/bin/ssh', [...customerGuestSshOptions(options),
      `${options.sshUser}@${deps.privateIp}`, node + ' -e ' + shellQuote(guestSource)],
      { stdio: ['pipe', 'pipe', 'pipe'], signal: deps.signal });
    let output = ''; let exceeded = false;
    const timer = setTimeout(() => child.kill(), 12 * 60 * 1000);
    child.stdout.on('data', bytes => { output += bytes; if (output.length > 4096) { exceeded = true; child.kill(); } });
    child.stderr.resume(); // Never forward guest/vendor output into host logs or UI.
    child.stdin.on('error', () => child.kill());
    child.once('error', () => { clearTimeout(timer); reject(new Error('Guest native installation transport unavailable')); });
    child.once('close', code => { clearTimeout(timer); if (code !== 0 || exceeded) reject(new Error(output==='vendor-update-required'
      ? 'The official AI app download changed. Update Aglit before continuing setup.'
      : 'Guest native prerequisite installation failed; review the VM vendor installer and retry')); else resolve(output); });
    child.stdin.end(JSON.stringify({kind:'customer-local-guest-owner-v1',installationId:deps.enrollment.owner.installationId,
      hostBinding:deps.enrollment.owner.hostBinding,vmId:options.vmId,enrollmentRevision:deps.enrollment.revision}));
  });
  await deps.assertLive();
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
    'For remote calls, choose BlackHole 2ch as the microphone inside your mini computer.',
    'Open Codex inside your mini computer and follow its Computer Use setup.',
    'When asked, allow screen recording and computer control inside your mini computer.',
    'Follow the Chrome extension setup in Codex and allow it to connect to your browser.',
    'Start a chat with your AI in Aglit inside your mini computer, then select Check again.',
  ] };
}
