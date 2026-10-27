import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { container } from 'tsyringe';
import { PathManager } from '../../../utils/path-manager';
import { FileStorageManager } from '../file-storage-manager';
import { readCustomerGuestLocalOwner, matchesCustomerGuestLocalConfigurationReceipt } from '../../user/customer-guest-local-owner';
import { CustomerWindowsInferenceCustody } from '../../../../../electron/customer-windows-inference-custody';
import { assertCustomerNativeBrowserSession } from './customer-native-browser-client';
import { customerNativePublicAssetsSource, customerNativePublicAssetsGuardCount } from '../../../../../../host-setup-shared/src/contracts/customer-native-public-assets';

const reviewed = Object.freeze({ version:'26.1023.6123.0', plugin:'26.1023.50603', files:[
  {path:'cua_node/bin/node_modules/@oai/browser-desktop/scripts/browser-service.mjs',bytes:2110036,sha256:'0c1cb5b13bbe6ae70cea751740e537885a12d53cd076c864cd9154ef6e86e3bb'},
  {path:'plugins/openai-bundled/plugins/chrome/extension-host/windows/x64/extension-host.exe',bytes:879408,sha256:'e3e1f3bd7400f1f2e2be8cb1c7dfcea50c05ebdb20b38efcf2813f5701c69286'},
  {path:'plugins/openai-bundled/plugins/chrome/scripts/installManifest.mjs',bytes:12864,sha256:'bc31a6d7de43e96042fcce584bfd6bbb5be9a270b2e5034fdc957c1e909322a2'},
  {path:'plugins/openai-bundled/plugins/chrome/scripts/browser-client.mjs',bytes:170160,sha256:'40c6c39d09aac12feb20fdab28d219b02e42c76a59e3cc5d1a814a8cf3976da5'},
] });
const digest = (value:Buffer|string) => createHash('sha256').update(value).digest('hex');
const worker = customerNativePublicAssetsSource + String.raw`
let input='';process.stdin.setEncoding('utf8');process.stdin.on('data',value=>{input+=value;if(input.length>16384)process.exit(1)});
process.stdin.on('end',()=>{try{
 const result=prepareCustomerNativePublicAssets(JSON.parse(input));
 if(result.prepared!==true||result.pluginVersion!=='26.1023.50603'||result.credentialFilesCreated!==false||result.nativeRuntimeHandoff!=='unverified')throw Error();
 process.stdout.write(JSON.stringify({state:'prepared',pluginVersion:result.pluginVersion}));
}catch{process.stdout.write(JSON.stringify({state:'failed',stage:customerNativePublicAssetsStage,guard:customerNativePublicAssetsGuard}));process.exitCode=1}});
`;
/** Source and hash are compiled together; neither tool input nor a receipt can
 * choose a program. A prepared receipt grants no native action or OS permission. */
export const customerWindowsNativePublicAssetWorkerSha256 = digest(worker);

const vendorProbe = String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$packages=@(Get-AppxPackage -Name 'OpenAI.Codex')
if($packages.Count -ne 1 -or $packages[0].Status -ne 'Ok' -or $packages[0].SignatureKind -ne 'Store' -or $packages[0].Publisher -cne 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B' -or $packages[0].Version.ToString() -cne '26.1023.6123.0' -or $packages[0].PackageFamilyName -cne 'OpenAI.Codex_2p2nqsd0c76g0'){
 [Console]::Write('{"state":"unsupported"}');exit
}
$package=$packages[0];$expected=Join-Path (Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'WindowsApps') $package.PackageFullName
if($package.InstallLocation -ine $expected){throw 'Canonical registered native Store root required'}
$resources=Join-Path $expected 'app\resources'
foreach($row in $r.files){
 $file=Join-Path $resources ($row.path.Replace('/','\'));$item=Get-Item -LiteralPath $file -Force
 if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -ne $row.bytes -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -cne $row.sha256){[Console]::Write('{"state":"unsupported"}');exit}
}
foreach($name in @('unified-computer-use','chrome')){
 $file=Join-Path $resources ('plugins\openai-bundled\plugins\'+$name+'\.codex-plugin\plugin.json')
 $item=Get-Item -LiteralPath $file -Force
 if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -lt 1 -or $item.Length -gt 65536){throw 'Bounded native plugin manifest required'}
 $manifest=Get-Content -LiteralPath $file -Raw|ConvertFrom-Json
 if($manifest.name -cne $name -or $manifest.version -cne '26.1023.50603'){[Console]::Write('{"state":"unsupported"}');exit}
}
[pscustomobject]@{state='reviewed';resources=$resources;packageFullName=$package.PackageFullName;version=$package.Version.ToString()}|ConvertTo-Json -Compress
`;

// The child cannot receive its input until it belongs to this finite Job.
// Closing this runner on cancellation closes the Job and only its new subtree.
const runWorker = String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
Add-Type -TypeDefinition @'
using System;using System.Runtime.InteropServices;
public static class NativeAssetsJob {
 [StructLayout(LayoutKind.Sequential)] struct Basic {public long a,b;public uint flags;public UIntPtr c,d;public uint e;public UIntPtr f;public uint g,h;}
 [StructLayout(LayoutKind.Sequential)] struct Io {public ulong a,b,c,d,e,f;}
 [StructLayout(LayoutKind.Sequential)] struct Extended {public Basic basic;public Io io;public UIntPtr a,b,c,d;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attributes,string name);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int kind,IntPtr value,uint size);
 [DllImport("kernel32.dll",SetLastError=true)] public static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
 [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr value);
 public static IntPtr Create(){IntPtr job=CreateJobObject(IntPtr.Zero,null);if(job==IntPtr.Zero)throw new Exception();var value=new Extended();value.basic.flags=0x2000;int size=Marshal.SizeOf(typeof(Extended));IntPtr memory=Marshal.AllocHGlobal(size);try{Marshal.StructureToPtr(value,memory,false);if(!SetInformationJobObject(job,9,memory,(uint)size)){CloseHandle(job);throw new Exception();}return job;}finally{Marshal.FreeHGlobal(memory);}}
}
'@
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'file,input,node,nodeBytes,nodeSha256,sha256'){throw 'Closed native asset worker required'}
foreach($entry in @(@{file=$r.file;sha=$r.sha256;bytes=0},@{file=$r.node;sha=$r.nodeSha256;bytes=$r.nodeBytes})){
 $item=Get-Item -LiteralPath $entry.file -Force
 if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or ($entry.bytes -and $item.Length -ne $entry.bytes) -or (Get-FileHash -LiteralPath $entry.file -Algorithm SHA256).Hash.ToLowerInvariant() -cne $entry.sha){throw 'Fixed native asset worker bytes required'}
}
$job=[NativeAssetsJob]::Create();$process=[Diagnostics.Process]::new();$started=$false
try{
 $process.StartInfo.FileName=$r.node;$process.StartInfo.Arguments='"'+$r.file+'"';$process.StartInfo.UseShellExecute=$false;$process.StartInfo.CreateNoWindow=$true
 $process.StartInfo.WorkingDirectory=[IO.Path]::GetDirectoryName($r.file)
 $process.StartInfo.RedirectStandardInput=$true;$process.StartInfo.RedirectStandardOutput=$true;$process.StartInfo.RedirectStandardError=$true
 if(!$process.Start()){throw 'Native asset worker unavailable'};$started=$true
 if(![NativeAssetsJob]::AssignProcessToJobObject($job,$process.Handle)){throw 'Owned native worker Job required'}
 $output=$process.StandardOutput.ReadToEndAsync();$errors=$process.StandardError.ReadToEndAsync()
 $process.StandardInput.Write($r.input);$process.StandardInput.Close()
 if(!$process.WaitForExit(35000)){throw 'Native asset worker deadline'}
 $text=$output.GetAwaiter().GetResult();[void]$errors.GetAwaiter().GetResult()
 if($text.Length -gt 4096){throw 'Closed native worker output required'}
 [Console]::Write($text)
}finally{
 [void][NativeAssetsJob]::CloseHandle($job)
 if($started -and !$process.HasExited){try{$process.Kill();$process.WaitForExit(5000)|Out-Null}catch{}}
 $process.Dispose()
}
`;

export type CustomerWindowsNativeAssetsReceipt = Readonly<{
  kind:'aglit-customer-windows-native-assets-receipt-v1';operationId:string;agentId:string;sessionId:string;
  ownerSha256:string;workerSha256:string;reviewedVendorVersion:'26.1023.6123.0';reviewedPluginVersion:'26.1023.50603';
  state:'prepared'|'unsupported'|'failed';toolVerification:'not-performed';nativeRuntimeHandoff:'unverified';
  recordedAt:string;stage?:number;guard?:number;
}>;
export class CustomerWindowsNativeAssetMigrationError extends Error {
  constructor(readonly reason:'unsupported-vendor'|'owner-or-session-unavailable'|'worker-failed',readonly receipt?:CustomerWindowsNativeAssetsReceipt){
    super(reason==='unsupported-vendor'?'The installed official Codex native asset version requires review.':
      reason==='worker-failed'?'Native public asset preparation failed; existing permissions and unknown configuration were preserved.':'Original native Guest session authority is unavailable.');
  }
}
type Vendor = {state:'reviewed';resources:string;packageFullName:string;version:'26.1023.6123.0'};
let pending: {key:string;promise:Promise<CustomerWindowsNativeAssetsReceipt>} | undefined;

function powerShell(script:string,input:unknown,signal:AbortSignal,maximumMs:number):Promise<string>{
  const root=process.env.SystemRoot;
  if(!root||!path.win32.isAbsolute(root)||/[\r\n]/.test(root))throw Error('Native Windows system required');
  const env:NodeJS.ProcessEnv={SystemRoot:root,windir:root,PATH:path.win32.join(root,'System32'),
    USERPROFILE:process.env.USERPROFILE,LOCALAPPDATA:process.env.LOCALAPPDATA,APPDATA:process.env.APPDATA,
    AGLIT_LOCAL_GUEST:'1',AGLIT_USER_DATA_PATH:PathManager.getUserDataPath()};
  return new Promise((resolve,reject)=>{
    const child=spawn(path.win32.join(root,'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',script],{env,windowsHide:true,stdio:['pipe','pipe','pipe']});
    let output='',length=0,failed=false;const stop=()=>{failed=true;child.kill();};
    const timer=setTimeout(stop,maximumMs);signal.addEventListener('abort',stop,{once:true});
    child.stdout.on('data',value=>{length+=value.length;if(length>8192)stop();else output+=value.toString();});child.stderr.resume();
    child.once('error',()=>{clearTimeout(timer);signal.removeEventListener('abort',stop);reject(Error('Native public asset helper unavailable'));});
    child.once('close',code=>{clearTimeout(timer);signal.removeEventListener('abort',stop);if(code===0&&!failed&&!signal.aborted)resolve(output.trim());else reject(Error('Native public asset helper failed'));});
    child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(input));if(signal.aborted)stop();
  });
}

/** Registry authorization must precede this call. IDs select an already-owned
 * configured agent/session; native SID/hardware/profile and SDK prove custody. */
async function ensureOriginalScope(scope:{agentId:string;sessionId:string;signal?:AbortSignal}):Promise<CustomerWindowsNativeAssetsReceipt>{
  if(!scope||typeof scope!=='object'||Array.isArray(scope)||process.platform!=='win32'||process.arch!=='x64'||process.env.AGLIT_LOCAL_GUEST!=='1'||
    Object.keys(scope).some(key=>!['agentId','sessionId','signal'].includes(key))||
    !/^[A-Za-z0-9_-]{1,128}$/.test(scope.agentId)||!/^[A-Za-z0-9_-]{1,128}$/.test(scope.sessionId))
    throw new CustomerWindowsNativeAssetMigrationError('owner-or-session-unavailable');
  const profile=PathManager.getUserDataPath(),owner=readCustomerGuestLocalOwner(profile);
  if(owner?.kind!=='customer-windows-local-guest-owner-v1')throw new CustomerWindowsNativeAssetMigrationError('owner-or-session-unavailable');
  const custody=new CustomerWindowsInferenceCustody(profile,owner),ownerSha256=digest(JSON.stringify(owner));
  const signal=scope.signal??AbortSignal.timeout(45000);
  const assertScope=async()=>{
    signal.throwIfAborted();custody.assertOwner();custody.prove(profile,true);
    const receipt=await container.resolve(FileStorageManager).get<unknown>('customer-local-guest-configuration-v1','agent');
    if(!matchesCustomerGuestLocalConfigurationReceipt(receipt,owner)||receipt.agentId!==scope.agentId)throw new CustomerWindowsNativeAssetMigrationError('owner-or-session-unavailable');
    const session=path.win32.join(profile,'agents',scope.agentId,'sessions',scope.sessionId);PathManager.assertRuntimeOwnedSessionPath(session);
    await assertCustomerNativeBrowserSession(profile,scope.sessionId,signal);custody.assertOwner();signal.throwIfAborted();
  };
  await assertScope();
  const key=JSON.stringify([profile,ownerSha256,scope.agentId,scope.sessionId]);
  if(pending){if(pending.key!==key)throw Error('Native public asset preparation is busy');const result=await pending.promise;await assertScope();return result;}
  const operation=Promise.resolve().then(async()=>{
    await assertScope();
    const directory=custody.directory(custody.directory(profile,'native-public-assets-v1'),randomUUID());
    const operationId=path.win32.basename(directory),receiptPath=path.win32.join(directory,'receipt.json');
    const record=(state:CustomerWindowsNativeAssetsReceipt['state'],facts:{stage?:number;guard?:number}={})=>{
      const value:CustomerWindowsNativeAssetsReceipt=Object.freeze({kind:'aglit-customer-windows-native-assets-receipt-v1',operationId,
        agentId:scope.agentId,sessionId:scope.sessionId,ownerSha256,workerSha256:customerWindowsNativePublicAssetWorkerSha256,
        reviewedVendorVersion:reviewed.version,reviewedPluginVersion:reviewed.plugin,state,toolVerification:'not-performed',nativeRuntimeHandoff:'unverified',
        recordedAt:new Date().toISOString(),...facts});
      custody.writeNew(receiptPath,Buffer.from(JSON.stringify(value)));return value;
    };
    const vendor=async():Promise<Vendor|null>=>{
      await assertScope();const value=JSON.parse(await powerShell(vendorProbe,{files:reviewed.files},signal,15000));await assertScope();
      if(value&&Object.keys(value).join(',')==='state'&&value.state==='unsupported')return null;
      if(!value||Object.keys(value).sort().join(',')!=='packageFullName,resources,state,version'||value.state!=='reviewed'||value.version!==reviewed.version||
        value.packageFullName!=='OpenAI.Codex_26.1023.6123.0_x64__2p2nqsd0c76g0'||typeof value.resources!=='string'||!path.win32.isAbsolute(value.resources))throw Error('Closed registered native assets required');
      return value;
    };
    try{
    const before=await vendor();if(!before)throw new CustomerWindowsNativeAssetMigrationError('unsupported-vendor',record('unsupported'));
    const node=PathManager.getNodeExecutablePath();
    if(node!==PathManager.getRuntimePath('dist-electron','runtime','node.exe'))throw Error('Original bundled Node required');
    const nativeNode=()=>{
      const item=fs.lstatSync(node);
      if(!item.isFile()||item.isSymbolicLink()||item.nlink!==1||item.size<65536||item.size>256*1024**2||fs.realpathSync(node).toLowerCase()!==node.toLowerCase())throw Error('Original bundled Node occurrence required');
      return item;
    };
    const nodeHash=async()=>{
      const before=nativeNode(),handle=await fs.promises.open(node,'r'),hash=createHash('sha256'),buffer=Buffer.alloc(65536);
      const stamp=(s:fs.Stats)=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':');
      try{
        if(stamp(before)!==stamp(await handle.stat()))throw Error('Bundled Node occurrence changed');
        let offset=0;for(;;){const part=await handle.read(buffer,0,buffer.length,offset);if(!part.bytesRead)break;hash.update(buffer.subarray(0,part.bytesRead));offset+=part.bytesRead;if(offset>before.size)throw Error('Bounded bundled Node required');}
        if(offset!==before.size||stamp(before)!==stamp(await handle.stat())||stamp(before)!==stamp(nativeNode()))throw Error('Bundled Node changed');
        return hash.digest('hex');
      }finally{await handle.close();}
    };
    const nodeBytes=nativeNode().size,nodeSha256=await nodeHash();
    const file=path.win32.join(directory,'worker.cjs');custody.writeNew(file,Buffer.from(worker));
    if(digest(custody.read(file,1024*1024))!==customerWindowsNativePublicAssetWorkerSha256)throw Error('Compiled native worker required');
    await assertScope();const witness=await vendor();if(JSON.stringify(before)!==JSON.stringify(witness))throw Error('Native Store registration changed');
    const output=JSON.parse(await powerShell(runWorker,{file,sha256:customerWindowsNativePublicAssetWorkerSha256,node,nodeBytes,nodeSha256,
      input:JSON.stringify({profile,resources:before.resources,vendorVersion:before.version})},signal,40000));
    await assertScope();if(JSON.stringify(before)!==JSON.stringify(await vendor()))throw Error('Native Store registration changed');
    if(output&&Object.keys(output).sort().join(',')==='guard,stage,state'&&output.state==='failed'&&Number.isSafeInteger(output.stage)&&output.stage>=0&&output.stage<=20&&
      Number.isSafeInteger(output.guard)&&output.guard>=-1&&output.guard<customerNativePublicAssetsGuardCount)
      throw new CustomerWindowsNativeAssetMigrationError('worker-failed',record('failed',{stage:output.stage,guard:output.guard}));
    if(!output||Object.keys(output).sort().join(',')!=='pluginVersion,state'||output.state!=='prepared'||output.pluginVersion!==reviewed.plugin)throw Error('Closed native asset preparation required');
    if(nativeNode().size!==nodeBytes||await nodeHash()!==nodeSha256)throw Error('Bundled Node changed');
    if(digest(custody.read(file,1024*1024))!==customerWindowsNativePublicAssetWorkerSha256)throw Error('Compiled native worker changed');
    await assertScope();return record('prepared');
    }catch(error){
      if(error instanceof CustomerWindowsNativeAssetMigrationError)throw error;
      // Rejected ownership must not authorize even a diagnostic write. Preserve
      // partial public software work for the reviewed idempotent next attempt.
      let receipt:CustomerWindowsNativeAssetsReceipt|undefined;
      try{await assertScope();receipt=record('failed');}catch{/* No private/raw failure data is emitted. */}
      throw new CustomerWindowsNativeAssetMigrationError('worker-failed',receipt);
    }
  });
  pending={key,promise:operation};
  try{return await operation;}finally{if(pending?.promise===operation)pending=undefined;}
}

export async function ensureCustomerWindowsNativePublicAssets(scope:Parameters<typeof ensureOriginalScope>[0]):Promise<CustomerWindowsNativeAssetsReceipt>{
  try{return await ensureOriginalScope(scope);}
  catch(error){
    if(error instanceof CustomerWindowsNativeAssetMigrationError)throw error;
    // Paths, raw native output and configuration never become registry error text.
    throw new CustomerWindowsNativeAssetMigrationError('owner-or-session-unavailable');
  }
}
