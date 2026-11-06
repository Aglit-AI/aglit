import {customerWindowsPrivateFilePrelude} from './customer-windows-private-file';
import {customerWindowsHostTransport} from './customer-windows-host-transport';

/** Fixed native owner's one-use normal provider turn. Local SDK authorization
 * and all agent/tool approvals remain enforced; no direct tool-execution grant. */
export const WINDOWS_RELEASE_GUEST_PROGRAM=String.raw`
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const root=path.join(process.env.LOCALAPPDATA,'Aglit Customer Guest/profile');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const canonical=x=>JSON.stringify(x,(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const need=(x)=>{if(!x)throw Error('Original release check unavailable; inspect retained attempt')};
const stamp=s=>[s.dev,s.ino,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
const ps=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
function privateItem(file){
 const st=fs.lstatSync(file);need(!st.isSymbolicLink()&&fs.realpathSync(file).toLowerCase()===file.toLowerCase());
 const source="$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$s=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$i=Get-Item -LiteralPath $r.file -Force;$a=Get-Acl -LiteralPath $r.file;if(($i.Attributes -band [IO.FileAttributes]::ReparsePoint)-or $a.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $s){throw 'Private original guest required'};foreach($e in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($e.AccessControlType -ne 'Allow'-or $e.IdentityReference.Value -notin @($s,'S-1-5-18')){throw 'Private original guest required'}};[Console]::Write('private')";
 need(cp.execFileSync(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',source],{input:JSON.stringify({file}),encoding:'utf8',timeout:10000,maxBuffer:1024,windowsHide:true}).trim()==='private');
}
function bytes(file,limit=1048576){
 need(path.resolve(file).startsWith(root+path.sep));let p=path.dirname(file);for(;;){privateItem(p);if(p===root)break;need(p.startsWith(root+path.sep));p=path.dirname(p)}privateItem(file);
 const s=fs.lstatSync(file);need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size>0&&s.size<=limit&&fs.realpathSync(file).toLowerCase()===file.toLowerCase());
 const fd=fs.openSync(file,fs.constants.O_RDONLY);try{need(stamp(s)===stamp(fs.fstatSync(fd)));const b=fs.readFileSync(fd);need(stamp(s)===stamp(fs.fstatSync(fd))&&stamp(s)===stamp(fs.lstatSync(file)));return b}finally{fs.closeSync(fd)}
}
const json=(relative,limit)=>JSON.parse(bytes(path.join(root,relative),limit));
const owner=json('native-local-owner.json');need(canonical(owner)===canonical(data.owner));
const key=bytes(path.join(root,'app-rsa-key.pem'),65536);try{need(hash(crypto.createPublicKey(key).export({type:'spki',format:'der'}))===data.selector.deviceFingerprint)}finally{key.fill(0)};
const cfgBytes=bytes(path.join(root,'ipc/sdk-ipc.json'),16384),cfg=JSON.parse(cfgBytes),origin=new URL(cfg.httpBaseUrl);
need(origin.href==='http://127.0.0.1:49117/'&&typeof cfg.token==='string'&&cfg.token.length>=16&&cfg.token.length<=8192);
const request=async(route,body)=>{
 need(bytes(path.join(root,'ipc/sdk-ipc.json'),16384).equals(cfgBytes)&&canonical(json('native-local-owner.json'))===canonical(owner));
 const response=await fetch(new URL(route,origin),{method:body===undefined?'GET':'POST',headers:{'x-aglit-sdk-authorization':cfg.token,'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'error',signal:AbortSignal.timeout(15000)});
 need(response.ok&&response.body);const chunks=[];let size=0;for await(const chunk of response.body){size+=chunk.length;need(size<=8*1024**2);chunks.push(Buffer.from(chunk))}return JSON.parse(Buffer.concat(chunks).toString('utf8'));
};
const nativeProcess=pid=>JSON.parse(cp.execFileSync(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',"$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$r.pid);if(!$p-or !(Get-NetTCPConnection -State Listen -LocalPort ([int]$r.port)|Where-Object OwningProcess -eq $p.ProcessId)){throw 'Actual serving process required'};$o=Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid;if($o.ReturnValue -ne 0-or $o.Sid -cne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value){throw 'Original process owner required'};$sha=[Security.Cryptography.SHA256]::Create();try{$birth=([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($p.CreationDate.ToUniversalTime().ToString('o'))))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()};@{pid=[int]$p.ProcessId;birthDigest=$birth;executableSha256=(Get-FileHash -LiteralPath $p.ExecutablePath -Algorithm SHA256).Hash.ToLowerInvariant()}|ConvertTo-Json -Compress"],{input:JSON.stringify({pid,port:livePort}),encoding:'utf8',timeout:10000,maxBuffer:4096,windowsHide:true}));
let livePort,runtime;
async function live(){
 const status=await request('/__aglit/deploy/status'),s=status.supervisor,g=s?.generations?.[s.activeGenerationId];need(status.success===true&&g?.status==='ready'&&Number.isSafeInteger(g.pid)&&g.pid>1&&Number.isSafeInteger(g.mainPort)&&g.mainPort>0&&g.mainPort<=65535);
 const inventory=await request('/__aglit/deploy/inventory'),row=inventory.generations?.find(x=>x.id===g.id);need(inventory.deviceId===data.selector.deviceId&&inventory.activeGenerationId===g.id&&row?.live===true&&row.pid===g.pid);livePort=g.mainPort;
 const health=await fetch('http://127.0.0.1:'+livePort+'/health',{redirect:'error',signal:AbortSignal.timeout(10000)});need(health.ok);const h=await health.json(),b=h.buildInfo;
 need(h.status==='ok'&&h.generationId===g.id&&b?.dirty===false&&b.gitCommit===row.gitCommit&&/^[a-f0-9]{64}$/.test(b.fingerprint));
 if(data.selector.package==='desktop-app')need(b.gitCommit===data.selector.sourceCommit&&b.version===data.selector.version&&b.fingerprint===data.buildFingerprint);
 const v={generationId:g.id,sourceCommit:b.gitCommit,version:b.version,fingerprint:b.fingerprint,...nativeProcess(g.pid)};if(runtime)need(canonical(v)===canonical(runtime));return v;
}
runtime=await live();
const selection=json('windows-model-selection.json');need(selection.installationId===owner.installationId&&selection.vmId===owner.vmId&&selection.guestSid===owner.guestSid&&selection.enrollmentRevision===owner.enrollmentRevision);
const account=json('provider-account-copies/'+selection.provider+'.json');need(account.installationId===owner.installationId&&account.vmId===owner.vmId&&account.accountId===selection.accountId&&account.guestSid===owner.guestSid&&account.provider===selection.provider);
const directory=path.join(root,'public-release-check-v1');
if(data.observe===true){
 const proof=json('public-release-check-v1/completed-'+data.requestId+'.json',65536);
 need(proof.employeeId===data.employeeId&&proof.requestId===data.requestId&&proof.deviceId===data.selector.deviceId&&proof.deviceFingerprint===data.selector.deviceFingerprint&&proof.ownerSha256===hash(canonical(owner))&&canonical(proof.runtime)===canonical(runtime)&&proof.selectionSha256===hash(canonical(selection))&&proof.accountSha256===hash(canonical(account)));
 const job=await request('/customer-guest/session-job-state',{sessionId:proof.sessionId});
 const chat=(await request('/chats/'+encodeURIComponent(proof.sessionId)+'?includeMessages=true&includeToolExecutions=true&includeFullToolData=true')).conversation;
 const settled=await request('/customer-guest/session-job-state',{sessionId:proof.sessionId});need(settled.state==='completed'&&settled.sessionId===proof.sessionId&&settled.local_installation_id===owner.installationId);
 need(chat?.employeeId===proof.employeeId&&chat.id===proof.sessionId&&hash(canonical(chat.toolExecutions||[]))===proof.ledgerSha256&&job.state==='completed'&&job.local_installation_id===owner.installationId);
 for(const a of proof.artifacts){need(typeof a.filename==='string'&&/^[A-Za-z0-9_.-]{1,384}\.json$/.test(a.filename)&&a.filename.endsWith('_'+a.id+'.json'));need(hash(bytes(path.join(root,'agents',proof.employeeId,'sessions',proof.sessionId,'tool-use',a.filename),2*1024**2))===a.sha256)}
 await live();process.stdout.write(JSON.stringify(proof));return;
}

// Write-only fixed journal; explicit SID/SYSTEM security at file birth, no
// post-write ACL repair. Existing intent is never cleared or replayed.
function write(phase,value){
 need(['intent','session','completed'].includes(phase)&&/^[a-f0-9]{64}$/.test(data.requestId));
 const source="$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;$root=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest\\profile';$directory=Join-Path $root 'public-release-check-v1';$a=New-Object Security.AccessControl.DirectorySecurity;$a.SetOwner($sid);$a.SetAccessRuleProtection($true,$false);foreach($who in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))){$a.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))};if(!(Test-Path -LiteralPath $directory)){[void]([IO.DirectoryInfo]::new($directory).Create($a))};$i=Get-Item -LiteralPath $directory -Force;$actual=Get-Acl -LiteralPath $directory;if(!$i.PSIsContainer-or ($i.Attributes -band [IO.FileAttributes]::ReparsePoint)-or !$actual.AreAccessRulesProtected-or $actual.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value){throw 'Private journal required'};foreach($e in $actual.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($e.AccessControlType -ne 'Allow'-or $e.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Private journal required'}};if($r.phase -notin @('intent','session','completed')-or $r.id -cnotmatch '^[a-f0-9]{64}$'){throw 'Closed release journal required'};$file=Join-Path $directory ($r.phase+'-'+$r.id+'.json');$a=New-Object Security.AccessControl.FileSecurity;$a.SetOwner($sid);$a.SetAccessRuleProtection($true,$false);foreach($who in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))){$a.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','Allow')))};$b=[Convert]::FromBase64String($r.bytes);if($b.Length -lt 1-or $b.Length -gt 65536){throw 'Bounded journal required'};$s=[IO.FileStream]::new($file,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::FullControl,[IO.FileShare]::None,4096,[IO.FileOptions]::WriteThrough,$a);try{$s.Write($b,0,$b.Length);$s.Flush($true)}finally{$s.Dispose()};[Console]::Write('written')";
 need(cp.execFileSync(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',source],{input:JSON.stringify({phase,id:data.requestId,bytes:Buffer.from(JSON.stringify(value)).toString('base64')}),encoding:'utf8',timeout:10000,maxBuffer:1024,windowsHide:true}).trim()==='written');
}
const startedAt=Date.now();write('intent',{requestId:data.requestId,selector:data.selector,runtime,ownerSha256:hash(canonical(owner)),startedAt});
need(typeof data.employeeId==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(data.employeeId));const agent=(await request('/agents/'+encodeURIComponent(data.employeeId))).agent;need(agent?.id===data.employeeId);const employeeId=agent.id;
const created=await request('/chats/init',{employeeId,context:'public-release-verification',remotelyInitiated:true,focus:false});need(created.success===true&&created.employeeId===employeeId&&/^[A-Za-z0-9_-]{1,128}$/.test(created.sessionId));const sessionId=created.sessionId;
write('session',{requestId:data.requestId,employeeId,sessionId,startedAt});
// These literal, harmless tool arguments are source-owned. A caller cannot
// substitute a command, select another chat, approve a tool or resume work.
const windowId='aglit-release-'+data.requestId.slice(0,24),marker='AGLIT_RELEASE_'+data.requestId;
const command='powershell.exe -NoLogo -NoProfile -NonInteractive -Command "Write-Output '+marker+'; Write-Output COMMAND_EXIT_STATUS=0"';
const prompt='Check this installed public release in this new conversation only. Keep all normal approvals and restrictions. Do not retry failed mutations, inspect unrelated sessions, alter settings, install anything, or substitute an asserted result. Use normal p1 tools: set this chat title to Verify public release tools and create its task. Call p1_codex_computer execute with code exactly "await cua.getState();" and title "Inspect native computer availability"; read its actual native inventory, then call p1_codex_computer close. Open p1_terminal with windowId '+JSON.stringify(windowId)+', name "Public release verification", and command exactly '+JSON.stringify(command)+'. View that exact terminal until its actual process is idle and its output contains separate lines '+marker+' and COMMAND_EXIT_STATUS=0, then close that exact terminal. If any normal approval is needed, leave it pending and report that blocker. Finish with an ordinary final reply only after the tools have actually completed. No generated success receipts.';
await request('/chats/stream',{employeeId,sessionId,query:prompt});
const successful=t=>t&&t.isError===false&&t.toolExecutionContext?.status==='completed'&&t.metadata?.isExecuting===false&&t.approvalStatus!=='pending'&&t.approvalStatus!=='rejected'&&(!t.requiresApproval||t.approvalStatus==='approved');
const deadline=Date.now()+5*60000;let chat,job;
for(;;){
 await live();job=await request('/customer-guest/session-job-state',{sessionId});need(job.local_installation_id===owner.installationId&&job.sessionId===sessionId&&!['held','cancelled'].includes(job.state));
 // Read the ledger after terminal state, then join that same completed state
 // again. Never retain an earlier executing snapshot across completion.
 chat=(await request('/chats/'+encodeURIComponent(sessionId)+'?includeMessages=true&includeToolExecutions=true&includeFullToolData=true')).conversation;
 need(chat&&chat.id===sessionId&&chat.employeeId===employeeId&&!chat.sessionContext?.__aglitPlaceholderSnapshot&&!chat.hasPendingApproval&&(!chat.pendingApprovals||chat.pendingApprovals.length===0)&&!chat.pausedAction);
 if(job.state==='completed'){
  const settled=await request('/customer-guest/session-job-state',{sessionId});need(settled.state==='completed'&&settled.sessionId===sessionId&&settled.local_installation_id===owner.installationId);
  if(Array.isArray(chat.toolExecutions)&&chat.toolExecutions.length>0&&chat.toolExecutions.every(successful))break;
 }
 need(Date.now()<deadline);await new Promise(r=>setTimeout(r,3000));
}
const users=(chat.messages||[]).filter(x=>x.role==='user'&&x.hidden!==true);need(users.length===1&&users[0].content===prompt&&Date.parse(users[0].timestamp)>=startedAt);
const tools=chat.toolExecutions||[];need(tools.length>0&&tools.length<=256);

function result(t){const r=t.fullToolData?.response;need(r&&r.isError!==true);let value=r._meta?.result??r.structuredContent;try{value??=JSON.parse(r.content?.find(c=>c.type==='text')?.text)}catch{}return{raw:r,value};}
function one(name,action,predicate){const rows=tools.filter(t=>t.toolName===name&&t.arguments?.action===action&&predicate(t));need(rows.length===1&&successful(rows[0]));const t=rows[0],filename=t.metadata?.toolUseFileName;need(t.metadata?.employeeId===employeeId&&typeof filename==='string'&&/^[A-Za-z0-9_.-]{1,384}\.json$/.test(filename)&&filename.endsWith('_'+t.id+'.json'));const b=bytes(path.join(root,'agents',employeeId,'sessions',sessionId,'tool-use',filename),2*1024**2),a=JSON.parse(b);need(a.request?.toolName===name&&canonical(a.request.arguments)===canonical(t.arguments)&&a.metadata?.employeeId===employeeId&&(a.metadata?.id===undefined||a.metadata.id===t.id)&&(a.metadata?.toolExecutionId===undefined||a.metadata.toolExecutionId===t.id)&&(a.metadata?.sessionId===undefined||a.metadata.sessionId===sessionId)&&(a.response?._meta?.executionId===undefined||a.response._meta.executionId===t.id)&&a.metadata?.isExecuting===false&&a.metadata?.status==='completed'&&a.isError===false&&canonical(a.response)===canonical(t.fullToolData?.response)&&a.timestamp===t.fullToolData?.timestamp&&Date.parse(a.timestamp)>=startedAt&&Date.parse(a.timestamp)<=Date.now());return{tool:t,filename,artifactSha256:hash(b),...result(t)};}
const snapshot=json('agents/'+employeeId+'/sessions/'+sessionId+'/agent.json',2097152),sessionConfig=json('agents/'+employeeId+'/sessions/'+sessionId+'/session-config.json',2097152);
const harness=selection.provider==='grok'?'codex':selection.provider;for(const v of [snapshot,sessionConfig])need(v.providerSettings?.chatProvider===harness&&v.providerSettings?.chatModel===selection.model);
need(tools.every(successful));
const titled=one('p1_system','set_chat_title',t=>t.arguments.createTask===true);need(titled.value?.success===true&&typeof titled.value.taskId==='string');const taskId=titled.value.taskId;need((chat.taskId||chat.sessionContext?.taskId)===taskId);
const computer=one('p1_codex_computer','execute',t=>t.arguments.code==='await cua.getState();'&&t.arguments.title==='Inspect native computer availability');need(computer.value?.success===true);
// success is a native transport envelope, and the first text block can be API
// documentation. Only a separate actual getState JSON result is inventory.
const inventories=[];
for(const block of computer.raw.content||[]){
 if(block.type!=='text'||typeof block.text!=='string'||block.text.length>2*1024**2)continue;
 let state;try{state=JSON.parse(block.text)}catch{continue}
 if(!state||Object.keys(state).sort().join(',')!=='apps,browsers')continue;
 need(Array.isArray(state.apps)&&state.apps.length>0&&state.apps.length<=4096&&Array.isArray(state.browsers)&&state.browsers.length<=128);
 for(const app of state.apps)need(app&&Object.keys(app).sort().join(',')==='displayName,id,isRunning'&&typeof app.id==='string'&&app.id.length>0&&app.id.length<=2048&&typeof app.displayName==='string'&&app.displayName.length>0&&app.displayName.length<=512&&typeof app.isRunning==='boolean');
 need(state.apps.some(app=>app.isRunning===true)&&new Set(state.apps.map(app=>app.id)).size===state.apps.length);
 for(const browser of state.browsers)need(browser&&Object.keys(browser).sort().join(',')==='family,id,metadata,name,tabs,type'&&['family','id','name','type'].every(key=>typeof browser[key]==='string'&&browser[key].length>0&&browser[key].length<=512)&&browser.metadata&&typeof browser.metadata==='object'&&!Array.isArray(browser.metadata)&&Array.isArray(browser.tabs)&&browser.tabs.length<=4096);
 inventories.push(hash(block.text));
}
need(inventories.length===1);const computerInventorySha256=inventories[0];
const computerClosed=one('p1_codex_computer','close',()=>true);need(computerClosed.value?.success===true);
const opened=one('p1_terminal','open',t=>t.arguments.windowId===windowId&&t.arguments.command===command);need(opened.value?.commandSubmitted===true&&opened.value.windowId===windowId);
const views=tools.filter(t=>t.toolName==='p1_terminal'&&t.arguments?.action==='view'&&t.arguments.windowId===windowId&&successful(t));need(views.length>0);let observed;
for(const t of views){const r=result(t).value,output=(typeof r?.output==='string'?r.output:typeof r?.stdout==='string'?r.stdout:'').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/\r/g,'');if(r?.windowId===windowId&&r.processStatus==='idle'&&r.isProcessRunning===false&&output.split('\n').includes(marker)&&output.split('\n').includes('COMMAND_EXIT_STATUS=0')){observed=t;break}}need(observed);const verifiedView=one('p1_terminal','view',t=>t.id===observed.id);need(verifiedView.value?.windowId===windowId);
const closed=one('p1_terminal','close',t=>t.arguments.windowId===windowId);need(closed.raw._meta?.sessionClosed===true&&closed.raw._meta?.windowId===windowId);
need(Date.parse(computer.tool.timestamp)<=Date.parse(computerClosed.tool.timestamp)&&Date.parse(opened.tool.timestamp)<=Date.parse(observed.timestamp)&&Date.parse(observed.timestamp)<=Date.parse(closed.tool.timestamp));
const finalJob=await request('/customer-guest/session-job-state',{sessionId});need(finalJob.state==='completed'&&finalJob.sessionId===sessionId&&finalJob.local_installation_id===owner.installationId);await live();need(canonical(json('windows-model-selection.json'))===canonical(selection)&&canonical(json('provider-account-copies/'+selection.provider+'.json'))===canonical(account));
const proof={requestId:data.requestId,deviceId:data.selector.deviceId,deviceFingerprint:data.selector.deviceFingerprint,vmId:owner.vmId,ownerSha256:hash(canonical(owner)),runtime,employeeId,sessionId,taskId,provider:selection.provider,model:selection.model,selectionSha256:hash(canonical(selection)),accountSha256:hash(canonical(account)),computerInventorySha256,ledgerSha256:hash(canonical(tools)),conversationSha256:hash(canonical(chat)),artifacts:[titled,computer,computerClosed,opened,verifiedView,closed].map(x=>({id:x.tool.id,filename:x.filename,sha256:x.artifactSha256})),terminalViewId:observed.id,startedAt,completedAt:Date.now()};write('completed',proof);process.stdout.write(JSON.stringify(proof));
`;

export const WINDOWS_RELEASE_GUEST_NATIVE=customerWindowsPrivateFilePrelude+String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if(!((Get-CimInstance Win32_ComputerSystem).Model -ceq 'VirtualBox' -or ((Get-CimInstance Win32_ComputerSystem).Model -ceq 'Virtual Machine' -and (Get-CimInstance Win32_ComputerSystem).Manufacturer -ceq 'Microsoft Corporation'))-or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $r.owner.guestHardwareId-or $sid -cne $r.owner.guestSid){throw 'Original guest required'}
$parent=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest';$node=Join-Path $parent 'host-transport-v1\node.exe'
function Private($p){$i=Get-Item -LiteralPath $p -Force;$a=Get-Acl -LiteralPath $p;if(($i.Attributes -band [IO.FileAttributes]::ReparsePoint)-or $a.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Original private guest required'};foreach($e in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($e.AccessControlType -ne 'Allow'-or $e.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Original private guest required'}}}
Private $parent;Private (Join-Path $parent 'profile');Private (Join-Path $parent 'host-transport-v1');[AglitPrivateGuestFile]::Verify($node,$sid,$true)
$i=Get-Item -LiteralPath $node -Force;if($r.nodeSha256 -cne '${customerWindowsHostTransport.sha256}' -or $i.Length -ne ${customerWindowsHostTransport.bytes} -or (Get-FileHash -LiteralPath $node -Algorithm SHA256).Hash.ToLowerInvariant() -cne '${customerWindowsHostTransport.sha256}'){throw 'Admitted original Host transport required'}
$start=[Diagnostics.ProcessStartInfo]::new();$start.FileName=$node;$start.Arguments='-e "eval(Buffer.from('''+$r.program+''',''base64'').toString(''utf8''))"';$start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.RedirectStandardInput=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
if($start.Arguments.Length+$node.Length+4 -gt 32766){throw 'Bounded fixed native command line required'}
$start.EnvironmentVariables.Clear();foreach($name in @('SystemRoot','WINDIR','TEMP','TMP','LOCALAPPDATA','USERPROFILE')){if([Environment]::GetEnvironmentVariable($name)){$start.EnvironmentVariables[$name]=[Environment]::GetEnvironmentVariable($name)}}
Add-Type -TypeDefinition @'
using System;using System.IO;using System.Text;using System.Threading.Tasks;
public static class AglitReleaseBoundedOutput {
 public static async Task<string> Read(StreamReader source,int limit){var output=new StringBuilder();var buffer=new char[4096];int read;while((read=await source.ReadAsync(buffer,0,buffer.Length))>0){if(output.Length+read>limit)throw new InvalidOperationException("Bounded release output required");output.Append(buffer,0,read);}return output.ToString();}
}
'@
$child=[Diagnostics.Process]::new();$child.StartInfo=$start
try{if(!$child.Start()){throw 'Owned release collector required'};$child.StandardInput.Write(($r.data|ConvertTo-Json -Depth 12 -Compress));$child.StandardInput.Close();$read=[AglitReleaseBoundedOutput]::Read($child.StandardOutput,65536);$errors=[AglitReleaseBoundedOutput]::Read($child.StandardError,1024);$deadline=[DateTime]::UtcNow.AddSeconds(420);while(!$child.WaitForExit(100)){if($read.IsFaulted-or $errors.IsFaulted-or [DateTime]::UtcNow -gt $deadline){break}};if(!$child.HasExited){$child.Kill();if(!$child.WaitForExit(5000)){throw 'Release collector closure unconfirmed'};throw 'Release verification unresolved'};if($child.ExitCode -ne 0-or !$read.Wait(2000)-or $read.Result.Length -gt 65536-or !$errors.Wait(2000)-or $errors.Result.Length -gt 0){throw 'Release verification unresolved'};[Console]::Write($read.Result)}finally{if($child.HasExited){$child.Dispose()}else{throw 'Release collector closure unconfirmed'}}
`;

export function windowsReleaseGuestProgram():string {
 return String.raw`let input='';process.stdin.on('data',chunk=>{input+=chunk;if(Buffer.byteLength(input)>16384)process.exit(1)});process.stdin.on('end',async()=>{try{const data=JSON.parse(input);`+WINDOWS_RELEASE_GUEST_PROGRAM+String.raw`}catch{process.exitCode=1}});`;
}
