import {customerWindowsPrivateFilePrelude} from './customer-windows-private-file';

// Runs only through the existing original guest transport. The SDK credential
// remains inside that guest; the signed supervisor owns code admission/drain.
export const customerWindowsDevelopmentRuntimeProgram = customerWindowsPrivateFilePrelude + String.raw`
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$parent=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest'
$profile=Join-Path $parent 'profile'
$marker=Join-Path $profile 'native-local-owner.json';[AglitPrivateGuestFile]::Verify($marker,$sid,$true)
$owner=Get-Content -LiteralPath $marker -Raw|ConvertFrom-Json
foreach($name in $r.owner.PSObject.Properties.Name){if($owner.$name -cne $r.owner.$name){throw 'Original development guest changed'}}
if($r.action -eq 'stage'){
 $directory=Join-Path $profile 'deploy\development-incoming';[IO.Directory]::CreateDirectory($directory)|Out-Null
 [pscustomobject]@{archive=(Join-Path $directory ($r.requestId+'.runtime.gz'))}|ConvertTo-Json -Compress;exit
}
$node=Join-Path $parent 'host-transport-v1\node.exe';[AglitPrivateGuestFile]::Verify($node,$sid,$true)
if((Get-FileHash -LiteralPath $node -Algorithm SHA256).Hash.ToLowerInvariant() -cne $r.nodeSha256){throw 'Original Host transport required'}
$sdk=Join-Path $profile 'ipc\sdk-ipc.json';[AglitPrivateGuestFile]::Verify($sdk,$sid,$true)
$start=New-Object Diagnostics.ProcessStartInfo;$start.FileName=$node;$start.Arguments='-e "eval(Buffer.from('''+$r.program+''',''base64'').toString())"';$start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.RedirectStandardInput=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
$child=New-Object Diagnostics.Process;$child.StartInfo=$start
try{
 if(!$child.Start()){throw 'Development runtime activation unavailable'}
 $child.StandardInput.Write(($r.data|ConvertTo-Json -Compress));$child.StandardInput.Close()
 $output=$child.StandardOutput.ReadToEndAsync();$errors=$child.StandardError.ReadToEndAsync()
 if(!$child.WaitForExit(780000)){$child.Kill();if(!$child.WaitForExit(5000)){throw 'Development client closure unconfirmed'};throw 'Development runtime result pending; inspect original supervisor before retrying'}
 if(!$output.Wait(2000)-or !$errors.Wait(2000)-or $child.ExitCode -ne 0 -or $output.Result.Length -gt 16384){throw 'Development runtime failed; inspect original supervisor and request log'}
 [Console]::Write($output.Result)
}finally{if(!$child.HasExited){$child.Kill();if(!$child.WaitForExit(5000)){throw 'Development client closure unconfirmed'}};$child.Dispose()}
`;

export const customerWindowsDevelopmentRuntimeActivation = String.raw`
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
let input='';process.stdin.on('data',chunk=>{input+=chunk});
process.stdin.on('end',()=>{void(async()=>{
 const r=JSON.parse(input),profile=path.join(process.env.LOCALAPPDATA,'Aglit Customer Guest','profile');
 const sdk=JSON.parse(fs.readFileSync(path.join(profile,'ipc','sdk-ipc.json'),'utf8'));
 const origin=new URL(sdk.httpBaseUrl||'http://127.0.0.1:49118');
 if(!sdk.token||origin.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(origin.hostname))throw Error('Original local SDK unavailable');
 const call=async(action,body)=>{
  const response=await fetch(new URL('/__aglit/deploy/'+action,origin),{method:body?'POST':'GET',headers:{'x-aglit-sdk-authorization':sdk.token,'Content-Type':'application/json','Connection':'close'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(body?360000:15000)});
  if(!response.ok)throw Error('Original supervisor '+action+' returned '+response.status);return response.json();
 };
 const before=await call('inventory'),status=await call('status'),state=status.supervisor,active=state?.generations?.[before.activeGenerationId];
 if(state?.capabilities?.runtimeReleaseVersion!==1||state.activeGenerationId!==before.activeGenerationId||state.process?.pid!==before.supervisorPid||!active?.appPath||before.operationState!=='idle'||before.untrackedRuntimeCount!==0)throw Error('Original enrolled supervisor is unavailable or busy');
 if(crypto.createHash('sha256').update(fs.readFileSync(r.archive)).digest('hex')!==r.archiveSha256)throw Error('Transferred runtime differs');
 const generationId='dev-'+r.requestId;
 await call('prepare',{appPath:active.appPath,generationId,runtimeArchivePath:r.archive,expectedActiveGenerationId:before.activeGenerationId});
 await call('promote',{appPath:active.appPath,generationId,phase:'activate',completion:'serving',expectedActiveGenerationId:before.activeGenerationId});
 const after=await call('inventory');
 if(after.supervisorPid!==before.supervisorPid||after.activeGenerationId!==generationId||!after.generations.some(g=>g.id===generationId&&g.live&&g.gitCommit===r.sourceCommit))throw Error('Requested development runtime selection is unconfirmed');
 // Only a positively selected generation consumed this request's archive.
 // Unknown activation outcomes retain their input for original-owner recovery.
 let incomingArchiveRetained=true;
 try{
  const expected=path.join(profile,'deploy','development-incoming',r.requestId+'.runtime.gz'),stat=fs.lstatSync(r.archive);
  if(path.resolve(r.archive)===expected&&fs.realpathSync(r.archive)===expected&&stat.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1&&crypto.createHash('sha256').update(fs.readFileSync(r.archive)).digest('hex')===r.archiveSha256){
   const current=fs.lstatSync(r.archive);
   if(current.dev===stat.dev&&current.ino===stat.ino&&current.size===stat.size&&current.mtimeMs===stat.mtimeMs&&current.ctimeMs===stat.ctimeMs){fs.unlinkSync(r.archive);incomingArchiveRetained=false;}
  }
 }catch{/* Preserve an unconfirmed cleanup without reinterpreting activation. */}
 process.stdout.write(JSON.stringify({generationId,sourceCommit:r.sourceCommit,supervisorPid:after.supervisorPid,incomingArchiveRetained}));
})().catch(()=>{process.stderr.write('Development runtime failed; original supervisor retains the authoritative outcome');process.exitCode=1})});
`;
