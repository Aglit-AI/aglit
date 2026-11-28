import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isCustomerHostRuntime} from '../../host-app/electron/customer-host-runtime';
import {isNativeCustomerWindowsPackageResources} from '../../host-app/electron/customer-host-package';
import {isAdmittedDesktopWindowsVm,type AdmittedDesktopWindowsVm} from './desktop-windows-vm-runtime';

export const windowsOpenVmmEngineSource='284127421030e1cc7c803183662b4287230e5f13';
const paths={
 engine:'windows-openvmm/openvmm.exe',firmware:'windows-openvmm/MSVM.fd',
 diskTool:'windows-openvmm/openvmm-img.exe',stateTool:'windows-openvmm/vmgstool.exe',proxy:'windows-openvmm/aglit-openvmm-proxy.exe',
 relay:'windows-openvmm/aglit-openvmm-relay.exe',sshArchive:'windows-openvmm/OpenSSH-Win64.zip',
 ssh:'windows-openvmm/openssh/ssh.exe',sftp:'windows-openvmm/openssh/sftp.exe',
 keygen:'windows-openvmm/openssh/ssh-keygen.exe',crypto:'windows-openvmm/openssh/libcrypto.dll',
 notices:'windows-openvmm/NOTICE.txt',
} as const;
type AssetName=keyof typeof paths;
type Asset=Readonly<{path:string;bytes:number;sha256:string}>;
export interface CustomerWindowsOpenVmmAssets {
 kind:'aglit-windows-openvmm-assets-v1';sourceCommit:string;
 engineSourceCommit:typeof windowsOpenVmmEngineSource;
 files:Readonly<Record<AssetName,Asset>>;
}
const object=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
/** Closed mirror of schema/windows-openvmm-assets.schema.json. Code metadata
 * cannot grant guest access, adopt a disk, or change its physical host binding. */
export function parseCustomerWindowsOpenVmmAssets(value:unknown):Readonly<CustomerWindowsOpenVmmAssets>{
 const fail=()=>{throw Error('Installed OpenVMM assets unavailable');};
 if(!object(value)||Object.keys(value).sort().join(',')!=='engineSourceCommit,files,kind,sourceCommit'||value.kind!=='aglit-windows-openvmm-assets-v1'||value.engineSourceCommit!==windowsOpenVmmEngineSource||typeof value.sourceCommit!=='string'||!/^[a-f0-9]{40}$/.test(value.sourceCommit)||!object(value.files)||Object.keys(value.files).sort().join(',')!==Object.keys(paths).sort().join(','))return fail();
 const files={} as Record<AssetName,Asset>;
 for(const name of Object.keys(paths) as AssetName[]){
  const asset=value.files[name];
  if(!object(asset)||Object.keys(asset).sort().join(',')!=='bytes,path,sha256'||asset.path!==paths[name]||typeof asset.bytes!=='number'||!Number.isSafeInteger(asset.bytes)||asset.bytes<1||asset.bytes>128*1024**2||typeof asset.sha256!=='string'||!/^[a-f0-9]{64}$/.test(asset.sha256))return fail();
  files[name]=Object.freeze({path:paths[name],bytes:asset.bytes,sha256:asset.sha256});
 }
 return Object.freeze({kind:'aglit-windows-openvmm-assets-v1',sourceCommit:value.sourceCommit,engineSourceCommit:windowsOpenVmmEngineSource,files:Object.freeze(files)});
}
// NTFS change-time advances when Windows loads the engine image even though its
// bytes and identity remain unchanged. Check those bytes on every admission;
// creation-time, file identity, size and modification-time must also stay fixed.
const stamp=(s:fs.Stats)=>[s.dev,s.ino,s.nlink,s.size,s.mtimeMs,s.birthtimeMs].join(':');
export function openCustomerWindowsOpenVmmAssets(resourceRoot=process.resourcesPath,desktop?:AdmittedDesktopWindowsVm){
 if(process.platform!=='win32'||process.arch!=='x64'||(desktop?(!isAdmittedDesktopWindowsVm(desktop)||resourceRoot!==process.resourcesPath):!isCustomerHostRuntime()))throw Error('Installed Windows x64 Host required');
 const root=resourceRoot,held:{file:string;fd:number;stamp:string;sha256:string}[]=[];
 const open=(relative:string,limit:number)=>{
  const file=path.join(root,...relative.split('/'));
  for(let at=file;;at=path.dirname(at)){const s=fs.lstatSync(at);if(s.isSymbolicLink()||fs.realpathSync(at).toLowerCase()!==at.toLowerCase())throw Error('Canonical installed OpenVMM assets required');if(at===path.dirname(at))break;}
  const named=fs.lstatSync(file),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{
   const s=fs.fstatSync(fd);if(!s.isFile()||s.nlink<1||s.nlink!==1&&(desktop||!isNativeCustomerWindowsPackageResources(root))||s.size<1||s.size>limit||stamp(s)!==stamp(named))throw Error('Bounded installed OpenVMM assets required');
   const bytes=fs.readFileSync(fd),sha256=createHash('sha256').update(bytes).digest('hex');
   if(stamp(fs.fstatSync(fd))!==stamp(s))throw Error('Installed OpenVMM assets changed');
   held.push({file,fd,stamp:stamp(s),sha256});return{file,bytes,sha256};
  }catch(error){fs.closeSync(fd);throw error;}
 };
 let closed=false;
 const close=()=>{closed=true;for(const row of held.splice(0))fs.closeSync(row.fd);};
 try{
  const entry=desktop?undefined:JSON.parse(open('customer-host-entry.json',16384).bytes.toString('utf8'));
  if(!desktop&&(entry?.kind!=='aglit-customer-controller-entry-v1'||typeof entry.sourceCommit!=='string'||!/^[a-f0-9]{40}$/.test(entry.sourceCommit)))throw Error('Installed Host source required');
  const manifest=open('windows-openvmm-assets.json',16384),descriptor=parseCustomerWindowsOpenVmmAssets(JSON.parse(manifest.bytes.toString('utf8')));
  desktop?.assertFile('windows-openvmm-assets.json',manifest.bytes);
  if(descriptor.sourceCommit!==(desktop?.sourceCommit??entry.sourceCommit))throw Error('OpenVMM assets belong to another package source');
  const admitted={} as Record<AssetName,string>;
  for(const name of Object.keys(paths) as AssetName[]){const row=open(paths[name],128*1024**2),expected=descriptor.files[name];if(desktop)desktop.assertFile(paths[name],row.bytes);
   else if(row.bytes.length!==expected.bytes||row.sha256!==expected.sha256)throw Error('Installed OpenVMM bytes changed');admitted[name]=row.file;}
  const assertCurrent=()=>{
   if(closed||held.length!==Object.keys(paths).length+(desktop?1:2))throw Error('Installed OpenVMM assets closed');
   for(const row of held){if(stamp(fs.fstatSync(row.fd))!==row.stamp||stamp(fs.lstatSync(row.file))!==row.stamp||createHash('sha256').update(fs.readFileSync(row.file)).digest('hex')!==row.sha256||stamp(fs.fstatSync(row.fd))!==row.stamp||stamp(fs.lstatSync(row.file))!==row.stamp)throw Error('Installed OpenVMM assets changed');}
  };
  assertCurrent();return{descriptor,paths:Object.freeze(admitted),assertCurrent,close};
 }catch(error){close();throw error;}
}
