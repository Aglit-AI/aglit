import {spawn} from 'node:child_process';
import {customerWindowsPowerShell} from './customer-windows-native';

// Keep the actual original objects open without write/delete sharing throughout
// an operation. Only hashes leave this native child; provisioning stays sealed.
const pinProgram=String.raw`
$ErrorActionPreference='Stop';$streams=@()
try{
 $input=[IO.StreamReader]::new([Console]::OpenStandardInput());$r=$input.ReadLine()|ConvertFrom-Json
 if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'files'){throw 'Closed native pin required'}
 if(@($r.files).Count -lt 1 -or @($r.files).Count -gt 3){throw 'Bounded native pins required'}
 foreach($row in $r.files){
  if((@($row.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'bytes,path,sha256' -or $row.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $row.bytes -lt 1 -or $row.bytes -gt 1TB){throw 'Closed original file pin required'}
  $p=[string]$row.path
  if(![IO.Path]::IsPathRooted($p) -or [IO.Path]::GetFullPath($p) -cne $p){throw 'Canonical original file required'}
  for($at=$p;$at;$at=Split-Path -Parent $at){$s=Get-Item -LiteralPath $at -Force;if($s.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Canonical original file required'}}
  $s=Get-Item -LiteralPath $p -Force;if($s.PSIsContainer -or $s.Length -ne $row.bytes){throw 'Original file changed'}
  $stream=[IO.File]::Open($p,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read);$streams+=,$stream
  if($stream.Length -ne $row.bytes){throw 'Original file changed'}
  $h=[Security.Cryptography.SHA256]::Create();try{$sha=([BitConverter]::ToString($h.ComputeHash($stream))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}
  if($sha -cne $row.sha256){throw 'Original file changed'}
 }
 [Console]::Out.WriteLine('pinned');[Console]::Out.Flush()
 if($null -ne $input.ReadLine()){throw 'Closed native pin lifetime required'}
}catch{exit 1}finally{foreach($s in $streams){$s.Dispose()}}
`;
const ownedPins=new Set<ReturnType<typeof spawn>>();
export function assertManagedWindowsVBoxPinsClosed():void{if(ownedPins.size)throw Error('Owned managed VBox custody pins remain open');}
export interface ManagedWindowsVBoxPins {assertLive():void;close():Promise<void>;onInvalidated(listener:()=>void):()=>void;signal:AbortSignal}
function onInvalidated(signal:AbortSignal,listener:()=>void):()=>void{
 let active=true;const notify=()=>{if(active){active=false;listener();}};
 signal.addEventListener('abort',notify,{once:true});if(signal.aborted)queueMicrotask(notify);
 return()=>{active=false;signal.removeEventListener('abort',notify);};
}

/** Every original object stays held; losing either native lease revokes the
 * aggregate before any later operation or viewer request can be admitted. */
export function combineManagedWindowsVBoxPins(...leases:readonly ManagedWindowsVBoxPins[]):ManagedWindowsVBoxPins{
 const signal=AbortSignal.any(leases.map(lease=>lease.signal));let closing:Promise<void>|undefined;
 return {signal,assertLive:()=>{signal.throwIfAborted();for(const lease of leases)lease.assertLive();},
  onInvalidated:listener=>onInvalidated(signal,listener),
  close:()=>closing??=(async()=>{const results=await Promise.allSettled(leases.map(lease=>lease.close()));const errors=results.filter((result):result is PromiseRejectedResult=>result.status==='rejected').map(result=>result.reason);if(errors.length)throw new AggregateError(errors,'Owned managed VBox custody closure failed');})()};
}

/** Fixed native custody helper, never exposed through renderer/SDK input. */
export async function pinManagedWindowsVBoxFiles(files:readonly {path:string;bytes:number;sha256:string}[]):Promise<ManagedWindowsVBoxPins>{
 const child=spawn(customerWindowsPowerShell(),['-NoLogo','-NoProfile','-NonInteractive','-Command',pinProgram],{windowsHide:true,stdio:['pipe','pipe','ignore']});
 ownedPins.add(child);child.stdin.on('error',()=>{});let settled=false,failed=false,code:number|null=null,closing:Promise<void>|undefined;
 const stopped=new AbortController(),invalidate=()=>stopped.abort(Error('Original native custody pin detached'));
 const exited=new Promise<void>(resolve=>{child.once('error',()=>{failed=true;invalidate();});child.once('close',value=>{code=value;settled=true;ownedPins.delete(child);invalidate();resolve();});});
 const wait=async(ms:number)=>{let timer:ReturnType<typeof setTimeout>|undefined;try{return await Promise.race([exited.then(()=>true),new Promise<false>(resolve=>{timer=setTimeout(()=>resolve(false),ms);})]);}finally{if(timer)clearTimeout(timer);}};
 const close=()=>closing??=(async()=>{child.stdin.end();if(!await wait(10000)){child.kill();if(!await wait(5000))throw Error('Original native pin closure unconfirmed');throw Error('Original native custody pin timed out');}if(failed||code!==0)throw Error('Original native custody pin failed');})();
 try{
  await new Promise<void>((resolve,reject)=>{let output='';const timer=setTimeout(()=>finish(Error('Original native pin unavailable')),20*60*1000);
   const finish=(error?:Error)=>{clearTimeout(timer);child.stdout.removeListener('data',data);child.removeListener('close',failed);child.removeListener('error',failed);error?reject(error):resolve();};
   const failed=()=>finish(Error('Original native pin unavailable'));
   const data=(bytes:Buffer)=>{output+=bytes.toString('utf8');if(output.length>64)finish(Error('Original native pin unavailable'));else if(output.includes('\n'))output.trim()==='pinned'?finish():finish(Error('Original native pin unavailable'));};
   child.stdout.on('data',data);child.once('close',failed);child.once('error',failed);child.stdin.write(JSON.stringify({files})+'\n');
  });
  if(settled)throw Error('Original native pin unavailable');
  return {assertLive:()=>{if(settled||closing||stopped.signal.aborted)throw Error('Original native custody pin detached');},close,signal:stopped.signal,
   onInvalidated:listener=>onInvalidated(stopped.signal,listener)};
 }catch(error){child.stdin.end();try{await close();}catch{}throw error;}
}
