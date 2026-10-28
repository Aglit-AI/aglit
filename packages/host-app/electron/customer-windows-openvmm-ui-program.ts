import {customerWindowsGuestUiProgram} from '../electron/customer-windows-guest-ui-program';
import {customerWindowsGuestUiRelay} from '../electron/customer-windows-guest-ui-relay';

/** Preserve the shared PowerShell admission and Node protocol. The admitted Node
 * inherits SSH's byte streams directly; PowerShell never pumps live RPC bytes. */
export function openVmmGuestUiProgram():string {
 const bootstrap=String.raw`
const openVmmScopePath=process.env.AGLIT_OPENVMM_UI_SCOPE;
const openVmmScopeHash=process.env.AGLIT_OPENVMM_UI_SCOPE_SHA256;
if(typeof openVmmScopePath!=='string'||!/^openvmm-ui-scope-[a-f0-9-]{36}\.json$/.test(path.basename(openVmmScopePath))||path.dirname(openVmmScopePath).toLowerCase()!==path.dirname(markerPath).toLowerCase()||typeof openVmmScopeHash!=='string'||!/^[a-f0-9]{64}$/.test(openVmmScopeHash))throw Error('Original UI scope required');
const openVmmStat=fs.lstatSync(openVmmScopePath);
if(!openVmmStat.isFile()||openVmmStat.isSymbolicLink()||openVmmStat.nlink!==1||openVmmStat.size>8192||fs.realpathSync(openVmmScopePath).toLowerCase()!==openVmmScopePath.toLowerCase())throw Error('Private UI scope required');
const openVmmBytes=fs.readFileSync(openVmmScopePath);
if(require('crypto').createHash('sha256').update(openVmmBytes).digest('hex')!==openVmmScopeHash)throw Error('Original UI scope bytes required');
frame(JSON.parse(openVmmBytes.toString('utf8')));openVmmBytes.fill(0);fs.unlinkSync(openVmmScopePath);
delete process.env.AGLIT_OPENVMM_UI_SCOPE;delete process.env.AGLIT_OPENVMM_UI_SCOPE_SHA256;
process.stderr.write('OpenVmmUiNodeStage=scope-ready\n');
`;
 if(!customerWindowsGuestUiRelay.includes("process.stdin.setEncoding('utf8');"))throw Error('Known private Node relay required');
 const relay=customerWindowsGuestUiRelay
  .replace('const channels=new Map();','let openVmmFrameSeen=false,openVmmChannelSeen=false;const channels=new Map();')
  .replace('function send(v){',"function send(v){if(v.kind==='opened'&&!openVmmChannelSeen){openVmmChannelSeen=true;process.stderr.write('OpenVmmUiNodeStage=first-channel\\n');}")
  .replace("if(!v||typeof v!=='object'||Array.isArray(v)||!uuid.test(v.channel)","if(!openVmmFrameSeen){openVmmFrameSeen=true;process.stderr.write('OpenVmmUiNodeStage=first-frame\\n');}if(!v||typeof v!=='object'||Array.isArray(v)||!uuid.test(v.channel)")
  .replace("process.stdin.setEncoding('utf8');",bootstrap+"process.stdin.setEncoding('utf8');");
 const direct=String.raw`
 $scopeFile=Join-Path $profile ('openvmm-ui-scope-'+[guid]::NewGuid().ToString()+'.json')
 $scopeBytes=[Text.UTF8Encoding]::new($false).GetBytes(($r|ConvertTo-Json -Compress))
 $scopeAcl=[Security.AccessControl.FileSecurity]::new();$scopeAcl.SetOwner([Security.Principal.SecurityIdentifier]::new($sid));$scopeAcl.SetAccessRuleProtection($true,$false)
 foreach($who in @($sid,'S-1-5-18')){$scopeAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($who),'FullControl','Allow'))}
 $scopeWriter=[IO.FileStream]::new($scopeFile,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::FullControl,[IO.FileShare]::None,4096,[IO.FileOptions]::None,$scopeAcl)
 try{$scopeWriter.Write($scopeBytes,0,$scopeBytes.Length)}finally{$scopeWriter.Dispose()}
 $scopeHasher=[Security.Cryptography.SHA256]::Create();try{$scopeHash=([BitConverter]::ToString($scopeHasher.ComputeHash($scopeBytes))).Replace('-','').ToLowerInvariant()}finally{$scopeHasher.Dispose();[Array]::Clear($scopeBytes,0,$scopeBytes.Length)}
 [Console]::Error.WriteLine('OpenVmmUiPhase=admitted')
 $info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=$node
 $info.Arguments='-e "eval(Buffer.from(''__DIRECT_RELAY__'',''base64'').toString(''utf8''))"'
 $info.UseShellExecute=$false;$info.CreateNoWindow=$true
 $info.RedirectStandardInput=$false;$info.RedirectStandardOutput=$false;$info.RedirectStandardError=$true
 $info.EnvironmentVariables.Clear()
 foreach($name in @('SystemRoot','WINDIR','TEMP','TMP','LOCALAPPDATA','USERPROFILE')){if([Environment]::GetEnvironmentVariable($name)){$info.EnvironmentVariables[$name]=[Environment]::GetEnvironmentVariable($name)}}
 $info.EnvironmentVariables['AGLIT_OPENVMM_UI_SCOPE']=$scopeFile
 $info.EnvironmentVariables['AGLIT_OPENVMM_UI_SCOPE_SHA256']=$scopeHash
 $child=[Diagnostics.Process]::new();$child.StartInfo=$info
 if(!$child.Start()){throw 'Original guest UI relay unavailable'}
 $nodeErrors=$child.StandardError.BaseStream.CopyToAsync([Console]::OpenStandardError())
 [Console]::Error.WriteLine('OpenVmmUiPhase=node-started')
 [Console]::Out.WriteLine((@{kind='aglit-windows-guest-ui-ready-v1';installationId=$r.installationId;enrollmentRevision=$r.enrollmentRevision;sdkToken=$sdk.token}|ConvertTo-Json -Compress));[Console]::Out.Flush()
 $readySent=$true;$sdk.token=$null
 while(!$child.WaitForExit(100)){}
 $nodeErrors.GetAwaiter().GetResult()
`;
 const start=customerWindowsGuestUiProgram.indexOf(' $info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=$node');
 const end=customerWindowsGuestUiProgram.indexOf(" if($child.ExitCode -ne 0){throw 'Original guest UI relay failed'}",start);
 if(start<0||end<start)throw Error('Known private UI process boundary required');
 return (customerWindowsGuestUiProgram.slice(0,start)+direct.replace('__DIRECT_RELAY__',Buffer.from(relay).toString('base64'))+customerWindowsGuestUiProgram.slice(end))
  .replace('$child=$null;$token=$null;', '$scopeFile=$null;$scopeHash=$null;$child=$null;$token=$null;')
  .replace("[Console]::Error.WriteLine('Original guest UI transport unavailable')", "[Console]::Error.WriteLine('OpenVmmUiFailure='+$_.Exception.GetType().Name+':'+$_.InvocationInfo.ScriptLineNumber);[Console]::Error.WriteLine('Original guest UI transport unavailable')")
  .replace(' if($child){if(!$child.HasExited)',String.raw` if($scopeFile -and (Test-Path -LiteralPath $scopeFile)){$scopeItem=Get-Item -LiteralPath $scopeFile -Force;$scopeCurrentAcl=Get-Acl -LiteralPath $scopeFile;if(!$scopeItem.PSIsContainer -and !($scopeItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -and $scopeCurrentAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ceq $sid -and $scopeCurrentAcl.AreAccessRulesProtected -and (Get-FileHash -LiteralPath $scopeFile -Algorithm SHA256).Hash.ToLowerInvariant() -ceq $scopeHash){Remove-Item -LiteralPath $scopeFile}}
 if($child){if(!$child.HasExited)`);
}
