import {app,safeStorage} from 'electron';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {parseManagedWindowsEmployeeRestoreSelector,parseManagedWindowsEmployeeRestorePlan,type ManagedWindowsEmployeeRestoreSelector} from '../../host-setup-shared/src/contracts/customer-managed-windows-employee-restore.cjs';
import {parseCustomerManagedWindowsVBoxEnrollment} from '../../host-setup-shared/src/contracts/customer-managed-windows-vbox';
import {customerManagedWindowsRecordNativeClass,readCustomerManagedWindowsVBox,customerManagedWindowsVBoxCustody,assertCustomerManagedWindowsVBoxBindingsClosed} from './customer-windows-managed-vbox';
import {customerWindowsPowerShell} from './customer-windows-native';
import {CustomerWindowsGuestRuntime} from './customer-windows-guest-runtime';
import {assertManagedWindowsVBoxPinsClosed} from './customer-windows-managed-vbox-bridge';
import {assertManagedWindowsVBoxRelaysClosed} from './customer-windows-managed-guest-ui';
import {isCustomerHostRuntime} from './customer-host-runtime';
import {openCustomerManagedWindowsAssets} from './customer-windows-managed-assets';

const flag='--aglit-managed-windows-employee-restore';
export function managedWindowsEmployeeRestoreArgument(argv:readonly string[]):Readonly<ManagedWindowsEmployeeRestoreSelector>|null{
 const values=argv.filter(v=>v.startsWith(flag));if(!values.length)return null;
 if(values.length!==1||!values[0].startsWith(flag+'='))throw Error('One closed managed employee restore selector required');
 const encoded=values[0].slice(flag.length+1);
 if(encoded.length>2048||!/^[A-Za-z0-9_-]+$/.test(encoded))throw Error('Canonical managed employee restore selector required');
 const bytes=Buffer.from(encoded,'base64url');
 if(bytes.toString('base64url')!==encoded)throw Error('Canonical managed employee restore selector required');
 const value=JSON.parse(bytes.toString('utf8'));
 // Canonical serialization also rejects duplicate keys before any side effect.
 if(JSON.stringify(value)!==bytes.toString('utf8'))throw Error('Closed canonical employee restore selector required');
 return parseManagedWindowsEmployeeRestoreSelector(value);
}

const planProgram=String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$env:PSModulePath=Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\Modules'
`+customerManagedWindowsRecordNativeClass+String.raw`
$scope=$null
try{
 $inputReader=[IO.StreamReader]::new([Console]::OpenStandardInput())
 $r=$inputReader.ReadLine()|ConvertFrom-Json
 if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'operationId,requestSha256,sid' -or $r.operationId -cnotmatch '^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$' -or $r.requestSha256 -cnotmatch '^[a-f0-9]{64}$' -or $r.sid -cne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value){throw 'Closed original restore selector required'}
 $scope=[AglitManagedVBoxRecords]::new($r.sid)
 $raw=$scope.ReadPlan($r.operationId);[AglitManagedVBoxRecords]::UniqueKeys($raw)
 $hash=[Security.Cryptography.SHA256]::Create()
 try{$sha=([BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($raw)))).Replace('-','').ToLowerInvariant()}finally{$hash.Dispose()}
 if($sha -cne $r.requestSha256){throw 'Protected restore plan bytes changed'}
 $plan=$raw|ConvertFrom-Json
 if($plan.kind -cne 'aglit-managed-windows-employee-restore-plan-v1' -or $plan.operationId -cne $r.operationId){throw 'Original protected restore plan required'}
 $scope.PinPayload($r.operationId,[long]$plan.archive.bytes,[string]$plan.archive.sha256)
 $scope.Current();[Console]::Out.WriteLine(([pscustomobject]@{plan=$raw}|ConvertTo-Json -Compress));[Console]::Out.Flush()
 $end=$inputReader.ReadLineAsync();while(!$end.Wait(1000)){$scope.Current()}
 if($null -ne $end.Result){throw 'Closed restore custody lifetime required'}
 $scope.Current()
}catch{exit 1}finally{if($scope){$scope.Dispose()}}
`;

async function openProtectedPlan(selector:Readonly<ManagedWindowsEmployeeRestoreSelector>,sid:string){
 const env:NodeJS.ProcessEnv={};
 for(const name of ['SystemRoot','WINDIR','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP'])if(process.env[name])env[name]=process.env[name];
 const child=spawn(customerWindowsPowerShell(),['-NoLogo','-NoProfile','-NonInteractive','-Command',planProgram],{env,windowsHide:true,stdio:['pipe','pipe','ignore']});
 const stopped=new AbortController();let ended=false,failed=false,code:number|null=null,closing:Promise<void>|undefined;
 child.stdin.on('error',()=>{});
 const exit=new Promise<void>(resolve=>{child.once('error',()=>{failed=true;stopped.abort();});child.once('close',value=>{ended=true;code=value;stopped.abort();resolve();});});
 const wait=async(ms:number)=>{let timer:ReturnType<typeof setTimeout>|undefined;try{return await Promise.race([exit.then(()=>true),new Promise<false>(resolve=>{timer=setTimeout(()=>resolve(false),ms);})]);}finally{if(timer)clearTimeout(timer);}};
 const close=()=>closing??=(async()=>{child.stdin.end();if(!await wait(10000)){child.kill();if(!await wait(5000))throw Error('Owned protected restore custody closure unconfirmed');throw Error('Owned protected restore custody timed out');}if(failed||code!==0)throw Error('Protected restore custody failed');})();
 try{
  const raw=await new Promise<string>((resolve,reject)=>{
   let output='';const timer=setTimeout(()=>finish(Error('Protected restore payload admission timed out')),2*60*60*1000);
   const finish=(error?:Error,line?:string)=>{clearTimeout(timer);child.stdout.removeListener('data',data);child.removeListener('close',unavailable);child.removeListener('error',unavailable);error?reject(error):resolve(line!);};
   const unavailable=()=>finish(Error('Protected restore plan unavailable'));
   const data=(b:Buffer)=>{output+=b.toString('utf8');if(output.length>131072)finish(Error('Bounded protected restore plan required'));else if(output.includes('\n')){if(output.slice(output.indexOf('\n')+1).trim())finish(Error('Closed protected restore reply required'));else finish(undefined,output.trim());}};
   child.stdout.on('data',data);child.once('close',unavailable);child.once('error',unavailable);child.stdin.write(JSON.stringify({operationId:selector.operationId,requestSha256:selector.requestSha256,sid})+'\n');
  });
  const reply=JSON.parse(raw);
  if(!reply||Object.keys(reply).join(',')!=='plan'||typeof reply.plan!=='string'||createHash('sha256').update(reply.plan).digest('hex')!==selector.requestSha256)throw Error('Actual protected restore plan required');
  const plan=parseManagedWindowsEmployeeRestorePlan(JSON.parse(reply.plan),parseCustomerManagedWindowsVBoxEnrollment);
  if(plan.operationId!==selector.operationId||plan.binding.runtimeSid!==sid)throw Error('Original restore operation required');
  return{plan,signal:stopped.signal,assertLive:()=>{if(ended||closing||stopped.signal.aborted)throw Error('Protected restore custody detached');},close};
 }catch(error){try{await close();}catch{}throw error;}
}

/** Standalone installed-owner operation. Caller has the exclusive Electron
 * owner lock; no window, HTTP server or competing primary is created here. */
export async function restoreManagedWindowsEmployee(selector:Readonly<ManagedWindowsEmployeeRestoreSelector>){
 if(process.platform!=='win32'||!app.isReady()||!isCustomerHostRuntime())throw Error('Installed original Windows Host required');
 const assets=openCustomerManagedWindowsAssets();
 try{
  assets.assertCurrent();const native=await readCustomerManagedWindowsVBox();
  if(native.enrollment.restoreOperationId!==selector.operationId||native.power!=='running')throw Error('Running original native restore VM required');
  const held=await openProtectedPlan(selector,native.enrollment.runtimeSid);
  try{
   if((Object.keys(native.enrollment) as (keyof typeof native.enrollment)[]).some(key=>held.plan.binding[key]!==native.enrollment[key]))throw Error('Exact native-bound restore plan required');
   const runtime=new CustomerWindowsGuestRuntime({custody:customerManagedWindowsVBoxCustody(native.binding),storage:safeStorage,assertRuntime:()=>{if(!isCustomerHostRuntime())throw Error('Original installed Host required');held.assertLive();assets.assertCurrent();}});
   const operation={signal:held.signal};
   await runtime.assertManagedVBox(native.binding);
   await runtime.stageManagedApplication(native.binding,operation.signal);held.assertLive();
   const restored=await runtime.restoreManagedEmployee(native.binding,held.plan,operation.signal);held.assertLive();
   const started=await runtime.startManagedApplication(native.binding,operation.signal,held.plan.desktopReleaseChannel);held.assertLive();
   // A completion result reports actual restore/bootstrap observations only.
   // It is not public-release, remote-access, model-work or reopen acceptance.
   return Object.freeze({kind:'aglit-managed-windows-employee-restore-observed-v1',restored,started});
  }finally{await held.close();}
 }finally{assets.close();assertManagedWindowsVBoxRelaysClosed();assertManagedWindowsVBoxPinsClosed();assertCustomerManagedWindowsVBoxBindingsClosed();}
}
