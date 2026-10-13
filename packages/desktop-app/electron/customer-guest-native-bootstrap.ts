import { spawn } from 'node:child_process';
import { isIP } from 'node:net';
import type { NativeCustomerGuestEnrollment } from './customer-mac-guest-authority';
import { customerGuestSshOptions, shellQuote } from './customer-mac-guest-provisioning';
import { validateLocalMacGuestOptions } from './local-mac-guest';

export interface CustomerGuestNativeInstalledReceipt {
  state: 'installed';
  chrome: { version: string; installedByBootstrap: boolean };
  codex: { version: string; installedByBootstrap: boolean };
  runtimeHandoff: 'unverified';
  guidedSteps: readonly string[];
}

// Fixed vendor installation program executed only inside the enrolled fresh VM.
// Public URLs match the official Codex CLI installer and shared Chrome bootstrap.
const guestSource = String.raw`
const fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process');
const run=(exe,args,timeout=60000)=>{const r=cp.spawnSync(exe,args,{encoding:'utf8',timeout,maxBuffer:1024*1024,env:{HOME:os.homedir(),PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}});if(r.error||r.status!==0)throw Error('Native prerequisite command failed: '+path.basename(exe));return r.stdout.trim()};
let stage,mounted;
const cleanup=()=>{if(mounted){try{run('/usr/bin/hdiutil',['detach',mounted,'-quiet'],30000)}catch{}mounted=undefined}if(stage){fs.rmSync(stage,{recursive:true,force:true});stage=undefined}};
process.on('SIGHUP',()=>{cleanup();process.exit(1)});process.on('SIGTERM',()=>{cleanup();process.exit(1)});
try{
 if(!/^VirtualMac/.test(run('/usr/sbin/sysctl',['-n','hw.model']))||run('/usr/bin/uname',['-m'])!=='arm64')throw Error('Fresh Apple Silicon VM required');
 const uid=process.getuid();const root=path.join(os.homedir(),'Library/Application Support/Aglit Customer Guest');
 const st=fs.lstatSync(root);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==uid||(st.mode&63))throw Error('Private guest installation required');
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
 const install=(names,id,team,url,maxBytes)=>{
  for(const dir of ['/Applications',applications])for(const name of names){const app=path.join(dir,name);if(fs.existsSync(app))return{app,version:verify(app,id,team),installedByBootstrap:false};}
  const dmg=path.join(stage,'vendor.dmg');
  run('/usr/bin/curl',['--fail','--silent','--show-error','--proto','=https','--max-redirs','0','--connect-timeout','20','--max-time','240','--max-filesize',String(maxBytes),'--output',dmg,url],250000);
  const size=fs.statSync(dmg).size;if(size<1||size>maxBytes)throw Error('Vendor download size invalid');
  mounted=path.join(stage,'mounted');fs.mkdirSync(mounted,{mode:448});run('/usr/bin/hdiutil',['attach',dmg,'-readonly','-nobrowse','-mountpoint',mounted]);
  const name=names.find(n=>fs.existsSync(path.join(mounted,n)));if(!name)throw Error('Official installer app missing');
  const source=path.join(mounted,name);verify(source,id,team);
  const destination=path.join(applications,name);if(fs.existsSync(destination))throw Error('Vendor destination appeared during installation');
  run('/usr/bin/ditto',[source,destination],120000);
  const version=verify(destination,id,team);
  run('/usr/bin/hdiutil',['detach',mounted,'-quiet'],30000);mounted=undefined;fs.unlinkSync(dmg);
  return{app:destination,version,installedByBootstrap:true};
 };
 const chrome=install(['Google Chrome.app'],'com.google.Chrome','EQHXZ8M8AV','https://dl.google.com/chrome/mac/universal/stable/GGRO/googlechrome.dmg',512*1024*1024);
 const codex=install(['ChatGPT.app','Codex.app'],'com.openai.codex','2DC432GLL2','https://persistent.oaistatic.com/codex-app-prod/Codex.dmg',2*1024*1024*1024);
 const helper=path.join(codex.app,'Contents/Resources/cua_node/lib/node_modules/@oai/sky/Codex Computer Use.app');
 if(!fs.existsSync(helper))throw Error('Installed OpenAI app lacks the expected native computer helper');
 run('/usr/bin/codesign',['--verify','--deep','--strict','-R','=identifier "com.openai.sky.CUAService" and anchor apple generic and certificate leaf[subject.OU] = "2DC432GLL2"',helper]);
 // No account/profile/config transfer. CODEX_HOME handoff remains unverified.
 run('/usr/bin/open',[codex.app]);
 process.stdout.write(JSON.stringify({state:'installed',chrome:{version:chrome.version,installedByBootstrap:chrome.installedByBootstrap},codex:{version:codex.version,installedByBootstrap:codex.installedByBootstrap}}));
}catch(error){process.stderr.write(String(error.message).slice(0,200));process.exitCode=1}finally{cleanup()}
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
      { stdio: ['ignore', 'pipe', 'pipe'], signal: deps.signal });
    let output = ''; let exceeded = false;
    const timer = setTimeout(() => child.kill(), 12 * 60 * 1000);
    child.stdout.on('data', bytes => { output += bytes; if (output.length > 4096) { exceeded = true; child.kill(); } });
    child.stderr.resume(); // Never forward guest/vendor output into host logs or UI.
    child.once('error', () => { clearTimeout(timer); reject(new Error('Guest native installation transport unavailable')); });
    child.once('close', code => { clearTimeout(timer); if (code !== 0 || exceeded) reject(new Error('Guest native prerequisite installation failed; review the VM vendor installer and retry')); else resolve(output); });
  });
  await deps.assertLive();
  const result = JSON.parse(output);
  const vendor = (v: unknown): v is { version: string; installedByBootstrap: boolean } => {
    const p = v as { version: string; installedByBootstrap: boolean };
    return Boolean(p && Object.keys(p).sort().join(',') === 'installedByBootstrap,version' &&
      typeof p.version === 'string' && p.version.length > 0 && p.version.length <= 128 &&
      typeof p.installedByBootstrap === 'boolean');
  };
  if (!result || Object.keys(result).sort().join(',') !== 'chrome,codex,state' || result.state !== 'installed' ||
      !vendor(result.chrome) || !vendor(result.codex)) throw new Error('Invalid native prerequisite receipt');
  return { ...result, runtimeHandoff: 'unverified', guidedSteps: [
    'Inside the VM, install and enable the OpenAI Computer Use plugin and its server/skill switches.',
    'Approve Screen Recording and Accessibility for the verified OpenAI app/helper when macOS asks inside the VM.',
    'In the OpenAI app Computer Use settings, install the Chrome extension, review its permissions, and confirm the browser connection.',
    'Verify the native tool catalog and a real computer/browser action in the exact Aglit agent CLI profile before declaring setup ready.',
  ] };
}
