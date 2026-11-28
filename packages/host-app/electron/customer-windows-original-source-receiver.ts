import path from 'node:path';
import {createCustomerWindowsReadVerifier} from './customer-windows-read-verifier';
import {customerWindowsPowerShell,customerWindowsPowerShellEnvironment} from '../../desktop-app/electron/customer-windows-native';
import type { admitCustomerWindowsOriginalSourceLease } from './customer-windows-original-source-lease';
import { admitCustomerWindowsOriginalSourceLease as admitLease } from './customer-windows-original-source-lease';
import { prepareCustomerWindowsOriginalSourceNode } from './customer-windows-original-source-node';
import { startCustomerWindowsOriginalSourceProducer } from './customer-windows-original-source-producer';
import { mountCustomerWindowsOriginalSourceRenderer } from './customer-windows-original-source-renderer';
import { installedCustomerWindowsGuestBaseline } from './customer-windows-guest-baseline-install';
import { isPrivateCustomerProfile } from '../../desktop-app/electron/customer-host-package';
import { runCustomerWindowsVerification } from '../../desktop-app/electron/customer-windows-private-custody';
import { CUSTOMER_HOST_CONSOLE_ORIGIN } from '../../host-setup-shared/src/contracts/customer-host-console';
import { customerWindowsSourceLocalPath, customerWindowsSourceRequestUuid,
  parseCustomerWindowsOriginalSourceRequest, type CustomerWindowsRuntimeReload, type CustomerWindowsRuntimeReloadResult, type CustomerWindowsOriginalSourceStage, type CustomerWindowsOriginalSourceFailure } from '../../host-setup-shared/src/contracts/customer-windows-original-source-request';

/** Native activation carries only this UUID, never a path or executable. The
 * main entry must dispatch only in an already-running single-instance Host. */
export function customerWindowsOriginalSourceSelector(argv: readonly string[]): string | undefined {
  const values = argv.filter(value => value.startsWith('--aglit-original-source-request'));
  if (!values.length) return;
  const prefix = '--aglit-original-source-request=';
  if (values.length !== 1 || !values[0].startsWith(prefix) ||
      !customerWindowsSourceRequestUuid(values[0].slice(prefix.length))) throw Error('Exact original source selector required');
  return values[0].slice(prefix.length);
}

// Fixed, bounded native observations. No caller script, executable, grant or
// ACL alteration is accepted. GetDriveType runs before filesystem traversal.
const nativeAdmission = String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
Add-Type -TypeDefinition @'
using System;using System.Runtime.InteropServices;
public static class SourceNative {
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] public static extern uint GetDriveType(string root);
 [DllImport("kernel32.dll")] public static extern IntPtr GetCurrentProcess();
 [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr value);
 [DllImport("advapi32.dll",SetLastError=true)] public static extern bool OpenProcessToken(IntPtr process,uint access,out IntPtr token);
 [DllImport("advapi32.dll",SetLastError=true)] public static extern bool GetTokenInformation(IntPtr token,int kind,out int value,int length,out int returned);
 public static bool Unelevated(){IntPtr token;if(!OpenProcessToken(GetCurrentProcess(),8,out token))return false;try{int value,n;return GetTokenInformation(token,20,out value,4,out n)&&n==4&&value==0;}finally{CloseHandle(token);}}
}
'@
if(![SourceNative]::Unelevated()){throw 'Unelevated original source Host required'}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
function LocalPath([string]$p){
 if($p.Length -gt 1024 -or $p -cnotmatch '^[A-Za-z]:\\' -or $p.Substring(2).Contains(':') -or $p -match '[\x00-\x1f\x7f<>"|?*/]' -or [IO.Path]::GetFullPath($p) -cne $p){throw 'Local canonical path required'}
 foreach($part in $p.Substring(3).Split('\')){if(!$part -or $part -in @('.','..') -or $part -match '[. ]$' -or $part -match '^(?i:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)'){throw 'Local path segment required'}}
 if([SourceNative]::GetDriveType($p.Substring(0,3)) -ne 3){throw 'Fixed local drive required'}
}
function Walk([string]$p,[bool]$private,[bool]$directory){
 LocalPath $p
 $current=$p.Substring(0,3);$parts=$p.Substring(3).Split('\')
 for($i=0;$i -lt $parts.Length;$i++){
  $current=[IO.Path]::Combine($current,$parts[$i]);$item=Get-Item -LiteralPath $current -Force
  if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or ($i -lt $parts.Length-1 -and !$item.PSIsContainer)){throw 'Non-reparse path required'}
 }
 if([bool]$item.PSIsContainer -ne $directory){throw 'Exact source path type required'}
 if($private){
  $acl=Get-Acl -LiteralPath $p
  if(!$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Private source owner required'}
  $rules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
  if(!$rules.Count){throw 'Private nonempty DACL required'}
  foreach($rule in $rules){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private source DACL required'}}
 }
}
function Metadata([string]$p){
 Walk $p $false $false
 $stream=[IO.FileStream]::new($p,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
 try{if($stream.Length -lt 1 -or $stream.Length -gt 4096){throw 'Bounded Git metadata required'};$reader=[IO.StreamReader]::new($stream,[Text.UTF8Encoding]::new($false,$true));try{return $reader.ReadToEnd()}finally{$reader.Dispose()}}finally{$stream.Dispose()}
}
switch($r.mode){
 'context'{
  $self=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID)
  if($self.ParentProcessId -ne $r.pid){throw 'Original Host occurrence required'}
  $hostProcess=Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.pid)
  if(!$hostProcess){throw 'Original Host required'}
  [Console]::Write($hostProcess.CreationDate.ToUniversalTime().ToString('o'));break
 }
 'path'{Walk $r.path ([bool]$r.private) ([bool]$r.directory);[Console]::Write('admitted');break}
 'source'{
  Walk $r.path $true $true
  $pointer=Metadata ([IO.Path]::Combine($r.path,'.git'))
  if($pointer -cnotmatch '^gitdir: ([^\r\n]+)\r?\n?$'){throw 'Owned Git worktree required'}
  $git=$Matches[1]
  # Git writes slash separators on Windows. This one metadata spelling has
  # an explicit conversion; caller paths still require native canonical syntax.
  if($git -cnotmatch '^[A-Za-z]:[\\/]'){throw 'Local Git worktree pointer required'}
  $git=$git.Replace('/','\');Walk $git $false $true
  $head=(Metadata ([IO.Path]::Combine($git,'HEAD'))).Trim();$commit=$head
  if($head.StartsWith('ref: ')){
   $ref=$head.Substring(5)
   if($ref -cnotmatch '^refs/heads/[A-Za-z0-9_/-]+$' -or $ref.Contains('//') -or @($ref.Split('/')|Where-Object {$_ -in @('.','..')}).Count){throw 'Closed worktree branch required'}
   if((Metadata ([IO.Path]::Combine($git,'commondir'))).Trim() -cne '../..'){throw 'Fixed worktree common directory required'}
   $common=[IO.Directory]::GetParent([IO.Directory]::GetParent($git).FullName).FullName;Walk $common $false $true
   $commit=(Metadata ([IO.Path]::Combine($common,$ref.Replace('/','\')))).Trim()
  }
  if($commit -cnotmatch '^[a-f0-9]{40}$' -or $commit -cne $r.commit){throw 'Source worktree HEAD changed'}
  [Console]::Write('admitted');break
 }
 'request'{
  Walk $r.directory $true $true;Walk $r.path $true $false
  $file=[IO.FileStream]::new($r.path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
  try{if($file.Length -lt 2 -or $file.Length -gt 3072){throw 'Bounded source request required'};$reader=[IO.StreamReader]::new($file,[Text.UTF8Encoding]::new($false,$true));try{[Console]::Write($reader.ReadToEnd())}finally{$reader.Dispose()}}finally{$file.Dispose()};break
 }
 'response'{
  Walk $r.directory $true $true
  $acl=[Security.AccessControl.FileSecurity]::new();$who=[Security.Principal.SecurityIdentifier]::new($sid);$acl.SetOwner($who);$acl.SetAccessRuleProtection($true,$false)
  foreach($account in @($who,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($account,'FullControl','Allow'))}
  $bytes=[Text.UTF8Encoding]::new($false).GetBytes($r.json)
  if($bytes.Length -gt 2048){throw 'Closed source response required'}
  $file=[IO.FileStream]::new($r.path,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::FullControl,[IO.FileShare]::None,4096,[IO.FileOptions]::WriteThrough,$acl)
  try{$file.Write($bytes,0,$bytes.Length);$file.Flush($true)}finally{$file.Dispose()};[Console]::Write('written');break
 }
 default{throw 'Closed source admission mode required'}
}
`;

type Lease = Awaited<ReturnType<typeof admitCustomerWindowsOriginalSourceLease>>;
type Producer = Awaited<ReturnType<typeof startCustomerWindowsOriginalSourceProducer>>;
type Renderer = Awaited<ReturnType<typeof mountCustomerWindowsOriginalSourceRenderer>>;
/** Main-only fixed target. Each read repeats native admission; only code and
 * runspace are reused. The caller owns the verifier's lifetime. */
export function customerWindowsOriginalSourceCheckoutVerifier(sourceRoot:string,sourceCommit:string){
  if(!customerWindowsSourceLocalPath(sourceRoot)||!/^[a-f0-9]{40}$/.test(sourceCommit))throw Error('Closed local source checkout required');
  const fixed=Buffer.from(JSON.stringify({mode:'source',path:sourceRoot,commit:sourceCommit}),'utf8').toString('base64');
  const program=nativeAdmission
    .replace('$r=[Console]::In.ReadToEnd()|ConvertFrom-Json',`$r=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${fixed}'))|ConvertFrom-Json`)
    .replace("Add-Type -TypeDefinition @'","if(-not('SourceNative' -as [type])){Add-Type -TypeDefinition @'")
    .replace("'@\n","'@\n}\n")
    .replaceAll("[Console]::Write('admitted');break","'admitted';break")
    .replace('$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
      '$identity=[Security.Principal.WindowsIdentity]::GetCurrent();try{$sid=$identity.User.Value}finally{$identity.Dispose()}');
  return createCustomerWindowsReadVerifier({executable:customerWindowsPowerShell(),env:customerWindowsPowerShellEnvironment(),program,role:'source-checkout'});
}
export type CustomerWindowsOriginalSourceResponse = Readonly<{
  kind:'aglit-windows-original-source-response-v1';requestId:string;
  status:'renderer-source-ready'|'stopped'|'rejected'|'runtime-ready'|'runtime-reload-unavailable';backendReload:'unavailable'|'signed-runtime';
  generationId?:string;sourceCommit?:string;supervisorPid?:number;incomingArchiveRetained?:boolean;
  leaseId?:string;sourceSha256?:string;expiresAt?:number;
}>;

/** No profile is borrowed by a launcher. This receiver runs inside the original
 * admitted local-test Store process. Guest reload delegates to its existing
 * native transport and the signed guest generation supervisor. */
export function createCustomerWindowsOriginalSourceReceiver(deps:
  Parameters<typeof admitLease>[0] & {restore():Promise<void>;reloadRuntime?:(input:CustomerWindowsRuntimeReload)=>Promise<CustomerWindowsRuntimeReloadResult>}) {
  let disposed = false, pending: Promise<CustomerWindowsOriginalSourceResponse> | undefined;
  let current: {lease:Lease;producer:Producer;renderer:Renderer;close():Promise<void>} | undefined;
  const consumed = new Set<string>();
  const assertNative = async () => {
    if (disposed || !customerWindowsSourceLocalPath(deps.profile) || !isPrivateCustomerProfile(deps.profile))
      throw Error('Original source receiver unavailable');
    await deps.assertOwner();
    const birth = await runCustomerWindowsVerification(nativeAdmission,{mode:'context',pid:process.pid});
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{7}Z$/.test(birth)) throw Error('Original Host occurrence unavailable');
    await deps.assertOwner(); return birth;
  };
  const admitPath = async (file:string, privateDirectory:boolean, directory:boolean) => {
    if (!customerWindowsSourceLocalPath(file)) throw Error('Local original source path required');
    if (await runCustomerWindowsVerification(nativeAdmission,{mode:'path',path:file,private:privateDirectory,directory}) !== 'admitted')
      throw Error('Original source path unavailable');
  };
  const handle = async (requestId:string):Promise<CustomerWindowsOriginalSourceResponse> => {
    if(!customerWindowsSourceRequestUuid(requestId)||consumed.has(requestId)||consumed.size>=64)throw Error('New bounded original source request required');
    const birth=await assertNative();
    let directory=deps.profile;
    for(const segment of ['source-development-v1','requests',requestId]){
      directory=path.join(directory,segment);await admitPath(directory,true,true);
    }
    const raw=await runCustomerWindowsVerification(nativeAdmission,{mode:'request',directory,path:path.join(directory,'request.json')});
    let request:ReturnType<typeof parseCustomerWindowsOriginalSourceRequest>;
    try{request=parseCustomerWindowsOriginalSourceRequest(JSON.parse(raw));}
    catch{throw Error('Closed original source request required');}
    if(request.requestId!==requestId||request.host.pid!==process.pid||request.host.createdAt!==birth)
      throw Error('Original source request Host occurrence mismatch');
    // No source load, Node extraction or protocol effect precedes closed input
    // and exact original Host occurrence validation.
    consumed.add(requestId);
    let response:CustomerWindowsOriginalSourceResponse;
    let failureStage:CustomerWindowsOriginalSourceStage='lease';
    try{
      if(request.action==='reload-runtime'){
        failureStage='runtime';
        if(!deps.reloadRuntime)response={kind:'aglit-windows-original-source-response-v1',requestId,status:'runtime-reload-unavailable',backendReload:'unavailable'};
        else{
          // Signed guest runtime admission owns code validity and generation drain.
          // Reload does not depend on a renderer lease or its checkout HEAD.
          await admitPath(request.archivePath,false,false);
          const result=await deps.reloadRuntime({requestId,archivePath:request.archivePath,archiveSha256:request.archiveSha256,sourceCommit:request.sourceCommit});
          response={kind:'aglit-windows-original-source-response-v1',requestId,status:'runtime-ready',backendReload:'signed-runtime',...result};
        }
      }else if(request.action==='stop'){
        failureStage='stop';
        if(!current||current.lease.id!==request.leaseId)throw Error('Exact active source lease required');
        await current.close();response={kind:'aglit-windows-original-source-response-v1',requestId,status:'stopped',backendReload:'unavailable',leaseId:request.leaseId};
      }else{
        if(current)throw Error('Original source renderer already active');
        const lease=await admitLease(deps);let producer:Producer|undefined,renderer:Renderer|undefined;
        let checkout:ReturnType<typeof createCustomerWindowsReadVerifier>|undefined;
        let closing:Promise<void>|undefined,unsubscribe:(()=>void)|undefined;
        let heartbeat:ReturnType<typeof setInterval>|undefined;
        let restored:Promise<void>|undefined;
        const restore=()=>restored??=(deps.window.isDestroyed()?Promise.resolve():deps.restore());
        const close=()=>closing??=Promise.resolve().then(async()=>{
          unsubscribe?.();if(heartbeat)clearInterval(heartbeat);lease.close();
          // Join actual protocol removal and ordinary navigation, including
          // a closure already started by the same lease revocation.
          const outcomes=await Promise.allSettled([producer?.close(),renderer?.close()]);
          try{await checkout?.close();}catch(error){outcomes.push({status:'rejected',reason:error});}
          const failed=outcomes.find(value=>value.status==='rejected');
          if(failed?.status==='rejected')throw failed.reason;
          if(renderer&&!deps.window.isDestroyed())await restore();
          if(current?.lease===lease)current=undefined;
        });
        try{
          checkout=customerWindowsOriginalSourceCheckoutVerifier(request.sourceRoot,request.sourceCommit);
          const assertSourceRoot=async()=>{if(await checkout!.read()!=='admitted')throw Error('Source worktree unavailable');};
          failureStage='checkout';await lease.assertLive();await assertSourceRoot();await lease.assertLive();
          // Filesystem reads follow native local-volume, owner and reparse admission.
          const generated=['desktop-api-types.ts','public-api-types.ts','runtime-api-types.ts','docs-examples.ts','tool-builder-input.ts','tool-ids.ts','tool-schemas.ts'];
          for(const name of generated){
            try{await admitPath(path.join(request.sourceRoot,'packages/types/src/generated',name),false,false);}
            catch{throw Error('Generated renderer inputs required');}
          }
          await assertSourceRoot();await lease.assertLive();
          failureStage='node';const node=await prepareCustomerWindowsOriginalSourceNode(lease);
          failureStage='producer';producer=await startCustomerWindowsOriginalSourceProducer({profile:deps.profile,sourceRoot:request.sourceRoot,
            baseline:installedCustomerWindowsGuestBaseline(),lease,node,assertSourceRoot});
          failureStage='renderer';renderer=await mountCustomerWindowsOriginalSourceRenderer({contents:deps.window.webContents,lease,source:producer,restore});
          const owned={lease,producer,renderer,close};current=owned;
          unsubscribe=lease.onRevoked(()=>{void close().catch(()=>undefined);});
          let observing=false;
          heartbeat=setInterval(()=>{
            if(observing||closing)return;observing=true;
            void renderer!.assertLive().catch(()=>close()).finally(()=>{observing=false;}).catch(()=>undefined);
          },15000);heartbeat.unref();
          failureStage='navigation';await lease.assertLive();await deps.window.loadURL(CUSTOMER_HOST_CONSOLE_ORIGIN+'/');
          failureStage='observation';const sourceSha256=await renderer.assertLive();await assertNative();await lease.assertLive();
          if(current!==owned)throw Error('Original source presentation changed');
          response={kind:'aglit-windows-original-source-response-v1',requestId,status:'renderer-source-ready',
            backendReload:'unavailable',leaseId:lease.id,sourceSha256,expiresAt:lease.expiresAt};
        }catch(error){await close();throw error;}
      }
    }catch(error){
      const reasons=['Generated renderer inputs required','Original local-test source lease unavailable','Source worktree unavailable','Original Node extraction unavailable','Original source Node file required','Original source Node bytes changed','Original Vite source producer unavailable','Original renderer source producer unavailable','Closed source file snapshot required','Admitted source snapshot required','Original source presentation changed'];
      const reason=error instanceof Error&&reasons.includes(error.message)?error.message:'Source boundary unavailable';
      const diagnostic:CustomerWindowsOriginalSourceFailure={kind:'aglit-windows-original-source-failure-v1',requestId,stage:failureStage,reason};
      // A separate fixed private CreateNew receipt preserves the closed response
      // protocol and records no source paths, arbitrary errors or credentials.
      try{await assertNative();await runCustomerWindowsVerification(nativeAdmission,{mode:'response',directory,path:path.join(directory,'diagnostic.json'),json:JSON.stringify(diagnostic)});}catch{/* Diagnostic failure cannot admit a source request. */}
      response={kind:'aglit-windows-original-source-response-v1',requestId,status:'rejected',backendReload:'unavailable'};
    }
    try{
      await assertNative();
      if(await runCustomerWindowsVerification(nativeAdmission,{mode:'response',directory,path:path.join(directory,'response.json'),json:JSON.stringify(response)})!=='written')
        throw Error('Private source response unavailable');
      await assertNative();
      if(response.status==='renderer-source-ready'){
        const selected=current;
        if(!selected||selected.lease.id!==response.leaseId)throw Error('Original source presentation changed');
        await selected.lease.assertLive();
      }
    }catch{
      // A response write or final owner/disposal failure cannot orphan a source
      // presentation. This only closes the owned source lease/producer.
      if(request.action!=='reload-runtime')await current?.close();throw Error('Private original source response unavailable');
    }
    return Object.freeze(response);
  };
  return Object.freeze({
    handleRequest(requestId:string){
      if(pending)return Promise.reject(Error('Original source request already pending'));
      return pending=handle(requestId).finally(()=>{pending=undefined;});
    },
    async authorizeHmrRequest(target:URL){if(disposed||!current)return false;return current.renderer.authorizeHmrRequest(target);},
    async dispose(){disposed=true;await pending?.catch(()=>undefined);await current?.close();},
  });
}
