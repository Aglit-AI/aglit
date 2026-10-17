'use strict';
// Serialized into the original physical host. Read-only: no app/VM launch,
// connection refresh, tool dispatch, credential read, process stop or retry.
function collectHostBridgeEvidence(input){
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),cp=require('node:child_process');
 const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
 const closed=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
 const id=v=>typeof v==='string'&&/^[A-Za-z0-9._-]{1,128}$/.test(v);
 if(!closed(input,['deviceId','physicalHost','deviceFingerprint','hostSource','installerSha256','windowsPublisher','executionIds'])||!/^[a-f0-9]{16}$/.test(input.deviceId)||!/^[a-z0-9-]+\.tailnet\.ts\.net$/.test(input.physicalHost)||![input.deviceFingerprint,input.installerSha256].every(v=>/^[a-f0-9]{64}$/.test(v))||!/^[a-f0-9]{40}$/.test(input.hostSource)||!Array.isArray(input.executionIds)||input.executionIds.length>16||new Set(input.executionIds).size!==input.executionIds.length||input.executionIds.some(v=>!id(v)))throw Error('Closed original host evidence scope required');
 const win=process.platform==='win32';
 if(win?(!closed(input.windowsPublisher,['subject','certificateThumbprint'])||typeof input.windowsPublisher.subject!=='string'||input.windowsPublisher.subject.length>1024||/[\r\n\0]/.test(input.windowsPublisher.subject)||!/(?:^|,\s*)CN=Aglit AI(?:,|$)/.test(input.windowsPublisher.subject)||!/^[A-F0-9]{40}$/.test(input.windowsPublisher.certificateThumbprint)):input.windowsPublisher!==null)throw Error('Exact native publisher binding required');
 if(!win&&process.platform!=='darwin')throw Error('Original native host required');
 const profile=win?path.join(process.env.APPDATA,'Aglit Customer Host'):path.join(os.homedir(),'Library/Application Support/Aglit Customer Host');
 const directory=path.join(profile,'host-bridge-audit-v1');
 function read(file,max=65536,privateFile=false){
  const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size<1||s.size>max||fs.realpathSync(file)!==path.resolve(file)||!win&&privateFile&&(s.uid!==process.getuid()||(s.mode&0o077)!==0))throw Error('Private native bridge receipt unavailable');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));
  try{const b=Buffer.alloc(max+1);let n=0,k;while(n<b.length&&(k=fs.readSync(fd,b,n,b.length-n,null))>0)n+=k;const a=fs.fstatSync(fd),current=fs.lstatSync(file);if(n>max||[a,current].some(x=>x.dev!==s.dev||x.ino!==s.ino||x.size!==s.size||x.mtimeMs!==s.mtimeMs||x.ctimeMs!==s.ctimeMs))throw Error('Native bridge evidence changed');return b.subarray(0,n);}finally{fs.closeSync(fd);}
 }
 function powershell(script,value){return cp.execFileSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{input:JSON.stringify(value),encoding:'utf8',timeout:15000,maxBuffer:32768,windowsHide:true}).trim();}
 function privatePath(file,isDirectory){
  const s=fs.lstatSync(file);if(s.isSymbolicLink()||s.isDirectory()!==isDirectory||fs.realpathSync(file)!==path.resolve(file)||!win&&(s.uid!==process.getuid()||(s.mode&0o077)!==0))throw Error('Private native bridge owner unavailable');
  if(win){const result=powershell("$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$acl=Get-Acl -LiteralPath $r.path;if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){exit 1};foreach($rule in $acl.Access){if($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -notin @($sid,'S-1-5-18')){exit 1}};[Console]::Write('private')",{path:file});if(result!=='private')throw Error('Private native bridge owner unavailable');}
 }
 privatePath(profile,true);if(fs.existsSync(directory))privatePath(directory,true);
 const appCandidates=win?[path.join(process.env.LOCALAPPDATA,'Programs/Aglit AI')]:[path.join(os.homedir(),'Applications/Aglit AI.app'),'/Applications/Aglit AI.app'];
 const apps=[];for(const app of appCandidates){const resources=path.join(app,win?'resources':'Contents/Resources'),entryFile=path.join(resources,'customer-host-entry.json');if(!fs.existsSync(entryFile))continue;const bytes=read(entryFile,16384),entry=JSON.parse(bytes);if(entry.kind==='aglit-customer-controller-entry-v1'&&entry.sourceCommit===input.hostSource)apps.push({app,entryFile,entryDigest:hash(bytes),executable:path.join(app,win?'Aglit AI.exe':'Contents/MacOS/Aglit AI')});}
 if(apps.length!==1)throw Error('Exact installed host source is missing or ambiguous');const installed=apps[0];
 if(win){const valid=powershell("$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$sig=Get-AuthenticodeSignature -LiteralPath $r.file;if($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -cne $r.publisher.subject -or $sig.SignerCertificate.Thumbprint.ToUpperInvariant() -cne $r.publisher.certificateThumbprint){exit 1};[Console]::Write('signed')",{file:installed.executable,publisher:input.windowsPublisher});if(valid!=='signed')throw Error('Installed native publisher differs');}
 else{cp.execFileSync('/usr/bin/codesign',['--verify','--strict','--deep','--all-architectures','-R','=anchor apple generic and identifier \"ai.aglit.desktop\" and certificate leaf[subject.OU] = \"8DVJD3J343\"',installed.app],{stdio:['ignore','pipe','pipe'],timeout:15000,maxBuffer:32768});const assessment=cp.spawnSync('/usr/sbin/spctl',['--assess','--type','execute','--verbose=2',installed.app],{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:30000,maxBuffer:32768});if(assessment.error||assessment.signal||assessment.status!==0||!String(assessment.stderr).split('\n').includes('source=Notarized Developer ID'))throw Error('Installed native notarization differs');}
 const enrollmentFile=win?path.join(process.env.ProgramData,'Aglit AI Host Controller/managed/host-vm-enrollment.json'):'/Library/Application Support/Aglit AI/managed/host-vm-enrollment.json';
 const enrollmentBytes=read(enrollmentFile,32768),enrollment=JSON.parse(enrollmentBytes),enrollmentSha256=hash(enrollmentBytes);
 let identity;
 if(!win){
  const s=fs.lstatSync(enrollmentFile);if(s.uid!==0||(s.mode&0o022)!==0||enrollment.kind!=='aglit-managed-mac-host-enrollment-v1'||enrollment.uid!==process.getuid())throw Error('Original administrative host enrollment required');
  const native=cp.execFileSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8',timeout:5000,maxBuffer:32768}),uuid=native.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/);
  if(!uuid||uuid[1].toUpperCase()!==enrollment.physicalHostUuid.toUpperCase())throw Error('Original physical host changed');
  const vmConfig=read(path.join(enrollment.vmDirectory,'config.json'),65536);if(hash(vmConfig)!==enrollment.vmConfigSha256||fs.realpathSync(path.join(os.homedir(),'.tart/vms',enrollment.options.vmId))!==enrollment.vmDirectory)throw Error('Original VM configuration changed');
  identity={deviceId:enrollment.deviceId,deviceFingerprint:hash(crypto.createPublicKey(enrollment.devicePublicKey).export({type:'spki',format:'der'})),vmId:enrollment.options.vmId,hostBinding:enrollment.physicalHostUuid,enrollmentSha256};
 }else{
  const result=JSON.parse(powershell("$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;foreach($p in @((Split-Path -Parent (Split-Path -Parent $r.file)),(Split-Path -Parent $r.file),$r.file)){$acl=Get-Acl -LiteralPath $p;if(!$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @('S-1-5-32-544','S-1-5-18')){exit 1};foreach($rule in $acl.Access){$who=$rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value;if($rule.AccessControlType -ne 'Allow' -or $who -notin @('S-1-5-32-544','S-1-5-18',$sid) -or ($who -eq $sid -and ([int]$rule.FileSystemRights -band 0xD0116))){exit 1}}};$e=Get-Content -LiteralPath $r.file -Raw|ConvertFrom-Json;if($e.kind -cne 'aglit-managed-windows-hyperv-enrollment-v1' -or $e.runtimeSid -cne $sid){exit 1};$h=[Security.Cryptography.SHA256]::Create();try{$binding='customer-windows:'+([BitConverter]::ToString($h.ComputeHash([Text.Encoding]::UTF8.GetBytes(([string](Get-CimInstance Win32_ComputerSystemProduct).UUID).ToLowerInvariant())))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()};$vm=Get-VM -Id ([guid]$e.vmId);if($e.hostBinding -cne $binding -or $vm.Name -cne $e.vmName -or $vm.State -ne 'Running'){exit 1};[pscustomobject]@{deviceId=$e.deviceId;deviceFingerprint=$e.publicKeyFingerprint;vmId=$e.vmId;hostBinding=$e.hostBinding}|ConvertTo-Json -Compress",{file:enrollmentFile}));
  identity={...result,enrollmentSha256};
 }
 if(identity.deviceId!==input.deviceId||identity.deviceFingerprint!==input.deviceFingerprint)throw Error('Original enrolled device identity differs');
 const keys=['kind','sourceCommit','entrySha256','instanceId','pid','connectionId','connectedAt','deviceId','deviceFingerprint','vmId','hostBinding','enrollmentSha256','executionId','agentId','sessionId','toolName','action','codeSha256','requestSha256','startedAt'];
 function assertNativeOwner(intent){let birth;
  if(win){birth=Number(powershell("$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$r.pid);$o=Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid;if($o.ReturnValue -ne 0 -or $o.Sid -cne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value -or $p.ExecutablePath -ine $r.executable){exit 1};[Console]::Write(([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds())",{pid:intent.pid,executable:installed.executable}));}
  else{const raw=cp.execFileSync('/bin/ps',['-p',String(intent.pid),'-o','uid=,lstart=,comm='],{env:{...process.env,LC_ALL:'C'},encoding:'utf8',timeout:5000,maxBuffer:32768}).trim(),m=raw.match(/^(\d+)\s+(.{24})\s+(.+)$/);if(!m||Number(m[1])!==process.getuid()||m[3]!==installed.executable)throw Error('Original native host process differs');birth=Date.parse(m[2]);}
  if(!Number.isSafeInteger(birth)||birth<1||intent.startedAt<birth||intent.connectedAt<birth)throw Error('Original native host occurrence differs');return birth;
 }
 const records=[],owners=[];
 for(const executionId of input.executionIds){
  const intentFile=path.join(directory,'intent-'+executionId+'.json'),resultFile=path.join(directory,'result-'+executionId+'.json');
  if(!fs.existsSync(intentFile)){if(fs.existsSync(resultFile))throw Error('Original bridge intent missing');records.push({executionId,state:'absent',receipt:null});continue;}
  privatePath(intentFile,false);const intent=JSON.parse(read(intentFile,65536,true));
  if(!closed(intent,keys)||intent.kind!=='aglit-host-bridge-control-v1'||intent.executionId!==executionId||intent.sourceCommit!==input.hostSource||intent.entrySha256!==installed.entryDigest||Object.keys(identity).some(k=>intent[k]!==identity[k])||![intent.instanceId,intent.connectionId,intent.agentId,intent.sessionId].every(id)||!Number.isSafeInteger(intent.pid)||intent.pid<1||!Number.isSafeInteger(intent.startedAt)||!Number.isSafeInteger(intent.connectedAt)||intent.connectedAt>intent.startedAt||intent.startedAt>Date.now()+5000||!['p1_codex_computer','p1_codex_browser','p1_terminal'].includes(intent.toolName)||!['execute','capture','open','view','close'].includes(intent.action)||!(/^[a-f0-9]{64}$/.test(intent.requestSha256))||intent.codeSha256!==null&&!/^[a-f0-9]{64}$/.test(intent.codeSha256))throw Error('Original host bridge request differs');
  assertNativeOwner(intent);if(owners.length&&owners.some(v=>v.pid!==intent.pid||v.instanceId!==intent.instanceId))throw Error('Original host controller occurrence changed');owners.push(intent);
  if(!fs.existsSync(resultFile)){records.push({executionId,state:'pending',receipt:null});continue;}
  privatePath(resultFile,false);const receipt=JSON.parse(read(resultFile,65536,true));
  if(!closed(receipt,[...keys,'completedAt','status','responseSha256','transport'])||keys.some(k=>receipt[k]!==intent[k])||!Number.isSafeInteger(receipt.completedAt)||receipt.completedAt<receipt.startedAt||receipt.completedAt>Date.now()+5000||!Number.isInteger(receipt.status)||receipt.status<100||receipt.status>599||!/^[a-f0-9]{64}$/.test(receipt.responseSha256))throw Error('Actual host bridge response differs');
  const t=receipt.transport;if(!closed(t,['kind','connectionId','previousConnectionId','reconnected','previousClosed'])||t.kind!=='authenticated-product-http'||!id(t.connectionId)||t.previousConnectionId!==null&&!id(t.previousConnectionId)||typeof t.reconnected!=='boolean'||typeof t.previousClosed!=='boolean'||t.reconnected&&(!t.previousClosed||!t.previousConnectionId||t.previousConnectionId===t.connectionId))throw Error('Actual host control transport evidence required');
  records.push({executionId,state:'observed',receipt});
 }
 for(const owner of owners)assertNativeOwner(owner);
 if(hash(read(enrollmentFile,32768))!==enrollmentSha256||hash(read(installed.entryFile,16384))!==installed.entryDigest)throw Error('Original host custody changed during inspection');
 return{kind:'aglit-host-bridge-observation-v1',checkedAt:Date.now(),deviceId:input.deviceId,physicalHost:input.physicalHost,hostSource:input.hostSource,installerSha256:input.installerSha256,...identity,records};
}
module.exports={collectHostBridgeEvidence};
