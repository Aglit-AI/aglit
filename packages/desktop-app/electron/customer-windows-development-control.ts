import path from 'node:path';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {admittedWindowsDevelopmentSource,type RetainedWindowsDevelopmentGeneration} from './customer-windows-development-source';

// The pipe DACL is created natively before listening. Node's default named-pipe
// permissions and a loopback TCP listener are not substitutes for this boundary.
const program=String.raw`
$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false,$true)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false,$true)
$r=[Console]::In.ReadLine()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
if($sid.Value -cne $r.sid -or $r.name -cnotmatch '^aglit-desktop-[a-f0-9]{24}$'){throw 'Original native control owner required'}
$security=[IO.Pipes.PipeSecurity]::new();$security.SetOwner($sid);$security.SetAccessRuleProtection($true,$false)
foreach($who in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$security.AddAccessRule([IO.Pipes.PipeAccessRule]::new($who,[IO.Pipes.PipeAccessRights]::FullControl,[Security.AccessControl.AccessControlType]::Allow))}
$pipe=[IO.Pipes.NamedPipeServerStream]::new($r.name,[IO.Pipes.PipeDirection]::InOut,1,[IO.Pipes.PipeTransmissionMode]::Byte,[IO.Pipes.PipeOptions]::Asynchronous,4096,4096,$security)
try{
 [Console]::Out.WriteLine('{"kind":"aglit-development-control-pipe-ready-v1"}');[Console]::Out.Flush()
 while($true){
  $pipe.WaitForConnection()
  try{
   $inputBytes=[IO.MemoryStream]::new();$buffer=New-Object byte[] 2049;$deadline=[DateTime]::UtcNow.AddSeconds(150)
   try{
    while($true){
     $remaining=[int][Math]::Max(0,($deadline-[DateTime]::UtcNow).TotalMilliseconds);if(!$remaining){throw 'Control request expired'}
     $read=$pipe.ReadAsync($buffer,0,$buffer.Length);if(!$read.Wait($remaining)){throw 'Control request expired'};$count=$read.Result
     if(!$count -or $inputBytes.Length+$count -gt 2048){throw 'Bounded control request required'}
     $at=[Array]::IndexOf($buffer,[byte]10,0,$count)
     $inputBytes.Write($buffer,0,$count)
     if($at -ge 0){if($at -ne $count-1){throw 'One control request required'};break}
    }
    $line=[Text.UTF8Encoding]::new($false,$true).GetString($inputBytes.ToArray()).TrimEnd([char]10)
   }finally{$inputBytes.Dispose()}
   [Console]::Out.WriteLine((@{kind='aglit-development-control-pipe-request-v1';line=$line}|ConvertTo-Json -Compress));[Console]::Out.Flush()
   $reply=[Console]::In.ReadLineAsync();if(!$reply.Wait(150000) -or !$reply.Result -or $reply.Result.Length -gt 4096){throw 'Control result unavailable'}
   $encoded=[Text.UTF8Encoding]::new($false,$true).GetBytes($reply.Result+[char]10);$pipe.Write($encoded,0,$encoded.Length);$pipe.Flush()
  }catch{[Console]::Error.WriteLine('Native development control request failed')}
  finally{if($pipe.IsConnected){$pipe.Disconnect()}}
 }
}finally{$pipe.Dispose()}
`;
type Generation=RetainedWindowsDevelopmentGeneration;
const closed=(v:any,keys:string[])=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');

/** replace adopts custody on invocation. It releases a rejected candidate only
 * after its owned children have joined; ambiguous outcomes retain custody. */
export async function startWindowsCustomerDevelopmentControl(replace:(candidate:Generation)=>Promise<void>){
  const admission=admittedWindowsDevelopmentSource();if(!admission)throw Error('The native Windows development entry is required');
  const identity=createHash('sha256').update(admission.owner.vmId+'\0'+admission.sourceSessionId+'\0'+admission.owner.guestSid).digest('hex').slice(0,24);
  const name='aglit-desktop-'+identity;
  const system=process.env.SystemRoot;if(!system||!path.win32.isAbsolute(system))throw Error('Native Windows control is required');
  const env={...process.env};for(const key of Object.keys(env))if(key.toLowerCase()==='psmodulepath')delete env[key];
  env.PSModulePath=path.join(system,'System32/WindowsPowerShell/v1.0/Modules');
  const child=spawn(path.join(system,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(program,'utf16le').toString('base64')],{windowsHide:true,env,stdio:['pipe','pipe','ignore']});
  let closing=false,ready=false,buffer='',selected=admission.generationSha256,pending:Promise<void>|undefined;
  const exit=new Promise<{code:number|null;signal:NodeJS.Signals|null}>(resolve=>child.once('close',(code,signal)=>resolve({code,signal})));
  child.stdin.on('error',()=>{});
  const stopAtExit=()=>child.kill();process.once('exit',stopAtExit);
  let resolveReady!:()=>void,rejectReady!:(error:Error)=>void;
  const started=new Promise<void>((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});
  const timer=setTimeout(()=>rejectReady(Error('The native development control did not start')),20000);
  const fail=()=>{rejectReady(Error('The original native development control ended'));child.kill();};
  child.once('error',fail);child.once('exit',()=>{if(!closing)fail();});
  const respond=async(line:string)=>{
    admission.assertCurrent();const request=JSON.parse(line);
    if(!closed(request,request.action==='replace'?['kind','id','action','generationSha256']:['kind','id','action'])||
      request.kind!=='aglit-development-generation-control-v1'||!['status','replace'].includes(request.action)||
      typeof request.id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(request.id)||
      request.action==='replace'&&(typeof request.generationSha256!=='string'||!/^[a-f0-9]{64}$/.test(request.generationSha256)))throw Error('A closed development request is required');
    let error:string|undefined;
    if(request.action==='replace'&&request.generationSha256!==selected){
      let candidate:Generation|undefined;
      try{candidate=await admission.prepareGeneration(request.generationSha256);admission.assertCurrent();const adopted=candidate;candidate=undefined;await replace(adopted);selected=request.generationSha256;}
      catch{await candidate?.close();error='The updated development runtime did not become ready';}
    }
    admission.assertCurrent();if(!closing)child.stdin.write(JSON.stringify({kind:'aglit-development-generation-result-v1',id:request.id,state:error?'failed':'ready',generationSha256:selected,...(error?{error}:{})})+'\n');
  };
  child.stdout.setEncoding('utf8');child.stdout.on('data',chunk=>{
    buffer+=chunk;if(buffer.length>8192){fail();return;}
    let end:number;while((end=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,end).replace(/\r$/,'');buffer=buffer.slice(end+1);
      try{const value=JSON.parse(line);
        if(!ready&&closed(value,['kind'])&&value.kind==='aglit-development-control-pipe-ready-v1'){ready=true;clearTimeout(timer);resolveReady();continue;}
        if(!ready||closing||pending||!closed(value,['kind','line'])||value.kind!=='aglit-development-control-pipe-request-v1'||typeof value.line!=='string'||Buffer.byteLength(value.line)>2048)throw Error('Invalid native control message');
        pending=respond(value.line).catch(()=>{if(!closing)fail();}).finally(()=>{pending=undefined;});
      }catch{fail();}
    }
  });
  child.stdin.write(JSON.stringify({name,sid:admission.owner.guestSid})+'\n');
  try{await started;admission.assertCurrent();}
  catch(error){closing=true;child.kill();await exit;process.removeListener('exit',stopAtExit);throw error;}
  finally{clearTimeout(timer);}
  return {pipePath:'\\\\.\\pipe\\'+name,async close(){if(closing){await exit;return;}closing=true;await pending;child.kill();await exit;process.removeListener('exit',stopAtExit);}};
}
