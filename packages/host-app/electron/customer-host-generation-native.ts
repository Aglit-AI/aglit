import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {execFile,execFileSync} from 'node:child_process';
import {ensureCustomerWindowsPrivateDirectory} from './customer-windows-guest-custody';
import {customerWindowsPowerShell} from '../../desktop-app/electron/customer-windows-native';
import {isPrivateCustomerProfile} from '../../desktop-app/electron/customer-host-package';
import {parseReceipt,type ReleaseReceipt} from '../../../scripts/deploy/github-package-contract.cjs';
import {hostGenerationDenied,parseHostGenerationCurrent,type HostGenerationCurrent} from './customer-host-generation-contract';
import {verifyHostGenerationClosure} from './customer-host-generation-closure';

export const generationHash=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');
export const generationCanonical=(value:string)=>process.platform==='win32'?value.toLowerCase():value;
export const generationStamp=(s:fs.Stats)=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs,s.uid,s.gid,s.mode,s.nlink].join(':');
export function generationRead(file:string,maximum=65536):Buffer {
  const before=fs.lstatSync(file);
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<1||before.size>maximum||generationCanonical(fs.realpathSync(file))!==generationCanonical(path.resolve(file))||process.platform==='darwin'&&(before.uid!==process.getuid?.()||(before.mode&0o022)))throw hostGenerationDenied();
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{if(generationStamp(fs.fstatSync(fd))!==generationStamp(before))throw hostGenerationDenied();const bytes=fs.readFileSync(fd);if(bytes.length!==before.size||generationStamp(fs.fstatSync(fd))!==generationStamp(before)||generationStamp(fs.lstatSync(file))!==generationStamp(before))throw hostGenerationDenied();return bytes;}finally{fs.closeSync(fd);}
}
/** Capabilities/catalogs need private file ACLs as well as private parents. */
export function generationPrivateRead(file:string,maximum=16384):Buffer{
  const before=fs.lstatSync(file);if(process.platform==='darwin'&&(before.mode&0o077))throw hostGenerationDenied();
  if(process.platform==='win32'){
    const code=String.raw`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$acl=Get-Acl -LiteralPath $r.file;if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Original private record required'};foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private record ACL required'}};[Console]::Write('private')`;
    const result=execFileSync(customerWindowsPowerShell(),['-NoLogo','-NoProfile','-NonInteractive','-Command',code],{input:JSON.stringify({file}),encoding:'utf8',timeout:10000,maxBuffer:1024,windowsHide:true,stdio:['pipe','pipe','ignore']}).trim();if(result!=='private')throw hostGenerationDenied();
  }
  const bytes=generationRead(file,maximum);if(generationStamp(fs.lstatSync(file))!==generationStamp(before))throw hostGenerationDenied();return bytes;
}
export async function generationDirectory(directory:string,requireNew=false):Promise<void>{
  if(process.platform==='win32'){await ensureCustomerWindowsPrivateDirectory(directory,requireNew);return;}
  try{fs.mkdirSync(directory,{mode:0o700});}catch(error){if(requireNew||(error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
  const s=fs.lstatSync(directory);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid?.()||(s.mode&0o077)||fs.realpathSync(directory)!==directory)throw hostGenerationDenied();
}
export const generationRoot=(profile:string)=>path.join(profile,'host-generations');
export const generationDirectoryFor=(profile:string,source:string)=>{if(!/^[a-f0-9]{40}$/.test(source))throw hostGenerationDenied();return path.join(generationRoot(profile),source);};
export const generationApplication=(profile:string,source:string)=>path.join(generationDirectoryFor(profile,source),process.platform==='darwin'?'Aglit AI.app':'app');
export const generationExecutable=(profile:string,source:string)=>path.join(generationApplication(profile,source),process.platform==='darwin'?'Contents/MacOS/Aglit AI':'Aglit AI.exe');
export const generationResources=(profile:string,source:string)=>path.join(generationApplication(profile,source),process.platform==='darwin'?'Contents/Resources':'resources');
export async function generationNative(program:string,args:string[],input?:string,timeout=30000,includeDiagnostic=false):Promise<string>{
  const env:NodeJS.ProcessEnv={PATH:process.platform==='darwin'?'/usr/bin:/bin:/usr/sbin:/sbin':path.win32.join(process.env.SystemRoot!,'System32')};
  for(const key of ['HOME','USER','LOGNAME','SystemRoot','USERPROFILE','APPDATA','LOCALAPPDATA','ProgramData','TEMP','TMP'])if(process.env[key]!==undefined)env[key]=process.env[key];
  return new Promise((resolve,reject)=>{const child=execFile(program,args,{env,timeout,maxBuffer:65536,windowsHide:true},(error,stdout,stderr)=>error?reject(hostGenerationDenied()):resolve((String(stdout)+(includeDiagnostic?'\n'+String(stderr):'')).trim()));child.stdin?.on('error',()=>{});child.stdin?.end(input);});
}
/** Native birth + actual image + local principal; no PID/name alone grants admission. */
export async function generationProcess(pid:number,executable:string):Promise<string>{
  if(!Number.isSafeInteger(pid)||pid<2||generationCanonical(fs.realpathSync(executable))!==generationCanonical(executable))throw hostGenerationDenied();
  if(process.platform==='darwin'){
    const owner=await generationNative('/bin/ps',['-p',String(pid),'-o','uid=']),image=await generationNative('/bin/ps',['-p',String(pid),'-o','comm=']),birth=await generationNative('/bin/ps',['-p',String(pid),'-o','lstart=']);
    if(owner!==String(process.getuid?.())||image!==executable||!birth||birth.length>128)throw hostGenerationDenied();return birth;
  }
  const code=String.raw`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$r.pid);$o=Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid;if(!$p -or $o.ReturnValue -ne 0 -or $o.Sid -cne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value -or $p.ExecutablePath -ine $r.executable){throw 'Original native process required'};[Console]::Write(([Diagnostics.Process]::GetProcessById([int]$r.pid).StartTime.ToUniversalTime().Ticks.ToString()))`;
  const birth=await generationNative(customerWindowsPowerShell(),['-NoLogo','-NoProfile','-NonInteractive','-Command',code],JSON.stringify({pid,executable}));if(!/^\d{15,20}$/.test(birth))throw hostGenerationDenied();return birth;
}
export async function generationPublisher(profile:string,receipt:ReleaseReceipt):Promise<void>{
  const application=generationApplication(profile,receipt.sourceCommit),executable=generationExecutable(profile,receipt.sourceCommit);
  if(process.platform==='darwin'){
    await generationNative('/usr/bin/codesign',['--verify','--deep','--strict','--all-architectures','-R','=anchor apple generic and identifier "ai.aglit.desktop" and certificate leaf[subject.OU] = "8DVJD3J343"',application],undefined,120000);
    const assessment=await generationNative('/usr/sbin/spctl',['--assess','--type','execute','--verbose=2',application],undefined,120000,true);
    if(!assessment.includes('source=Notarized Developer ID'))throw hostGenerationDenied();
  }else{
    if(!receipt.publisher||receipt.windowsSigningPolicy)throw hostGenerationDenied();
    const code=String.raw`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$s=Get-AuthenticodeSignature -LiteralPath $r.file;if($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -cne $r.subject -or $s.SignerCertificate.Thumbprint.ToUpperInvariant() -cne $r.thumbprint){throw 'Exact publisher required'};[Console]::Write('admitted')`;
    if(await generationNative(customerWindowsPowerShell(),['-NoLogo','-NoProfile','-NonInteractive','-Command',code],JSON.stringify({file:executable,subject:receipt.publisher.subject,thumbprint:receipt.publisher.certificateThumbprint}))!=='admitted')throw hostGenerationDenied();
  }
}
export function generationReceipt(profile:string,source:string):ReleaseReceipt{
  const receipt=parseReceipt(JSON.parse(generationRead(path.join(generationDirectoryFor(profile,source),'receipt.json')).toString('utf8')));
  if(receipt.package!=='host-app'||receipt.sourceCommit!==source||receipt.platform!==(process.platform==='darwin'?'mac':'win'))throw hostGenerationDenied();return receipt;
}
export async function admitGeneration(profile:string,source:string,receiptSha256:string,resourcesSha256:string):Promise<ReleaseReceipt>{
  if(!isPrivateCustomerProfile(profile))throw hostGenerationDenied();
  for(const directory of [generationRoot(profile),generationDirectoryFor(profile,source)]){
    if(process.platform==='win32')await ensureCustomerWindowsPrivateDirectory(directory);else{const s=fs.lstatSync(directory);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid?.()||(s.mode&0o077)||fs.realpathSync(directory)!==directory)throw hostGenerationDenied();}
  }
  const receipt=generationReceipt(profile,source);if(generationHash(JSON.stringify(receipt))!==receiptSha256)throw hostGenerationDenied();
  if(process.platform==='win32')await verifyHostGenerationClosure(generationDirectoryFor(profile,source),generationApplication(profile,source),receipt);
  const entry=JSON.parse(generationRead(path.join(generationResources(profile,source),'customer-host-entry.json'),16384).toString('utf8'));
  // Public Host generation admission never relabels an internal managed-only artifact.
  if(!((entry.kind==='aglit-customer-controller-entry-v1'&&receipt.hostUpdateProtocol==='warm-generation-v1')||(entry.kind==='aglit-customer-controller-entry-v2'&&entry.setupSource==='official-vendor-image'&&receipt.platform==='mac'&&receipt.hostUpdateProtocol==='warm-generation-v2'))||entry.sourceCommit!==source||entry.version!==receipt.version||entry.hostUpdateProtocol!==receipt.hostUpdateProtocol||Object.hasOwn(entry,'buildFlavor'))throw hostGenerationDenied();
  const proofBytes=generationRead(path.join(generationDirectoryFor(profile,source),'resources.json'));if(generationHash(proofBytes)!==resourcesSha256)throw hostGenerationDenied();
  const proof=JSON.parse(proofBytes.toString('utf8'));
  if(!proof||typeof proof!=='object'||Array.isArray(proof)||Object.keys(proof).sort().join(',')!=='appAsarSha256,entrySha256,kind'||proof.kind!=='aglit-host-generation-resources-v1'||typeof proof.appAsarSha256!=='string'||typeof proof.entrySha256!=='string'||!/^([a-f0-9]{64})$/.test(proof.appAsarSha256)||!/^([a-f0-9]{64})$/.test(proof.entrySha256)||
    proof.entrySha256!==generationHash(generationRead(path.join(generationResources(profile,source),'customer-host-entry.json'),16384))||proof.appAsarSha256!==generationHash(generationRead(path.join(generationResources(profile,source),'app.asar'),128*1024**2)))throw hostGenerationDenied();
  await generationPublisher(profile,receipt);return receipt;
}
export function currentGeneration(profile:string):{value:HostGenerationCurrent;bytes:Buffer}|undefined{
  const file=path.join(profile,'host-generation-current.json');
  try{const bytes=generationPrivateRead(file,16384);return{value:parseHostGenerationCurrent(JSON.parse(bytes.toString('utf8'))),bytes};}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
}
export function commitGeneration(profile:string,value:HostGenerationCurrent,expected:Buffer|undefined):void{
  parseHostGenerationCurrent(value);if(!isPrivateCustomerProfile(profile))throw hostGenerationDenied();const before=currentGeneration(profile);
  if(Boolean(before)!==Boolean(expected)||before&&expected&&!before.bytes.equals(expected))throw hostGenerationDenied();
  const destination=path.join(profile,'host-generation-current.json'),temporary=path.join(profile,'.host-generation-'+randomUUID());
  const fd=fs.openSync(temporary,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
  try{fs.writeFileSync(fd,JSON.stringify(value)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  // The original owner retains the only admission lease across this comparison/rename.
  const again=currentGeneration(profile);if(Boolean(again)!==Boolean(expected)||again&&expected&&!again.bytes.equals(expected))throw hostGenerationDenied();
  fs.renameSync(temporary,destination);
  if(process.platform==='darwin'){const parent=fs.openSync(profile,fs.constants.O_RDONLY);try{fs.fsyncSync(parent);}finally{fs.closeSync(parent);}}
}
