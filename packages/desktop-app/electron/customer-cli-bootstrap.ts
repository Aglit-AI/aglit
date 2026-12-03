import fs from 'node:fs';
import path from 'node:path';
import {createHash,createPublicKey,verify,randomUUID} from 'node:crypto';
import {app} from 'electron';
import {getMacDevelopmentSourceCapability} from '../controller-support/customer-mac-development-capability';
import {getWindowsDevelopmentSourceCapability} from '../controller-support/customer-windows-development-capability';
import {archiveName,descriptorName,parseCustomerCliBootstrap,type CustomerCliBootstrap} from '../../host-setup-shared/src/contracts/customer-cli-bootstrap.cjs';
import {createDesktopMacCliBootstrap,desktopCliTreeName} from '../../host-setup-shared/src/contracts/desktop-mac-cli-bootstrap.cjs';
import {isCustomerHostRuntime} from '../controller-support/customer-host-runtime';
import {isAdmittedMacVmRuntime,type AdmittedMacStoreRuntime} from './customer-mac-store-runtime';

import {isAdmittedDesktopWindowsVm,type AdmittedDesktopWindowsVm} from './desktop-windows-vm-runtime';

export type CustomerCliBootstrapArtifact = Readonly<{file:string;sha256:string;cliBootstrap:CustomerCliBootstrap}>;
const stamp=(s:fs.Stats)=>[s.dev,s.ino,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
/** Only resources of the original admitted Host, never renderer-selected paths. */
export async function customerCliBootstrapResource(desktopVm?:Readonly<AdmittedMacStoreRuntime>|AdmittedDesktopWindowsVm, destination?:string):Promise<CustomerCliBootstrapArtifact> {
  const capability=process.platform==='darwin'?getMacDevelopmentSourceCapability():getWindowsDevelopmentSourceCapability();
  if(capability)return sourceCliBootstrap(capability);
  const windowsDesktop = isAdmittedDesktopWindowsVm(desktopVm) ? desktopVm : undefined;
  if (!windowsDesktop && !isCustomerHostRuntime() && !(isAdmittedMacVmRuntime(desktopVm) && desktopVm.mode==='desktop')) throw Error('Original native VM package required');
  const resources = app.isPackaged===false&&process.env.AGLIT_LOCAL_DESKTOP_VM==='1'&&isAdmittedMacVmRuntime(desktopVm)&&desktopVm.mode==='desktop'
    ? desktopVm.bootstrapResources : process.resourcesPath;
  const manifest = path.join(resources,descriptorName);
  let file = path.join(resources,archiveName);
  const metadata = fs.lstatSync(manifest);
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.nlink !== 1 || metadata.size < 1 || metadata.size > 4096)
    throw Error('Packaged CLI bootstrap descriptor required');
  const before = stamp(metadata), manifestBytes = fs.readFileSync(manifest);
  windowsDesktop?.assertFile(descriptorName,manifestBytes);
  const descriptor = parseCustomerCliBootstrap(JSON.parse(manifestBytes.toString('utf8')));
  if (stamp(fs.lstatSync(manifest)) !== before) throw Error('CLI bootstrap descriptor changed');
  const tree = path.join(resources, desktopCliTreeName);
  if (destination && isAdmittedMacVmRuntime(desktopVm) && desktopVm.mode==='desktop' && fs.existsSync(tree)) {
    const created = createDesktopMacCliBootstrap(tree);
    for (const key of ['archiveBytes','archiveSha256','treeSha256','expandedBytes','fileCount'] as const)
      if (created.descriptor[key] !== descriptor[key]) throw Error('Packaged Desktop CLI bootstrap tree changed');
    const temporary = destination+'.'+randomUUID()+'.partial';
    await fs.promises.writeFile(temporary,created.archive,{flag:'wx',mode:0o600});
    try{await fs.promises.link(temporary,destination)}
    catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error}
    finally{await fs.promises.unlink(temporary)}
    file = destination;
  }
  const stat = fs.lstatSync(file), original = stamp(stat);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size !== descriptor.archiveBytes)
    throw Error('Packaged CLI bootstrap archive required');
  const hash=createHash('sha256');for await(const bytes of fs.createReadStream(file))hash.update(bytes);
  if (hash.digest('hex') !== descriptor.archiveSha256 || stamp(fs.lstatSync(file)) !== original)
    throw Error('CLI bootstrap archive changed');
  return Object.freeze({file,sha256:descriptor.archiveSha256,cliBootstrap:descriptor});
}
async function sourceCliBootstrap(capability:Readonly<{sessionId:string;port:number;publicKey:string}>):Promise<CustomerCliBootstrapArtifact>{
  const response=await fetch('http://127.0.0.1:'+capability.port+'/cli-bootstrap',{
    headers:{'x-aglit-host-source-session':capability.sessionId},redirect:'error',signal:AbortSignal.timeout(300000),
  });
  if(!response.ok||!response.body)throw Error('Original signed CLI bootstrap source unavailable');
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;
  try{for(;;){const result=await reader.read();if(result.done)break;size+=result.value.length;if(size>96*1024**2){await reader.cancel();throw Error('Bounded CLI source required')}chunks.push(result.value)}}finally{reader.releaseLock()}
  const envelope=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(!envelope||Object.keys(envelope).sort().join(',')!=='payload,signature'||typeof envelope.payload!=='string'||typeof envelope.signature!=='string')throw Error('Signed CLI source required');
  const payload=Buffer.from(envelope.payload),signature=Buffer.from(envelope.signature,'base64');
  const key=createPublicKey({key:Buffer.from(capability.publicKey,'base64'),format:'der',type:'spki'});
  if(key.asymmetricKeyType!=='ed25519'||signature.length!==64||signature.toString('base64')!==envelope.signature||!verify(null,payload,key,signature))throw Error('CLI source signature changed');
  const source=JSON.parse(payload.toString('utf8'));
  if(!source||Object.keys(source).sort().join(',')!=='archive,descriptor,kind,session'||source.kind!=='aglit-host-cli-bootstrap-v1'||source.session!==capability.sessionId||typeof source.archive!=='string')throw Error('Original CLI source session required');
  const descriptor=parseCustomerCliBootstrap(source.descriptor),bytes=Buffer.from(source.archive,'base64');
  if(bytes.toString('base64')!==source.archive||bytes.length!==descriptor.archiveBytes||createHash('sha256').update(bytes).digest('hex')!==descriptor.archiveSha256)throw Error('CLI source archive changed');
  const root=path.join(app.getPath('userData'),'source-cli-bootstrap');
  await fs.promises.mkdir(root,{mode:0o700,recursive:true});
  const st=await fs.promises.lstat(root);
  if(!st.isDirectory()||st.isSymbolicLink()||await fs.promises.realpath(root)!==root)throw Error('Original Host source directory required');
  if(process.platform==='darwin'&&(st.uid!==process.getuid?.()||(st.mode&0o077)))throw Error('Private Host source directory required');
  const file=path.join(root,descriptor.archiveSha256+'.zip');
  if(!fs.existsSync(file)){
    const temporary=path.join(root,randomUUID()+'.partial');await fs.promises.writeFile(temporary,bytes,{flag:'wx',mode:0o600});
    try{await fs.promises.link(temporary,file);}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error}finally{await fs.promises.unlink(temporary)}
  }
  const original=await fs.promises.lstat(file);
  if(!original.isFile()||original.isSymbolicLink()||original.nlink!==1||original.size!==bytes.length||createHash('sha256').update(await fs.promises.readFile(file)).digest('hex')!==descriptor.archiveSha256)throw Error('Original CLI source archive required');
  return Object.freeze({file,sha256:descriptor.archiveSha256,cliBootstrap:descriptor});
}
export async function acquireCustomerCliBootstrap(directory:string,assertLive:()=>Promise<unknown>):Promise<CustomerCliBootstrapArtifact> {
  await assertLive();const source=await customerCliBootstrapResource();
  const file=path.join(directory,archiveName);await fs.promises.copyFile(source.file,file,fs.constants.COPYFILE_EXCL);await fs.promises.chmod(file,0o600);
  const bytes=await fs.promises.readFile(file);await assertLive();
  if (bytes.length!==source.cliBootstrap.archiveBytes||createHash('sha256').update(bytes).digest('hex')!==source.sha256)
    throw Error('Original CLI bootstrap copy changed');
  return Object.freeze({...source,file});
}
