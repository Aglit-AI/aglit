'use strict';
// One owned, bounded WMI subscription for the real NSIS launch tree. No command
// line, environment, credentials or unrelated process records are exported.
const {spawn}=require('node:child_process');
const path=require('node:path');
const {hash,canonical}=require('../../packages/host-setup-shared/src/contracts/customer-download-native-acceptance.cjs');
const {processIdentity,hashFile}=require('../../packages/host-setup-shared/src/native/customer-download-process.cjs');
const source=String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$id='AglitCustomerInstaller-'+[Guid]::NewGuid().ToString('D');$subscription=$null
try{
 $subscription=Register-WmiEvent -Class Win32_ProcessStartTrace -SourceIdentifier $id
 [Console]::WriteLine('{"kind":"aglit-native-installer-trace-ready-v1"}');[Console]::Out.Flush()
 $raw=[Console]::In.ReadLine();if($raw -cnotmatch '^[1-9][0-9]{0,9}$'){throw 'Original installer process required'}
 $root=[int]$raw;$owned=@{};$owned[$root]=$true;$stop=[Console]::In.ReadLineAsync();$end=[DateTime]::UtcNow.AddMinutes(5);$count=0
 while([DateTime]::UtcNow -lt $end -and !$stop.IsCompleted){
  $event=Wait-Event -SourceIdentifier $id -Timeout 1
  if(!$event){continue}
  try{$n=$event.SourceEventArgs.NewEvent;$pidValue=[int]$n.ProcessID;$parent=[int]$n.ParentProcessID
   if($pidValue -eq $root -or $owned.ContainsKey($pidValue) -or $owned.ContainsKey($parent)){
    if(++$count -gt 128){throw 'Bounded original installer tree required'};$owned[$pidValue]=$true
    $time=[DateTime]::FromFileTimeUtc([long]$n.TIME_CREATED)
    [pscustomobject]@{kind='aglit-native-owned-process-start-v1';pid=$pidValue;parentPid=$parent;startedAt=[long](($time-[DateTime]'1970-01-01T00:00:00Z').TotalMilliseconds)}|ConvertTo-Json -Compress|%{[Console]::WriteLine($_);[Console]::Out.Flush()}
   }
  }finally{Remove-Event -EventIdentifier $event.EventIdentifier}
 }
 if(!$stop.IsCompleted -or $stop.Result -cne 'close'){throw 'Original native trace close required'}
}finally{Unregister-Event -SourceIdentifier $id -ErrorAction SilentlyContinue;Get-Event -SourceIdentifier $id -ErrorAction SilentlyContinue|Remove-Event -ErrorAction SilentlyContinue;if($subscription){Remove-Job -Id $subscription.Id -Force -ErrorAction SilentlyContinue}}
`;
async function start(){
 if(process.platform!=='win32'||!process.env.SystemRoot)throw Error('Native Windows installer trace required');
 const binary=path.win32.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const child=spawn(binary,['-NoLogo','-NoProfile','-NonInteractive','-Command',source],{stdio:['pipe','pipe','ignore'],windowsHide:true});
 let original,buffer='',root,failed=false,closed=false,nativeClosedAt,resolveReady,rejectReady,resolveClose;
 const ready=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});
 const closure=new Promise(resolve=>{resolveClose=resolve;});const rows=[];
 child.once('spawn',()=>{try{const p=processIdentity(child.pid);original={pid:p.pid,birthDigest:p.birthDigest,executableSha256:hashFile(p.executable),scriptSha256:hash(source),startedAt:Date.parse(p.birth)};}catch{failed=true;rejectReady(Error('Native trace occurrence unavailable'));}});
 child.stdout.on('data',chunk=>{
  buffer+=chunk;if(Buffer.byteLength(buffer)>65536){failed=true;return;}
  let at;while((at=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,at).trim();buffer=buffer.slice(at+1);try{
   const v=JSON.parse(line);if(v.kind==='aglit-native-installer-trace-ready-v1'&&Object.keys(v).length===1){resolveReady();continue;}
   if(!root||v.kind!=='aglit-native-owned-process-start-v1'||Object.keys(v).sort().join(',')!=='kind,parentPid,pid,startedAt'||![v.pid,v.parentPid,v.startedAt].every(Number.isSafeInteger)||v.pid<1||v.parentPid<1||v.startedAt<1||rows.length>=128||v.pid!==root&&v.parentPid!==root&&!rows.some(p=>p.pid===v.parentPid))throw Error();rows.push(v);
  }catch{failed=true;}}
 });
 child.once('error',()=>{failed=true;rejectReady(Error('Native installer trace unavailable'));});child.stdin.on('error',()=>{failed=true;});
 child.once('close',(code,signal)=>{closed=true;nativeClosedAt=Date.now();if(code!==0||signal||buffer.trim())failed=true;resolveClose();rejectReady(Error('Native installer trace closed before admission'));});
 async function joined(){
  const wait=async()=>{let timer;try{return await Promise.race([closure.then(()=>true),new Promise(resolve=>{timer=setTimeout(()=>resolve(false),5000);})]);}finally{clearTimeout(timer);}};
  if(await wait())return;
  // Only this owned diagnostic collector may be terminated; never installer/app descendants.
  if(original){const current=processIdentity(child.pid);if(current.birthDigest===original.birthDigest&&hashFile(current.executable)===original.executableSha256)child.kill('SIGTERM');}
  if(!await wait())throw Error('Owned native trace closure remains uncertain');failed=true;
 }
 const timer=setTimeout(()=>{failed=true;rejectReady(Error('Native installer trace startup timed out'));child.stdin.end();},15000);
 try{await ready;}catch(error){child.stdin.end();await joined();throw error;}finally{clearTimeout(timer);}
 return{setRoot(pid){if(root||!Number.isSafeInteger(pid)||pid<1)throw Error('One actual native installer child required');root=pid;child.stdin.write(String(pid)+'\n');},
  observed(pid){return!failed&&rows.some(row=>row.pid===pid);},
  async close(){if(!closed)child.stdin.end('close\n');await joined();if(failed||!original)throw Error('Native installer trace closure unconfirmed');return{kind:'aglit-native-installer-process-trace-v1',...original,closedAt:nativeClosedAt,rootPid:root,rows,rowsSha256:hash(canonical(rows)),closed:true};},
 };
}
module.exports={start,sourceSha256:hash(source)};
