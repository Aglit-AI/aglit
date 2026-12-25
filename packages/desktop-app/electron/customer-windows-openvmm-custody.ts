import {getWindowsDevelopmentSourceCapability} from '../controller-support/customer-windows-development-capability';
import {openVmmDevelopmentForwardProgram} from '../controller-support/customer-windows-openvmm-development-forward';
import {customerWindowsPrivateFilePrelude} from '../controller-support/customer-windows-private-file';
import fs from 'node:fs';
import {customerWindowsGuestStdin} from '../controller-support/customer-windows-guest-stdin';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import {randomUUID,createHash} from 'node:crypto';
import {spawn,type ChildProcess,type ChildProcessWithoutNullStreams} from 'node:child_process';
import type {Writable} from 'node:stream';
import {readCustomerWindowsNativeFacts} from './customer-windows-native';
import {runCustomerWindowsVerification} from './customer-windows-private-custody';
import {customerWindowsVhdxGrowth} from '../controller-support/customer-windows-vhdx-growth';
import {ensureCustomerWindowsPrivateDirectory,type CustomerWindowsGuestDependencies,type CustomerWindowsGuestRecord,type CustomerWindowsCustody,type CustomerWindowsInstallerConsoleContext} from '../controller-support/customer-windows-guest-custody';
import type {CustomerWindowsGuestUser} from '../controller-support/customer-windows-guest-credential-policy';
import {customerWindowsGuestProgram} from '../controller-support/customer-windows-guest-program';
import {openVmmGuestUiProgram} from '../controller-support/customer-windows-openvmm-ui-program';
import {openCustomerWindowsOpenVmmAssets} from './customer-windows-openvmm-assets';
import {isPrivateCustomerProfile} from './customer-host-package';
import {isAdmittedDesktopWindowsVm,type AdmittedDesktopWindowsVm} from './desktop-windows-vm-runtime';
import {bootCustomerWindowsOpenVmmBlankDisk} from '../controller-support/customer-windows-openvmm-first-boot';
import {VmUserFacingError} from './vm-error-chain';
import {customerVmResourceLimits,parseCustomerVmResources,type CustomerVmResourceState,type CustomerVmResources} from '../../host-setup-shared/src/contracts/customer-vm-resources';
import {parseComputerSetupResources,type ComputerSetupResources} from '../../host-setup-shared/src/contracts/customer-computer-resources';
import sshBootstrap from '../controller-support/customer-windows-openvmm-guest-ssh.ps1';
import originalAnswerCleanup from '../controller-support/customer-windows-openvmm-answer-cleanup.ps1';
const answerMedia=require('../controller-support/customer-windows-openvmm-answer-media.cjs');
const answerTemplateName = 'customer-windows-unattended.xml';
export function readDesktopWindowsAnswerTemplate(packaged: AdmittedDesktopWindowsVm): string {
  try {
    const file = path.join(process.resourcesPath, answerTemplateName);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > 65536 ||
        fs.realpathSync(file).toLowerCase() !== file.toLowerCase()) throw Error('Original setup template required');
    const bytes = fs.readFileSync(file);
    packaged.assertFile(answerTemplateName, bytes);
    return bytes.toString('utf8');
  } catch {
    throw new VmUserFacingError('The Windows installation template is missing or damaged. Update Aglit on this host and resume setup.');
  }
}

type OwnedEngine=ChildProcess&{stdin:Writable};
function readOriginalMetadataBytes(file:string):Buffer{
 const named=fs.lstatSync(file,{bigint:true});
 if(!named.isFile()||named.isSymbolicLink()||named.nlink!==1n||named.size<1n||named.size>4096n||fs.realpathSync(file).toLowerCase()!==file.toLowerCase())throw Error('Bounded original OpenVMM metadata required');
 const stamp=(v:typeof named)=>[v.dev,v.ino,v.nlink,v.size,v.mtimeNs,v.ctimeNs,v.birthtimeNs].join(':');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  const held=fs.fstatSync(fd,{bigint:true});if(!held.isFile()||stamp(held)!==stamp(named))throw Error('Original held OpenVMM metadata required');
  const bytes=Buffer.alloc(Number(held.size));let offset=0;
  while(offset<bytes.length){const count=fs.readSync(fd,bytes,offset,bytes.length-offset,offset);if(!count)throw Error('Complete original OpenVMM metadata required');offset+=count;}
  const after=fs.lstatSync(file,{bigint:true});
  if(after.isSymbolicLink()||stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(held)||stamp(after)!==stamp(held)||fs.realpathSync(file).toLowerCase()!==file.toLowerCase())throw Error('Original OpenVMM metadata changed');
  return bytes;
 }finally{fs.closeSync(fd);}
}
const live=new Map<string,OwnedEngine>();
export const hasLiveOpenVmmEngine = () => live.size > 0;
const sourceConsoleOwnership=new WeakMap<OwnedEngine,{record:Buffer;settings:Buffer;diskDev:bigint;diskIno:bigint}>();
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
type Settings={kind:'aglit-openvmm-development-v1'|'aglit-windows-openvmm-v1';user:CustomerWindowsGuestUser;sshPort:number;vncPort:number;prepared:boolean;installed:boolean;resources:CustomerVmResources;revision:number};
async function digest(file:string,signal?:AbortSignal){signal?.throwIfAborted();const h=createHash('sha256');for await(const b of fs.createReadStream(file,{signal,highWaterMark:4*1024**2}))h.update(b);signal?.throwIfAborted();return h.digest('hex');}
async function port(){const s=net.createServer();await new Promise<void>((r,j)=>{s.once('error',j);s.listen(0,'127.0.0.1',r);});const a=s.address();if(!a||typeof a==='string')throw Error('Loopback port unavailable');await new Promise<void>(r=>s.close(()=>r()));return a.port;}
async function command(exe:string,args:string[],input?:Buffer,timeout=30000,signal?:AbortSignal):Promise<string>{
 return new Promise((resolve,reject)=>{const c=spawn(exe,args,{windowsHide:true,stdio:'pipe',signal});let out=Buffer.alloc(0),error='';let failed:Error|undefined;
 const timer=setTimeout(()=>{failed=Error('Bounded OpenVMM development command expired');c.kill();},timeout);
 c.stdout.on('data',b=>{if(out.length+b.length>8*1024**2){failed=Error('Bounded guest output required');c.kill();}else out=Buffer.concat([out,b]);});c.stderr.on('data',b=>{if(error.length<4096)error+=b.toString();});
 c.once('error',e=>{failed=e;});c.once('close',code=>{clearTimeout(timer);for(const match of error.matchAll(/^AglitDevelopmentBootstrapStage=(payload|native-tools|desktop-start):([0-9]{1,9})\r?$/gm))console.log(JSON.stringify({kind:'aglit-development-bootstrap-timing-v1',stage:match[1],elapsedMs:Number(match[2])}));if(failed||code!==0)reject(failed??Object.assign(Error('OpenVMM native command failed ('+code+'): '+error.slice(-1800)),{exitCode:code,stderr:error}));else resolve(out.toString('utf8').trim());});c.stdin.on('error',()=>{});c.stdin.end(input);
 });
}
/** Native WHP engine and authenticated guest transport. Disks and persistent
 * VMGS remain bound to their original Windows user and physical host. */
export class CustomerWindowsOpenVmmCustody implements CustomerWindowsCustody {
 private readonly root:string;
 private binding?:{sid:string;hostBinding:string};
 private opening?:Promise<void>;
 private firstBootConsoleOwner?:OwnedEngine;
 private resumed?:Promise<void>;
 private booting=false;
 private assetHandle?:ReturnType<typeof openCustomerWindowsOpenVmmAssets>;
 private get ssh(){if(!this.assetHandle)throw Error('Admitted OpenVMM resources required');return this.assetHandle.paths.ssh;}
 private get settingsKind(){return this.development?'aglit-openvmm-development-v1' as const:'aglit-windows-openvmm-v1' as const;}
 constructor(private readonly deps:CustomerWindowsGuestDependencies,private readonly development?:{assertDevelopment():void;assetsRoot:string},
  private readonly desktop?:{package:AdmittedDesktopWindowsVm;catalogId:string}){
  if(desktop&&(development||!uuid.test(desktop.catalogId)||!isAdmittedDesktopWindowsVm(desktop.package)))throw Error('Original Desktop catalog VM required');
  this.root=path.join(deps.profile,'customer-windows-openvmm-v1');
 }
 private async native(requireEngine=true,readOnly=false){this.deps.assertRuntime();if(process.platform!=='win32'||process.arch!=='x64')throw Error('Native Windows x64 required');this.development?.assertDevelopment();const f=await readCustomerWindowsNativeFacts();if(!f.client||f.build<22000)throw Error('Windows 11 client required');if(requireEngine&&(f.whpState!==1||!f.whpUsable||!f.hypervisorPresent))throw Error('Existing usable WHP required');if(this.binding&&(this.binding.sid!==f.sid||this.binding.hostBinding!==f.hostBinding))throw Error('Original Windows user and physical host required');this.binding??={sid:f.sid,hostBinding:f.hostBinding};if(readOnly){if(!isPrivateCustomerProfile(this.root))throw Error('Original private OpenVMM custody required');}else await ensureCustomerWindowsPrivateDirectory(this.root);if(requireEngine)await this.assetsVerified();return f;}
 // Metadata never grants execution; every native effect rechecks the live host and private root.
 private async record():Promise<CustomerWindowsGuestRecord|null>{this.deps.assertRuntime();const f=this.desktop?await this.native(false,true):this.binding??await this.native(false),file=path.join(this.root,'current.json');let s:fs.Stats;try{s=fs.lstatSync(file);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;}if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>4096)throw Error('Private original development VM required');const r=JSON.parse(readOriginalMetadataBytes(file).toString('utf8'));if(Object.keys(r).sort().join(',')!=='hostBinding,imageSha256,installationId,kind,phase,sid,vmId'||r.kind!=='customer-windows-guest-v1'||r.sid!==f.sid||r.hostBinding!==f.hostBinding||!uuid.test(r.vmId)||this.desktop&&r.vmId!==this.desktop.catalogId||!uuid.test(r.installationId)||r.phase!=='setup'||!/^[a-f0-9]{64}$/.test(r.imageSha256))throw Error('Original OpenVMM user and host required');return r;}
 private settings():Settings {const file=path.join(this.root,'settings.json'),s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>4096)throw Error('Private OpenVMM settings required');const v=JSON.parse(fs.readFileSync(file,'utf8'));if(Object.keys(v).sort().join(',')!=='installed,kind,prepared,resources,revision,sshPort,user,vncPort'||v.kind!==this.settingsKind||!['aglit','admin'].includes(v.user)||![v.sshPort,v.vncPort].every(n=>Number.isSafeInteger(n)&&n>1024&&n<65536)||typeof v.prepared!=='boolean'||typeof v.installed!=='boolean'||(!Number.isSafeInteger(v.revision)||v.revision<1))throw Error('Closed OpenVMM settings required');parseCustomerVmResources(v.resources,this.limits());if(v.resources.display!==null)throw Error('OpenVMM display changes unavailable');return v;}
 private writeSettings(v:Settings){const next=path.join(this.root,'settings-'+randomUUID()+'.tmp');fs.writeFileSync(next,JSON.stringify(v),{flag:'wx',mode:0o600});fs.renameSync(next,path.join(this.root,'settings.json'));}
 private limits(){return{...customerVmResourceLimits(os.cpus().length,os.totalmem()),cpuMin:2,memoryMinMiB:4096};}
 private async assetsVerified(){
  this.assetHandle??=openCustomerWindowsOpenVmmAssets(this.development?.assetsRoot,this.desktop?.package);
  this.assetHandle.assertCurrent();return this.assetHandle.paths;
 }
 async create(resources?:ComputerSetupResources,signal?:AbortSignal){
  signal?.throwIfAborted();
  const chosen=parseComputerSetupResources(resources??{cpuCount:2,memoryMiB:6144,diskGB:128});
  parseCustomerVmResources({cpuCount:chosen.cpuCount,memoryMiB:chosen.memoryMiB,display:null},this.limits());
  if(!this.desktop&&await this.record())throw Error('Existing VM preserved');
  const f=await this.native();
  if(this.desktop)await this.assertNeverCreated();
  const stage=(name:string)=>console.log(JSON.stringify({kind:'aglit-windows-vm-create-stage-v1',stage:name,at:new Date().toISOString()}));
  stage('select-media');
  const media=await this.deps.selectWindowsImage();if(!media)return null;
  // selectWindowsImage only returns media that acquire/remember just hashed
  // against the pinned SHA-256 (verifyWindowsIso). A second full 9 GB hash
  // here kept setup on "Checking your computer" for 10+ minutes on slow hosts.
  stage('media-verified');
  this.deps.assertRuntime();signal?.throwIfAborted();
  const assets=await this.assetsVerified();
  const record:CustomerWindowsGuestRecord={kind:'customer-windows-guest-v1',sid:f.sid,hostBinding:f.hostBinding,installationId:randomUUID(),vmId:this.desktop?.catalogId??randomUUID(),phase:'setup',imageSha256:media.sha256};
  await this.deps.assertConsent('create-mini-computer',record.vmId);
  stage('consent');
  this.deps.assertRuntime();signal?.throwIfAborted();
  const machine=path.join(this.root,'machines',record.installationId);
  await ensureCustomerWindowsPrivateDirectory(path.join(this.root,'machines'));await ensureCustomerWindowsPrivateDirectory(machine,true);
  this.deps.assertRuntime();signal?.throwIfAborted();
  await command(assets.diskTool,['create',path.join(machine,'system.vhdx'),'--format','vhdx','--size',chosen.diskGB+'G'],undefined,30000,signal);
  stage('disk-created');
  this.deps.assertRuntime();signal?.throwIfAborted();
  await command(assets.stateTool,['create','--file-path',path.join(machine,'state.vmgs')],undefined,30000,signal);
  stage('vmgs-created');
  this.deps.assertRuntime();signal?.throwIfAborted();
  fs.writeFileSync(path.join(machine,'vmgs-initialized.json'),JSON.stringify({vmId:record.vmId}),{flag:'wx',mode:0o600});
  fs.writeFileSync(path.join(this.root,'media.json'),JSON.stringify({path:media.path,sha256:media.sha256}),{flag:'wx',mode:0o600});
  fs.writeFileSync(path.join(this.root,'current.json'),JSON.stringify(record),{flag:'wx',mode:0o600});
  this.writeSettings({kind:this.settingsKind,user:'aglit',sshPort:await port(),vncPort:await port(),prepared:false,installed:false,resources:{cpuCount:chosen.cpuCount,memoryMiB:chosen.memoryMiB,display:null},revision:1});return record;
 }
 async ownerRecord(){const r=await this.record();if(!r)throw Error('Original OpenVMM guest required');return Object.freeze(r);}
 async ownerMetadata(){return this.ownerRecord();}
 async ownedPaths(){const r=await this.ownerRecord(),machine=path.join(this.root,'machines',r.installationId);for(const folder of [path.join(this.root,'machines'),machine]){const s=fs.lstatSync(folder);if(!s.isDirectory()||s.isSymbolicLink())throw Error('Original private OpenVMM machine required');if(this.desktop){if(!isPrivateCustomerProfile(folder))throw Error('Original private OpenVMM machine required');}else await ensureCustomerWindowsPrivateDirectory(folder);}for(const name of ['system.vhdx','state.vmgs']){const file=path.join(machine,name),s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size<4096||fs.realpathSync(file).toLowerCase()!==file.toLowerCase())throw Error('Original OpenVMM disk and TPM state required');}return{root:this.root,machine,image:JSON.parse(fs.readFileSync(path.join(this.root,'media.json'),'utf8')).path};}
 async savedState(){const r=await this.record();return r?{state:r.phase,vmId:r.vmId}:{state:'new' as const};}
 async assertNeverCreated(){
  await this.native(false);
  if(this.opening||this.resumed||this.booting||live.has(this.root)||fs.readdirSync(this.root).length!==0)throw Error('Original mini computer custody requires recovery');
 }
 async canResumeCreation(){return Boolean(await this.record());}
 async inspect():Promise<{state:'new'|'creating'|'setup';vmId?:string;runtime?:'running'|'stopped'}>{
  this.deps.assertRuntime();
  if(this.desktop){
   try{fs.lstatSync(this.root);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return{state:'new'};throw error;}
  }
  const r=await this.record();
  if(!r)return{state:this.desktop&&fs.readdirSync(this.root).length?'creating':'new'};
  if(this.desktop){this.settings();await this.ownedPaths();}
  if(live.get(this.root)?.exitCode===null)return{state:'setup',vmId:r.vmId,runtime:'running'};
  const unknown={state:'setup' as const,vmId:r.vmId},file=path.join(this.root,'machines',r.installationId,'running.json');
  if(fs.existsSync(file)){
   const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>4096)return unknown;
   let value:any;try{value=JSON.parse(fs.readFileSync(file,'utf8'));}catch{return unknown;}
   if(Object.keys(value??{}).sort().join(',')!=='pid,sshPort,vmId,vncPort'||value.vmId!==r.vmId||!Number.isSafeInteger(value.pid)||value.pid<1||value.pid>0xffffffff)return unknown;
   // A live PID cannot prove this process owns the engine. It only protects
   // resources from a second owner claiming the VM is stopped.
   try{process.kill(value.pid,0);return unknown;}catch(error){if((error as NodeJS.ErrnoException).code!=='ESRCH')return unknown;}
  }
  return{state:'setup',vmId:r.vmId,runtime:'stopped'};
 }
 async readControlState():Promise<'running'|'stopped'|'unavailable'>{return (await this.inspect()).runtime??'unavailable';}
 /** The engine's running record outlived its process: the Desktop that owned it
  * was killed, crashed or the computer restarted while the VM ran. An engine that
  * exits while its Desktop watches (guest shutdown, stop) removes this record. */
 async interruptedWhileRunning():Promise<boolean>{
  this.deps.assertRuntime();
  const r=await this.record();if(!r||live.get(this.root)?.exitCode===null)return false;
  const file=path.join(this.root,'machines',r.installationId,'running.json');
  let st:fs.Stats;try{st=fs.lstatSync(file);}catch{return false;}
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>4096)return false;
  let value:any;try{value=JSON.parse(fs.readFileSync(file,'utf8'));}catch{return false;}
  if(value?.vmId!==r.vmId||!Number.isSafeInteger(value.pid)||value.pid<1||value.pid>0xffffffff)return false;
  try{process.kill(value.pid,0);return false;}catch(error){return (error as NodeJS.ErrnoException).code==='ESRCH';}
 }
 async readDisk(){
  await this.native(false);const paths=await this.ownedPaths();
  return JSON.parse(await runCustomerWindowsVerification(customerWindowsVhdxGrowth,{disk:path.join(paths.machine,'system.vhdx'),targetBytes:0,expected:null})) as {bytes:number;identifier:string};
 }
 async expandDisk(targetBytes:number,expected:{bytes:number;identifier:string},signal?:AbortSignal){
  signal?.throwIfAborted();await this.native();
  if(this.booting||await this.readControlState()!=='stopped')throw Error('Fully stopped original OpenVMM guest required');
  const paths=await this.ownedPaths();
  await runCustomerWindowsVerification(customerWindowsVhdxGrowth,{disk:path.join(paths.machine,'system.vhdx'),targetBytes,expected});
  signal?.throwIfAborted();
 }
 /** Only resume the interruption between key generation and first answer media.
  * The guest runtime has already verified its protected, pre-enrollment record. */
 private async verifyInterruptedPreparation(
  machine:string, owner:CustomerWindowsGuestRecord, settings:Settings, keygen:string, signal?:AbortSignal,
 ){
  const refuse=():never=>{throw new VmUserFacingError('Cannot confirm the original unbooted Windows VM.');};
  if(!this.desktop || settings.installed || settings.prepared || settings.revision!==1 || settings.user!=='aglit' ||
      this.opening || this.booting || this.resumed || live.has(this.root) ||
      await this.readControlState()!=='stopped')return refuse();
  const disk=path.join(machine,'system.vhdx');
  const stamp=(st:fs.BigIntStats)=>[st.dev,st.ino,st.nlink,st.size,st.mtimeNs,st.ctimeNs,st.birthtimeNs].join(':');
  const originalFile=(file:string)=>{
   const st=fs.lstatSync(file,{bigint:true});
   if(!st.isFile() || st.nlink!==1n || st.size===0n || (path.dirname(file)===this.root && st.size>4096n) ||
       fs.realpathSync(file).toLowerCase()!==file.toLowerCase())return refuse();
   return stamp(st);
  };
  const snapshot=()=>{
   signal?.throwIfAborted();
   this.deps.assertRuntime();
   if(this.opening || this.booting || live.has(this.root) ||
       !isPrivateCustomerProfile(this.root) || !isPrivateCustomerProfile(machine) ||
       fs.readdirSync(machine).sort().join(',')!=='state.vmgs,system.vhdx,vmgs-initialized.json' ||
       fs.lstatSync(path.join(this.root,'known_hosts'),{throwIfNoEntry:false}) ||
       readOriginalMetadataBytes(path.join(machine,'vmgs-initialized.json')).toString()!==JSON.stringify({vmId:owner.vmId}) ||
       readOriginalMetadataBytes(path.join(this.root,'current.json')).toString()!==JSON.stringify(owner) ||
       readOriginalMetadataBytes(path.join(this.root,'settings.json')).toString()!==JSON.stringify(settings))return refuse();
   return [disk,path.join(machine,'state.vmgs'),...['client','client.pub','hostkey','hostkey.pub']
    .map(name=>path.join(this.root,name))].map(originalFile).join('|');
  };
  const before=snapshot();
  const fd=fs.openSync(disk,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{
   const held=fs.fstatSync(fd,{bigint:true}),header=Buffer.alloc(8);
   if(held.size!==4194304n || stamp(held)!==originalFile(disk) ||
       fs.readSync(fd,header,0,8,0)!==8 || header.toString('ascii')!=='vhdxfile')return refuse();
   // Keep both original pairs. Never replace a partial or mismatched pair.
   for(const name of ['client','hostkey']){
    const file=path.join(this.root,name);
    const pub=readOriginalMetadataBytes(file+'.pub').toString('utf8').trim().split(/\s+/,2);
    const derived=await command(keygen,['-y','-P','','-f',file],undefined,30000,signal);
    if(pub.length!==2 || pub[0]!=='ssh-ed25519' || derived.split(/\s+/,2).join(' ')!==pub.join(' '))return refuse();
   }
   if(snapshot()!==before || stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(held))return refuse();
  }finally{fs.closeSync(fd);}
 }
 async prepareUnattended(passwordFile:string,user:CustomerWindowsGuestUser,signal?:AbortSignal,retry=false){
  await this.native();
  const r=await this.ownerRecord(),paths=await this.ownedPaths(),s=this.settings();if(s.prepared||(retry&&!this.desktop))throw Error('Existing installation media preserved');if(path.dirname(passwordFile)!==this.root||!/^guest-password-[a-f0-9-]{36}\.tmp$/.test(path.basename(passwordFile)))throw Error('Private runtime credential required');signal?.throwIfAborted();
  let xml = this.desktop ? readDesktopWindowsAnswerTemplate(this.desktop.package)
    : fs.readFileSync(path.join(process.resourcesPath, answerTemplateName), 'utf8');
  const assets=await this.assetsVerified(),keygen=assets.keygen;
  if(retry)await this.verifyInterruptedPreparation(paths.machine,r,s,keygen,signal);
  else for(const name of ['client','hostkey'])await command(keygen,['-q','-t','ed25519','-N','','-f',path.join(this.root,name)]);
  const password=fs.readFileSync(passwordFile,'utf8').trimEnd(),escape=(v:string)=>v.replace(/[<>&"']/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;'}[c]!));
  const values:Record<string,string>={IMAGE_INDEX_ELEMENT:'1',HOSTNAME_WITHOUT_DOMAIN_MAX_15:'aglit-'+r.vmId.slice(0,8),USER_LOGIN_ELEMENT:escape(user),USER_PASSWORD_ELEMENT:escape(password)};for(const [k,v] of Object.entries(values))xml=xml.split('@@VBOX_INSERT_'+k+'@@').join(v);
  xml=xml.replace(/<CommandLine>[^<]+<\/CommandLine>/,'<CommandLine>cmd.exe /d /c "for %d in (D E F G H I J K L M N O P Q R S T U V W Y Z) do @if exist %d:\\AGLITSSH.PS1 powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File %d:\\AGLITSSH.PS1"</CommandLine>').replace('<ProtectYourPC>1</ProtectYourPC>','<ProtectYourPC>3</ProtectYourPC><HideOnlineAccountScreens>true</HideOnlineAccountScreens><HideWirelessSetupInOOBE>true</HideWirelessSetupInOOBE>');
  // Desktop bundles the 1080p engine. Host still uses the two-mode adapter.
  const [width, height] = this.desktop ? [1920, 1080] : [1280, 1024];
  const display = `<Display><HorizontalResolution>${width}</HorizontalResolution><VerticalResolution>${height}</VerticalResolution></Display>`;
  xml = xml.replace('</AutoLogon>', '</AutoLogon>' + display);
  if(/@@VBOX_INSERT_/.test(xml))throw Error('Complete original answer template required');
  const bootstrap=sshBootstrap.replace("'AllowUsers aglit'","'AllowUsers "+user+"'");const files=[{name:'AUTOUNATTEND.XML',bytes:Buffer.from(xml)},{name:'AGLITSSH.PS1',bytes:Buffer.from(bootstrap)},{name:'SSH.ZIP',bytes:fs.readFileSync(assets.sshArchive)},{name:'CLIENT.PUB',bytes:fs.readFileSync(path.join(this.root,'client.pub'))},{name:'HOSTKEY',bytes:fs.readFileSync(path.join(this.root,'hostkey'))},{name:'HOSTKEY.PUB',bytes:fs.readFileSync(path.join(this.root,'hostkey.pub'))},{name:'VMID.TXT',bytes:Buffer.from(r.vmId)},{name:'RELAY.EXE',bytes:fs.readFileSync(assets.relay)}];
  fs.writeFileSync(path.join(paths.machine,'answer.iso'),answerMedia(files),{flag:'wx',mode:0o600});const hostkey=fs.readFileSync(path.join(this.root,'hostkey.pub'),'utf8').trim().split(/\s+/).slice(0,2).join(' ');fs.writeFileSync(path.join(this.root,'known_hosts'),'[127.0.0.1]:'+s.sshPort+' '+hostkey+'\n',{flag:'wx',mode:0o600});s.prepared=true;s.user=user;this.writeSettings(s);
 }
 async hasPreparedInstallation(){return Boolean(await this.record())&&this.settings().prepared;}
 async recordUnattendedPreparation(){if(!await this.hasPreparedInstallation())throw Error('Prepared OpenVMM media required');}
 async retireAnswerMedia(){await this.native();await this.recordUnattendedPreparation();const s=this.settings();s.installed=true;this.writeSettings(s);}
 async retireDevelopmentInstallationMedia(_apply:boolean){throw Error('Experimental OpenVMM installation media retirement unavailable');}
 private sshArgs(user:CustomerWindowsGuestUser,remote:string){const s=this.settings();if(s.user!==user)throw Error('Original SSH guest user required');const proxy=[this.assetHandle!.paths.proxy,path.join(this.deps.profile,'openvmm-v1.sock')];if(proxy?.some(v=>/[&|<>^%!\"\r\n]/.test(v)))throw Error('Literal local VSocket command paths required');return['-F','NUL','-T',...(proxy?['-o','ProxyCommand='+proxy.map(v=>'"'+v+'"').join(' ')]:[]),'-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','UserKnownHostsFile="'+path.join(this.root,'known_hosts').split('\\').join('/')+'"','-o','IdentitiesOnly=yes','-o','ConnectTimeout=30','-o','ServerAliveInterval=30','-o','ServerAliveCountMax=10','-i',path.join(this.root,'client'),'-p',String(s.sshPort),user+'@127.0.0.1',remote];}
 private async resumeRequestedGuest(signal?:AbortSignal){
  if(!this.development||!process.argv.includes('--resume-mini-computer'))return;
  await (this.resumed??=(async()=>{
   await this.open('headless');const deadline=Date.now()+120000;
   while(Date.now()<deadline){signal?.throwIfAborted();try{if(await command(this.ssh,this.sshArgs(this.settings().user,"powershell.exe -NoLogo -NoProfile -NonInteractive -Command \"[Console]::Write('ready')\""),undefined,5000,signal)==='ready')return;}catch{signal?.throwIfAborted();}await new Promise(r=>setTimeout(r,1000));}
   throw Error('Original OpenVMM guest transport did not resume');
  })());
 }
 private async sftp(user:CustomerWindowsGuestUser,source:string,target:string,timeout:number,signal?:AbortSignal){
  await this.native();await this.ownerRecord();
  if(!path.isAbsolute(source)||/["\r\n]/.test(source+target)||!/^C:[\\/]/i.test(target))throw Error('Literal private file transfer required');
  const batch=path.join(this.root,'sftp-'+randomUUID()+'.tmp');
  fs.writeFileSync(batch,'put "'+source.split('\\').join('/')+'" "'+target.split('\\').join('/')+'"\n',{flag:'wx',mode:0o600});
  try{const args=this.sshArgs(user,'').slice(0,-2).filter(v=>v!=='-T').map(v=>v==='-p'?'-P':v);await command(path.join(path.dirname(this.ssh),'sftp.exe'),[...args,'-b',batch,'-s','"C:/ProgramData/Aglit OpenVMM Development/OpenSSH-Win64/sftp-server.exe"',user+'@127.0.0.1'],undefined,timeout,signal);}
  finally{fs.unlinkSync(batch);}
 }
 private async removePacket(user:CustomerWindowsGuestUser,token:string,scope:{guestHardwareId:string;guestSid:string|null}){
  await this.runGuestProgram(user,'',String.raw`$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;if($r.token -cnotmatch '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'){throw 'Original packet token required'};$p=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) ('Aglit Customer Guest\profile\openvmm-packet-'+$r.token+'.json');if(Test-Path -LiteralPath $p){$f=Get-Item -LiteralPath $p -Force;$a=Get-Acl -LiteralPath $p;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;if($f.PSIsContainer -or ($f.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $a.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Foreign packet preserved'};foreach($rule in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Foreign packet access preserved'}};Remove-Item -LiteralPath $p}`,{token},scope,60000);
 }
 async runGuestProgram(user:CustomerWindowsGuestUser,_passwordFile:string,source:string,data:object,scope:{guestHardwareId:string;guestSid:string|null},timeout:number,signal?:AbortSignal){signal?.throwIfAborted();await this.native();const r=await this.ownerRecord();if(scope.guestHardwareId!==r.vmId||Buffer.byteLength(source,'utf16le')>262144||Buffer.byteLength(JSON.stringify(data))>4*1024**2)throw Error('Bounded original guest program required');await this.resumeRequestedGuest(signal);if(source.includes("if(!$legacy -and !$native){throw 'Foreign cached answer preserved'}"))source=originalAnswerCleanup+'\n'+source.replace("if(!$legacy -and !$native){throw 'Foreign cached answer preserved'}","if(!$legacy -and !$native){$native=TestOpenVmmGeneratedAnswer $text $r.guestHardwareId};if(!$legacy -and !$native){throw 'Foreign cached answer preserved'}");const programStarted=performance.now();const trace=createHash('sha256').update(source).digest('hex').slice(0,12);source="try {\n"+source+String.raw`
}catch{$nativeFailure=$_;$nativeLine=[Math]::Max(0,$nativeFailure.InvocationInfo.ScriptLineNumber-1);$nativeGuard=-1;if($nativeFailure.Exception.Message -cmatch '^Native public asset check ([0-9]{1,3}) failed$'){$nativeGuard=[int]$Matches[1]};$nativeInner=$nativeFailure.Exception;while($nativeInner.InnerException){$nativeInner=$nativeInner.InnerException};if($nativeInner.Message -cmatch '^[A-Z][A-Za-z0-9 ]{0,119}\z'){[Console]::Error.WriteLine('OwnedGuestReason='+$nativeInner.Message)};[Console]::Error.WriteLine('Owned guest program failed '+$nativeFailure.Exception.GetType().Name+':'+$nativeLine+':guard'+$nativeGuard);throw}`;if(Buffer.byteLength(source,'utf16le')>262144)throw Error('Bounded guarded guest source required');const input=Buffer.from(JSON.stringify({code:Buffer.from(source,'utf16le').toString('base64'),data:Buffer.from(JSON.stringify(data)).toString('base64'),scope}));console.log('OpenVMM guest program started',trace,input.length,new Date().toISOString());// SSH EOF can stall after large stdin writes on this guest. Read the host-bounded packet exactly.
  let framed:string;let stagedToken:string|undefined;
  if(input.length>16384){
   const token=randomUUID(),local=path.join(this.root,'packet-'+token+'.tmp');stagedToken=token;let remote:string|undefined;
   const reservation=String.raw`$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;if((@($r.PSObject.Properties.Name)-join ',') -cne 'token' -or $r.token -cnotmatch '^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'){throw 'Private packet token required'};$p=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) ('Aglit Customer Guest\profile\openvmm-packet-'+$r.token+'.json');$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;$acl=[Security.AccessControl.FileSecurity]::new();$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false);foreach($who in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','Allow'))};$f=[IO.FileStream]::new($p,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::FullControl,[IO.FileShare]::None,4096,[IO.FileOptions]::None,$acl);$f.Dispose();[Console]::Write($p)`;
   try{
    remote=await this.runGuestProgram(user,_passwordFile,reservation,{token},scope,30000,signal);
    fs.writeFileSync(local,input,{flag:'wx',mode:0o600});await this.sftp(user,local,remote,timeout,signal);
    const literal=remote.split("'").join("''"),hash=createHash('sha256').update(input).digest('hex');
    framed=customerWindowsGuestProgram.replace('$raw=[Console]::In.ReadToEnd()',`$p='${literal}';if((Get-Item -LiteralPath $p).Length -ne ${input.length} -or (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant() -cne '${hash}'){throw 'Original packet required'};$raw=[IO.File]::ReadAllText($p);Remove-Item -LiteralPath $p`);
   }catch(error){input.fill(0);if(remote)await this.removePacket(user,token,scope);throw error;}finally{if(fs.existsSync(local))fs.unlinkSync(local);}
  }else framed=customerWindowsGuestProgram.replace('$raw=[Console]::In.ReadToEnd()',`${customerWindowsGuestStdin};$b=New-Object byte[] ${input.length};for($i=0;$i -lt $b.Length;){$n=$nativeStdin.ReadAsync($b,$i,[Math]::Min(16384,$b.Length-$i)).GetAwaiter().GetResult();if(!$n){throw 'Incomplete guest packet'};$i+=$n};$raw=[Text.Encoding]::UTF8.GetString($b)`);
  // Same guards for both finite packet paths; compact diagnostics and local
  // variable names keep the async pipe reader below Windows' command limit.
  for(const [old,next] of [['Bounded private guest record required','Bounded packet'],['Closed private guest record required','Closed packet'],['Closed original guest scope required','Closed scope'],['Original guest process custody changed','Original guest'],['Actual bounded guest program required','Bounded program'],['Inherited guest pipe required','Guest pipe'],['$__aglitHardware','$h'],['$__aglitSid','$u'],['$__aglitProcess','$pIdOwner'],['$__aglitCode','$c'],['$__aglitData','$d'],['$__aglitReader','$q']])framed=framed.split(old).join(next);
  framed=framed.split('\n').map(line=>line.trim()).filter(line=>line&&!line.startsWith('#')).join('\n');
  try{if(Buffer.byteLength(Buffer.from(framed,'utf16le').toString('base64'))+90>8191)throw Error('Bounded Windows guest invocation required');const output=await command(this.ssh,this.sshArgs(user,'powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand '+Buffer.from(framed,'utf16le').toString('base64')),input.length>16384?undefined:input,timeout,signal);this.booting=false;console.log('OpenVMM guest program completed',trace,Math.round(performance.now()-programStarted));return output;}catch(error){const failure=error as Error&{exitCode?:number;stderr?:string};const detail=/Owned guest program failed ([A-Za-z][A-Za-z0-9]*Exception):([0-9]+):guard(-?[0-9]+)/.exec(failure.stderr??'');const appx=/NativeUserAppxRegistration=([A-Za-z][A-Za-z0-9]*Exception):(-?[0-9]+)/.exec(failure.stderr??'');const reason=/OwnedGuestReason=([A-Z][A-Za-z0-9 ]{0,119})\r?$/m.exec(failure.stderr??'');console.error(JSON.stringify({kind:'aglit-openvmm-guest-program-failure-v1',program:trace,exitCode:failure.exitCode??null,nativeClass:detail?.[1]??null,line:detail?Number(detail[2]):null,guard:detail?Number(detail[3]):null,...(appx?{appxClass:appx[1],appxCode:Number(appx[2])}:{}),...(reason?{reason:reason[1]}:{})}));if(stagedToken)await this.removePacket(user,stagedToken,scope);if(this.booting&&failure.exitCode===255&&/^Private mini-computer transport unavailable(?:\r?\n|$)|Connection (?:timed out|refused|reset)|Connection closed by|banner exchange/i.test(failure.stderr??'')&&!/HOST IDENTIFICATION|Host key verification|Permission denied/i.test(failure.stderr??''))throw Error('Mini computer operation failed; existing machines preserved');throw error;}finally{input.fill(0);}}
 async guestControl(args:readonly string[],_input?:Buffer,timeout=30000,signal?:AbortSignal){signal?.throwIfAborted();await this.native();await this.ownerRecord();if(args.length!==8||args[0]!=='copyto'||args[1]!=='--username'||args[3]!=='--passwordfile'||args[5]!=='--no-replace'||_input!==undefined)throw Error('Closed guest copy required');const user=args[2] as CustomerWindowsGuestUser,s=this.settings();if(user!==s.user)throw Error('Original guest copy user required');const source=args[6],target=args[7];const before=fs.statSync(source),sha=await digest(source);const scope={guestHardwareId:(await this.ownerRecord()).vmId,guestSid:null};
  const token=randomUUID();
  const staged=await this.runGuestProgram(user,args[4],String.raw`$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'bytes,path,sha256,token' -or $r.token -cnotmatch '^[a-f0-9-]{36}$' -or $r.bytes -lt 1 -or $r.bytes -gt 8GB -or $r.sha256 -cnotmatch '^[a-f0-9]{64}$' -or (Test-Path -LiteralPath $r.path)){throw 'New bounded file transfer required'};$p=Join-Path (Split-Path -Parent $r.path) ('openvmm-copy-'+$r.token+'.tmp');$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;$acl=[Security.AccessControl.FileSecurity]::new();$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false);foreach($who in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','Allow'))};$f=[IO.FileStream]::new($p,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::FullControl,[IO.FileShare]::None,4096,[IO.FileOptions]::None,$acl);$f.Dispose();[Console]::Write($p)`,{path:target,bytes:before.size,sha256:sha,token},scope,30000,signal);
  try{
   await this.sftp(user,source,staged,timeout,signal);
   return await this.runGuestProgram(user,args[4],String.raw`$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$a=Get-Acl -LiteralPath $r.staged;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;if($a.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid -or !$a.AreAccessRulesProtected){throw 'Original private transferred file required'};foreach($rule in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private transferred access required'}};if((Get-Item -LiteralPath $r.staged).Length -ne $r.bytes -or (Get-FileHash -LiteralPath $r.staged -Algorithm SHA256).Hash.ToLowerInvariant() -cne $r.sha256){throw 'Copied guest hash differs'};[IO.File]::Move($r.staged,$r.path);[Console]::Write('copied')`,{staged,path:target,bytes:before.size,sha256:sha},scope,timeout,signal);
  }finally{
   await this.runGuestProgram(user,args[4],String.raw`$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;if((Split-Path -Leaf $r.path) -cne ('openvmm-copy-'+$r.token+'.tmp')){throw 'Original transfer staging required'};if(Test-Path -LiteralPath $r.path){$f=Get-Item -LiteralPath $r.path -Force;$a=Get-Acl -LiteralPath $r.path;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;if($f.PSIsContainer -or ($f.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $a.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid -or !$a.AreAccessRulesProtected){throw 'Foreign transfer staging preserved'};foreach($rule in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Foreign staging access preserved'}};Remove-Item -LiteralPath $r.path}`,{path:staged,token},scope,60000);
  }
 }


 async openDevelopmentRelay(user:CustomerWindowsGuestUser,passwordFile:string){
  const capability=getWindowsDevelopmentSourceCapability();if(!capability)throw Error('Original native source capability required');
  await this.native();const owner=await this.ownerRecord();if(user!==this.settings().user||await this.readControlState()!=='running')throw Error('Original running source guest required');
  const program=openVmmDevelopmentForwardProgram(),sha256=createHash('sha256').update(program).digest('hex'),name='source-forward-'+sha256+'.ps1';
  const remote=await this.runGuestProgram(user,passwordFile,customerWindowsPrivateFilePrelude+String.raw`
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'bytes,sha256,source' -or $r.bytes -lt 1 -or $r.bytes -gt 131072 -or $r.sha256 -cnotmatch '^[a-f0-9]{64}$'){throw 'Closed original source relay required'}
$bytes=[Convert]::FromBase64String($r.source);$hash=[Security.Cryptography.SHA256]::Create();try{$actual=([BitConverter]::ToString($hash.ComputeHash($bytes))).Replace('-','').ToLowerInvariant()}finally{$hash.Dispose()}
if($bytes.Length -ne $r.bytes -or $actual -cne $r.sha256){throw 'Fixed source relay changed'}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$directory=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest\profile\development';[AglitPrivateGuestFile]::CreatePrivateDirectory($directory,$sid)
$file=Join-Path $directory ('source-forward-'+$r.sha256+'.ps1')
if([AglitPrivateGuestFile]::Exists($file)){$existing=[AglitPrivateGuestFile]::ReadPrivate($file,$sid,131072);if([Convert]::ToBase64String($existing) -cne $r.source){throw 'Existing source relay differs; preserved'}}else{[AglitPrivateGuestFile]::WritePrivate($file,$sid,$bytes)}
[Console]::Write($file)
`,{bytes:Buffer.byteLength(program),sha256,source:Buffer.from(program).toString('base64')},{guestHardwareId:owner.vmId,guestSid:null},30000);
  if(!path.win32.isAbsolute(remote)||!remote.endsWith('\\Aglit Customer Guest\\profile\\development\\'+name)||/["\r\n]/.test(remote))throw Error('Fixed original source relay required');
  await this.native();if(getWindowsDevelopmentSourceCapability()!==capability||(await this.ownerRecord()).vmId!==owner.vmId||user!==this.settings().user||await this.readControlState()!=='running')throw Error('Original source relay ownership changed');
  const relay=spawn(this.ssh,this.sshArgs(user,'powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "'+remote+'"'),{windowsHide:true,stdio:'pipe'});
  relay.stderr.on('data',bytes=>{const text=bytes.toString('utf8');for(const match of text.matchAll(/OpenVmmSourceStage=(admitted|node-started|scope-ready)/g))console.log(JSON.stringify({kind:'aglit-openvmm-source-stage-v1',stage:match[1]}));for(const match of text.matchAll(/OpenVmmSourceFailure=([A-Za-z][A-Za-z0-9]{0,63}):([0-9]{1,6})/g))console.error(JSON.stringify({kind:'aglit-openvmm-source-failure-v1',nativeClass:match[1],line:Number(match[2])}));});return relay;
 }

 async openUiRelay(user:CustomerWindowsGuestUser,passwordFile:string){
  await this.native();const r=await this.ownerRecord(),remote=String.raw`C:\ProgramData\Aglit OpenVMM Development\ui.ps1`,program=openVmmGuestUiProgram();
  await this.runGuestProgram(user,passwordFile,String.raw`$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$bytes=[Convert]::FromBase64String($r.source);[IO.File]::WriteAllBytes($r.path,$bytes)`,{path:remote,source:Buffer.from(program).toString('base64')},{guestHardwareId:r.vmId,guestSid:null},30000);
  await this.native();const relay=spawn(this.ssh,this.sshArgs(user,'powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "'+remote+'"'),{windowsHide:true,stdio:'pipe'});
  relay.stderr.on('data',bytes=>{const text=bytes.toString('utf8');for(const match of text.matchAll(/OpenVmmUi(?:NodeStage|Phase)=([a-z-]{1,40})/g))console.log(JSON.stringify({kind:'aglit-openvmm-ui-stage-v1',stage:match[1]}));for(const match of text.matchAll(/OpenVmmUiFailure=([A-Za-z][A-Za-z0-9_]{0,127}):([0-9]+)/g))console.error(JSON.stringify({kind:'aglit-openvmm-ui-failure-v1',nativeClass:match[1],line:Number(match[2])}));});return relay;
 }

 async open(display:'separate'|'headless'='separate',signal?:AbortSignal,installedId?:string){
  signal?.throwIfAborted();
  if(installedId!==undefined&&this.opening)throw Error('Original stopped Windows guest required');
  await (this.opening??=this.openOriginal(display,signal,installedId).finally(()=>{this.opening=undefined;}));
 }
 private async inspectNativeCommandControl(c:OwnedEngine,vmId:string){
  await this.native();const owner=await this.ownerRecord();
  if(owner.vmId!==vmId||live.get(this.root)!==c||c.exitCode!==null||!c.stdout||!c.stderr)throw Error('Original live development engine required');
  const stdout=c.stdout,stderr=c.stderr;
  // A fixed help command is read-only. Observe the actual engine response;
  // neither a CLI flag nor a saved receipt proves native command availability.
  const available=await new Promise<boolean>(resolve=>{
   let observed='',settled=false;
   const finish=(value:boolean)=>{if(settled)return;settled=true;clearTimeout(timer);stdout.off('data',read);stderr.off('data',read);c.off('close',closed);c.stdin.off('error',closed);resolve(value);};
   const read=(bytes:Buffer)=>{observed+=bytes.toString('utf8');if(observed.length>65536){finish(false);return;}if(observed.includes('save-snapshot')&&/\bquit\b/.test(observed))finish(true);};
   const closed=()=>finish(false),timer=setTimeout(()=>finish(false),5000);
   stdout.on('data',read);stderr.on('data',read);c.once('close',closed);c.stdin.once('error',closed);
   c.stdin.write('help\n',error=>{if(error)finish(false);});
  });
  await this.native();if((await this.ownerRecord()).vmId!==vmId||live.get(this.root)!==c||c.exitCode!==null)throw Error('Original inspected engine changed');
  fs.writeFileSync(path.join(this.root,'development-native-command-control-'+randomUUID()+'.json'),JSON.stringify({kind:'aglit-openvmm-native-command-control-v1',vmId,enginePid:c.pid,observedAt:new Date().toISOString(),available}),{flag:'wx',mode:0o600});
  console.log(JSON.stringify({kind:'aglit-openvmm-native-command-control-v1',available}));
 }
 private async openOriginal(_display:'separate'|'headless',signal?:AbortSignal,installedId?:string){
  signal?.throwIfAborted();await this.native();const r=await this.ownerRecord(),s=this.settings(),paths=await this.ownedPaths();
  if(installedId!==undefined&&(!this.desktop||r.installationId!==installedId||!s.prepared||!s.installed||live.has(this.root)))
   throw Error('Original installed Windows guest must be stopped before resuming');
  if(live.get(this.root)?.exitCode===null)return;if(await this.readControlState()!=='stopped')throw Error('Original development owner must release the engine');this.booting=true;await this.recordUnattendedPreparation();await this.deps.assertConsent('open-mini-computer',r.vmId);const assets=await this.assetsVerified();const vmgs=path.join(paths.machine,'state.vmgs');signal?.throwIfAborted();
  const disk=path.join(paths.machine,'system.vhdx'),original=fs.lstatSync(disk,{bigint:true}),firstBoot=s.prepared&&!s.installed&&original.size===4194304n;
  const recordBytes=readOriginalMetadataBytes(path.join(this.root,'current.json')),settingsBytes=readOriginalMetadataBytes(path.join(this.root,'settings.json'));
  if(JSON.stringify(JSON.parse(recordBytes.toString()))!==JSON.stringify(r)||JSON.stringify(JSON.parse(settingsBytes.toString()))!==JSON.stringify(s))throw Error('Original first-boot metadata changed');
  let diskFd:number|undefined,directLogFd:number|undefined;
  if(firstBoot){diskFd=fs.openSync(disk,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);const held=fs.fstatSync(diskFd,{bigint:true}),header=Buffer.alloc(8);if(held.dev!==original.dev||held.ino!==original.ino||held.size!==4194304n||held.nlink!==1n||fs.readSync(diskFd,header,0,8,0)!==8||header.toString('ascii')!=='vhdxfile'){fs.closeSync(diskFd);throw Error('Original blank VHDX required');}}
  try{
  // Retry default devices even when a previous blank boot saved failed entries.
  // Existing VMGS/TPM state is retained; installed/nonblank boots are unchanged.
  const firmware=['--uefi','firmware='+assets.firmware+(firstBoot?',default_boot_always_attempt':'')];
  const args=['--single-process','--hypervisor','whp','--hv',...firmware,'--processors',String(s.resources.cpuCount),'--memory',s.resources.memoryMiB+'M','--tpm','--secure-boot','--secure-boot-template','windows','--vmgs','file:'+path.toNamespacedPath(vmgs),'--smbios','type=1,manufacturer=Microsoft Corporation,product=Virtual Machine,uuid='+r.vmId,'--vmbus-scsi','id=scsi0','--disk','file:'+path.toNamespacedPath(path.join(paths.machine,'system.vhdx'))+',on=scsi0','--net','consomme','--gfx','--vnc-port',String(s.vncPort),'--com1','null','--com3','file='+path.toNamespacedPath(path.join(paths.machine,'openhcl.log')),'--guest-shutdown-action','exit'];
  // The installer is always read-only and never reattached after enrollment.
  if(!s.installed)args.push('--disk','file:'+path.toNamespacedPath(paths.image)+',dvd,on=scsi0','--disk','file:'+path.toNamespacedPath(path.join(paths.machine,'answer.iso'))+',dvd,on=scsi0');
  args.push('--vmbus-vsock-path','openvmm-v1.sock');
  if(firstBoot)args.push('--paused');
  const logPath=path.join(paths.machine,'engine.log');
  if(firstBoot)directLogFd=fs.openSync(logPath,fs.constants.O_CREAT|fs.constants.O_RDWR|fs.constants.O_APPEND,0o600);
  // The OS writes first-boot output directly: a blocked Electron event loop must
  // not delay the Worker's native resume/failure observations.
  const spawned=firstBoot?spawn(assets.engine,args,{cwd:this.deps.profile,windowsHide:true,stdio:['pipe',directLogFd!,directLogFd!]}):spawn(assets.engine,args,{cwd:this.deps.profile,windowsHide:true,stdio:'pipe'});
  if(!spawned.stdin){spawned.kill();throw Error('Original native engine input pipe unavailable');}
  const c:OwnedEngine=Object.assign(spawned,{stdin:spawned.stdin});
  const runningFile=path.join(paths.machine,'running.json'),runningJson=JSON.stringify({pid:c.pid,vmId:r.vmId,sshPort:s.sshPort,vncPort:s.vncPort});
  let launchFailure:Error|undefined;c.once('error',error=>{launchFailure=error;});c.stdin.on('error',()=>{});live.set(this.root,c);if(this.desktop||process.env.NODE_ENV==='development')sourceConsoleOwnership.set(c,{record:recordBytes,settings:settingsBytes,diskDev:original.dev,diskIno:original.ino});
  const log=firstBoot?undefined:fs.createWriteStream(logPath,{flags:'a',mode:0o600});if(log){c.stdout!.pipe(log,{end:false});c.stderr!.pipe(log,{end:false});}
  c.once('close',(code,signal)=>{
   console.info('[OpenVMM] Engine closed', {pid:c.pid,code,signal});
   if(live.get(this.root)===c)live.delete(this.root);log?.end();fs.writeFileSync(path.join(paths.machine,'engine-exit.json'),JSON.stringify({pid:c.pid,exitCode:code,at:Date.now()}),{mode:0o600});try{const st=fs.lstatSync(runningFile);if(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size<512&&fs.readFileSync(runningFile,'utf8')===runningJson)fs.unlinkSync(runningFile);}catch{};});
  if(c.pid)fs.writeFileSync(runningFile,runningJson,{mode:0o600});
  if(firstBoot){
   const assertBlank=()=>{
    // The fresh native ACL/process/peer proof precedes Resume. This short lease
    // uses only held identity and change-time guards, never another PowerShell.
    if(live.get(this.root)!==c||c.exitCode!==null||launchFailure||diskFd===undefined)throw Error('Original first-boot owner changed');
    const held=fs.fstatSync(diskFd,{bigint:true}),named=fs.lstatSync(disk,{bigint:true});
    if(!held.isFile()||held.nlink!==1n||named.isSymbolicLink()||held.dev!==original.dev||held.ino!==original.ino||held.dev!==named.dev||held.ino!==named.ino||fs.realpathSync(disk).toLowerCase()!==disk.toLowerCase()||!fs.readFileSync(path.join(this.root,'current.json')).equals(recordBytes)||!fs.readFileSync(path.join(this.root,'settings.json')).equals(settingsBytes))throw Error('Original first-boot disk or metadata changed');
    return held.size===4194304n;
   };
   const logIdentity=fs.fstatSync(directLogFd!,{bigint:true});
   const readEngineLog=()=>{
    const held=fs.fstatSync(directLogFd!,{bigint:true}),named=fs.lstatSync(logPath,{bigint:true});
    if(!held.isFile()||held.nlink!==1n||named.isSymbolicLink()||held.dev!==logIdentity.dev||held.ino!==logIdentity.ino||held.dev!==named.dev||held.ino!==named.ino||held.size>67108864n)throw Error('Original held engine log changed');
    const length=Math.min(16384,Number(held.size)),bytes=Buffer.alloc(length);if(fs.readSync(directLogFd!,bytes,0,length,Number(held.size)-length)!==length)throw Error('Original held engine log unavailable');return bytes.toString('utf8');
   };
   this.firstBootConsoleOwner=c;
   try {
    const result=await bootCustomerWindowsOpenVmmBlankDisk({child:c,enginePath:assets.engine,profile:this.deps.profile,sid:r.sid,port:s.vncPort,assertBlank,diskIdentity:original,recordBytes,settingsBytes,readEngineLog,signal});
    console.log(JSON.stringify({kind:'aglit-openvmm-first-boot-v1',pulses:result.pulses,diskWritten:result.diskWritten}));
   } finally { this.firstBootConsoleOwner=undefined; }
  }else{
   await new Promise<void>((resolve,reject)=>setTimeout(()=>launchFailure||c.exitCode!==null?reject(Error('OpenVMM launch failed; inspect private engine log')):resolve(),2500));
  }
  if(!firstBoot&&this.development&&process.argv.includes('--inspect-openvmm-control'))await this.inspectNativeCommandControl(c,r.vmId);
  }finally{if(directLogFd!==undefined)fs.closeSync(directLogFd);if(diskFd!==undefined)fs.closeSync(diskFd);}
 }
 async startHeadless(signal:AbortSignal){signal.throwIfAborted();await this.open('headless',signal);}
 async waitForGuestDesktop(signal:AbortSignal){const deadline=Date.now()+25*60*1000;while(Date.now()<deadline){signal.throwIfAborted();if(await this.readControlState()!=='running')throw Error('OpenVMM guest stopped during installation');try{const r=await this.ownerRecord();await this.runGuestProgram(this.settings().user,'',"[Console]::Write('ready')",{},{guestHardwareId:r.vmId,guestSid:null},15000,signal);return;}catch{signal.throwIfAborted();}await new Promise(r=>setTimeout(r,2000));}throw Error('OpenVMM Windows installation did not finish');}
 async stop(beforeStop?:()=>Promise<unknown>){
  await this.native();const r=await this.record();if(!r)return;
  const c=live.get(this.root);if(!c||c.exitCode!==null)return;
  await this.deps.assertConsent('stop-mini-computer',r.vmId);await beforeStop?.();
  const settings=this.settings();await this.ownedPaths();await this.native();
  if((await this.ownerRecord()).vmId!==r.vmId||live.get(this.root)!==c)throw Error('Original live OpenVMM owner required');
  console.info('[OpenVMM] Guest stop requested', {pid:c.pid,installed:settings.installed});
  // Before installation there is no authenticated guest shutdown service yet.
  // Use only this owner's existing engine pipe; keep disk, TPM and identity.
  const request=async()=>{
   if(settings.installed){await this.runGuestProgram(settings.user,'',"& shutdown.exe /s /t 0;[Console]::Write('shutdown-requested')",{},{guestHardwareId:r.vmId,guestSid:null},60000);return;}
   if(this.settings().installed||live.get(this.root)!==c||c.exitCode!==null||!c.stdin.writable)throw Error('Original installer engine required');
   await new Promise<void>((resolve,reject)=>c.stdin.write('quit\n',error=>error?reject(error):resolve()));
  };
  await new Promise<void>((resolve,reject)=>{
   let settled=false;
   const finish=(error?:Error)=>{if(settled)return;settled=true;clearTimeout(timer);c.off('close',closed);error?reject(error):resolve();};
   let requestFailure:Error|undefined;
   // A guest that never runs the shutdown (hung boot, dead sshd) used to leave the
   // engine running and the CLI unable to stop or restart it (Eglit, 2026-12-08).
   // After the graceful window, power off through this owner's engine pipe, then
   // end the engine process; disk, TPM and identity are kept either way.
   let forced:NodeJS.Timeout|undefined;
   const closed=()=>{if(forced)clearTimeout(forced);finish();},timer=setTimeout(()=>{
    console.warn('[OpenVMM] Guest shutdown timed out, requesting engine exit', {pid:c.pid});
    try{if(c.exitCode===null&&c.stdin?.writable)c.stdin.write('quit\n');}catch{/* Fall through to the process stop. */}
    forced=setTimeout(()=>{
     console.warn('[OpenVMM] Engine exit timed out, terminating process', {pid:c.pid});
     try{if(c.exitCode===null&&c.signalCode===null)c.kill();}catch{/* Reported below. */}
     forced=setTimeout(()=>finish(requestFailure??Error('Graceful OpenVMM shutdown remains unconfirmed')),15000);
    },30000);
   },180000);
   c.once('close',closed);
   if(c.exitCode!==null||c.signalCode!==null){finish();return;}
   void request().catch(error=>{requestFailure=error instanceof Error?error:Error('Original OpenVMM shutdown unavailable');});
  });
  // A later native boot must observe its own transport readiness.
  this.resumed=undefined;
 }

 async developmentInstallerConsole():Promise<CustomerWindowsInstallerConsoleContext>{
  if(process.env.NODE_ENV!=='development'||require('electron').app.isPackaged)throw Error('Source installer console required');
  return this.consoleContext(false);
 }
 async desktopConsole():Promise<CustomerWindowsInstallerConsoleContext>{
  if(!this.desktop)throw Error('Original Desktop VM owner required');
  return this.consoleContext(true);
 }
 async desktopSsh() {
  if(!this.desktop)throw Error('Original Desktop VM owner required');
  await this.native();
  await this.ownedPaths();
  const child=live.get(this.root);
  if(!child||child.exitCode!==null||child.signalCode!==null)throw Error('Original running OpenVMM guest required');
  for (const name of ['client', 'known_hosts']) readOriginalMetadataBytes(path.join(this.root,name));
  const args=this.sshArgs(this.settings().user,'').slice(0,-1).filter(argument=>argument!=='-T');
  return {executable:this.ssh,args:[
   '-o','GlobalKnownHostsFile=NUL','-o','IdentityAgent=none','-o','ForwardAgent=no',
   '-o','PasswordAuthentication=no','-o','KbdInteractiveAuthentication=no',...args,
  ]};
 }
 private async consoleContext(desktop:boolean):Promise<CustomerWindowsInstallerConsoleContext>{
  await this.native();const record=await this.ownerRecord(),settings=this.settings(),paths=await this.ownedPaths(),assets=await this.assetsVerified();
  const child=live.get(this.root),held=child&&sourceConsoleOwnership.get(child);
  if(desktop&&child&&this.firstBootConsoleOwner===child)throw new VmUserFacingError('Windows is starting. Retry after the initial boot hands off the console.');
  if((!desktop&&settings.installed)||!child||!held||!Number.isSafeInteger(child.pid)||child.exitCode!==null||child.signalCode!==null)throw Error('Original owned OpenVMM engine required');
  // First boot can change the install checkpoint while the display is open.
  // The listener must still belong to the same engine, disk, and original port.
  const portAtLaunch=JSON.parse(held.settings.toString()).vncPort;
  if(desktop&&portAtLaunch!==settings.vncPort)throw Error('Original OpenVMM console port changed');
  const directories=[this.deps.profile,this.root,paths.machine].map(file=>({file,stat:fs.lstatSync(file,{bigint:true})}));
  const cancel=new AbortController(),closed=()=>cancel.abort();child.once('close',closed);
  let released=false;
  const assertCurrent=()=>{
   this.deps.assertRuntime();
   if(released||cancel.signal.aborted||live.get(this.root)!==child||child.exitCode!==null||child.signalCode!==null)throw Error('Original installer console lease expired');
   for(const {file,stat} of directories){const now=fs.lstatSync(file,{bigint:true});if(!now.isDirectory()||now.isSymbolicLink()||now.dev!==stat.dev||now.ino!==stat.ino||fs.realpathSync(file).toLowerCase()!==file.toLowerCase())throw Error('Original installer console profile changed');}
   const disk=fs.lstatSync(path.join(paths.machine,'system.vhdx'),{bigint:true});
   const settingsMatch=desktop?this.settings().vncPort===portAtLaunch:readOriginalMetadataBytes(path.join(this.root,'settings.json')).equals(held.settings);
   if(!disk.isFile()||disk.isSymbolicLink()||disk.nlink!==1n||disk.dev!==held.diskDev||disk.ino!==held.diskIno||
     !readOriginalMetadataBytes(path.join(this.root,'current.json')).equals(held.record)||!settingsMatch)throw Error('Original installer console custody changed');
   this.assetHandle!.assertCurrent();
  };
  const dispose=()=>{if(released)return;released=true;child.off('close',closed);cancel.abort();};
  try{assertCurrent();return Object.freeze({enginePid:child.pid!,parentPid:process.pid,enginePath:fs.realpathSync(assets.engine),parentPath:fs.realpathSync(process.execPath),profile:fs.realpathSync(this.deps.profile),sid:record.sid,port:settings.vncPort,signal:cancel.signal,assertCurrent,dispose});}catch(error){dispose();throw error;}
 }
 async deleteComputer(){
  await this.native(false);
  if(this.booting||this.opening||live.get(this.root)?.exitCode===null)throw Error('Stop this employee before deletion');
  const record=await this.record();
  if(record){if(await this.readControlState()!=='stopped')throw Error('Original VM shutdown must be confirmed before deletion');}
  else await this.assertNeverCreated();
  await ensureCustomerWindowsPrivateDirectory(this.root);
  const original=fs.lstatSync(this.root);
  await this.native(false);
  const current=fs.lstatSync(this.root);
  if(original.dev!==current.dev||original.ino!==current.ino||fs.realpathSync(this.root).toLowerCase()!==this.root.toLowerCase())throw Error('Original private VM directory changed');
  await fs.promises.rm(this.root,{recursive:true});
 }
 async readResources():Promise<CustomerVmResourceState>{await this.ownerRecord();const s=this.settings();return{values:s.resources,limits:this.limits(),stopped:(await this.readControlState())==='stopped',editable:true,revision:s.revision};}
 async saveResources(value:unknown){await this.native();await this.ownerRecord();if(await this.readControlState()!=='stopped')throw Error('Stop original OpenVMM guest before changing resources');const s=this.settings(),v=parseCustomerVmResources(value,this.limits());if(v.display!==null)throw Error('Experimental display changes unavailable');s.resources=v;s.revision++;this.writeSettings(s);return this.readResources();}
 async readUpdatePreservation():Promise<Awaited<ReturnType<CustomerWindowsCustody['readUpdatePreservation']>>>{throw Error('OpenVMM release update preservation not qualified');}
 async growDisk(_additional:number,_signal:AbortSignal){throw Error('OpenVMM disk growth not qualified');}
}
