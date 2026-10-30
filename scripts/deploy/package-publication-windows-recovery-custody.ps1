# Fixed original Windows recovery custody. Holds remain until its exact child closes.
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
function Need($v){if(!$v){throw 'package-publication-recovery-custody-denied'}}
function Closed($v,$keys){Need ($null-ne$v-and(@($v.PSObject.Properties.Name|Sort-Object)-join',')-ceq(@($keys|Sort-Object)-join','))}
Need ([Environment]::Is64BitProcess-and[Environment]::OSVersion.Platform-eq[PlatformID]::Win32NT)
$raw=[Console]::In.ReadLine();Need ($raw-and$raw.Length-le65536);$r=$raw|ConvertFrom-Json
$draft=$r.PSObject.Properties.Name-ccontains'releaseId'
$keys=@('authority','settle','node','toolingRoot','sourceHashes');if($draft){$keys+=@('releaseId');Need (($r.releaseId-is[long]-or$r.releaseId-is[int])-and$r.releaseId-gt0-and$r.releaseId-le9007199254740991)}
Closed $r $keys;Need ($r.settle-is[bool])
$leaves=@('package-publication-owner.cjs','package-publication-owner.schema.json','package-receipt-files.cjs','pipeline-windows-private.cjs','customer-controller-windows-custody.cjs','customer-controller-windows-custody.schema.json','github-package-release.cjs','github-package-contract.cjs','github-package-release.schema.json','customer-installer-manifest.schema.json','customer-installer-windows-manifest.schema.json','package-release-version.cjs','package-release-inputs.cjs','package-native-publication.schema.json','package-publication.cjs','package-publication.schema.json','package-publication-windows-recovery.cjs','package-publication-windows-recovery.schema.json','package-publication-windows-recovery.ps1','package-publication-windows-retirement.schema.json','package-publication-windows-recovery-custody.ps1','package-publication-windows-recovery-custody.schema.json','package-source-admission.schema.json')
Closed $r.sourceHashes $leaves;foreach($name in $leaves){Need ($r.sourceHashes.$name-is[string]-and$r.sourceHashes.$name-cmatch'^[a-f0-9]{64}$')}
foreach($p in @($r.authority,$r.node,$r.toolingRoot)){Need ($p-is[string]-and$p.Length-le4096-and$p-cmatch'^[A-Za-z]:\\'-and$p-notmatch'[\x00-\x1f\x7f"]'-and[IO.Path]::GetFullPath($p)-ieq$p)}
Need ([IO.Path]::GetFileName($r.authority)-ceq'publication-authority.json')
Need ($PSCommandPath-ieq[IO.Path]::Combine($r.toolingRoot,'scripts\deploy\package-publication-windows-recovery-custody.ps1'))
# Identity is an original physical selector, never an access grant.
Need ((Get-CimInstance Win32_ComputerSystemProduct -OperationTimeoutSec 5).UUID-ieq'89a8789a-a446-7914-ad3d-d843ae4e4089'-and[Security.Principal.WindowsIdentity]::GetCurrent().User.Value-ceq'S-1-5-21-1778931381-4266543411-850914771-1001')
Add-Type -TypeDefinition @'
using System;using System.IO;using System.Text;using System.Security.Cryptography;using System.Runtime.InteropServices;using Microsoft.Win32.SafeHandles;
public static class AglitRecoveryHeld {
 [StructLayout(LayoutKind.Sequential,Pack=4)]struct Info{public uint Attributes;public long Created,Accessed,Written;public uint Volume,HighSize,LowSize,Links,HighIndex,LowIndex;}
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern SafeFileHandle CreateFile(string p,uint access,uint share,IntPtr security,uint create,uint flags,IntPtr template);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",SetLastError=true)]static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info i);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern uint GetFinalPathNameByHandle(SafeFileHandle h,StringBuilder p,uint length,uint flags);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",SetLastError=true)]static extern bool GetProcessTimes(IntPtr h,out long c,out long e,out long k,out long u);
 public static string Final(SafeFileHandle h){var b=new StringBuilder(32768);uint n=GetFinalPathNameByHandle(h,b,32768,0);if(n==0||n>=32768||!b.ToString().StartsWith(@"\\?\"))throw new InvalidOperationException("path");return b.ToString().Substring(4);}
 static SafeFileHandle Open(string p,uint access,uint share,uint flags){var h=CreateFile(p,access,share,IntPtr.Zero,3,flags,IntPtr.Zero);if(h.IsInvalid){h.Dispose();throw new InvalidOperationException("open");}return h;}
 public static SafeFileHandle Directory(string p){var h=Open(p,0x80,3,0x02200000);Info i;if(!GetFileInformationByHandle(h,out i)||(i.Attributes&0x10)==0||(i.Attributes&0x400)!=0||!String.Equals(Final(h),p,StringComparison.OrdinalIgnoreCase)){h.Dispose();throw new InvalidOperationException("directory");}return h;}
 public static SafeFileHandle Alias(string p){var h=Open(p,0x80,1,0x00200000);Info i;if(!GetFileInformationByHandle(h,out i)||(i.Attributes&0x10)!=0||i.Links!=1||!String.Equals(Final(h),p,StringComparison.OrdinalIgnoreCase)){h.Dispose();throw new InvalidOperationException("selector");}return h;}
 public static FileStream File(string p,bool follow){var h=Open(p,0x80000000,1,follow?0u:0x00200000u);Info i;if(!GetFileInformationByHandle(h,out i)||(i.Attributes&0x410)!=0||i.Links!=1||(!follow&&!String.Equals(Final(h),p,StringComparison.OrdinalIgnoreCase))){h.Dispose();throw new InvalidOperationException("file");}return new FileStream(h,FileAccess.Read);}
 public static string Hash(FileStream f){f.Position=0;using(var h=SHA256.Create()){return BitConverter.ToString(h.ComputeHash(f)).Replace("-","").ToLowerInvariant();}}
 public static string Text(FileStream f){if(f.Length<1||f.Length>65536)throw new InvalidOperationException("bounded-file");f.Position=0;using(var r=new StreamReader(f,new UTF8Encoding(false,true),true,4096,true)){return r.ReadToEnd();}}
 public static string Birth(IntPtr h){long c,e,k,u;if(!GetProcessTimes(h,out c,out e,out k,out u)||e!=0)throw new InvalidOperationException("parent");return c.ToString();}
}
'@
$held=@{};$directories=@{};$aliases=@{};$hashes=@{};$child=$null;$gateSent=$false;$closed=$false
function Hold-Parents([string]$file){
 Need ($file-and$file.Length-le4096-and$file-cmatch'^[A-Za-z]:\\'-and$file-notmatch'[\x00-\x1f\x7f"]'-and[IO.Path]::GetFullPath($file)-ieq$file)
 $stack=New-Object 'System.Collections.Generic.List[string]';$dir=[IO.Path]::GetDirectoryName($file)
 while($dir){$stack.Add($dir);$next=[IO.Path]::GetDirectoryName($dir);if($next-eq$dir){break};$dir=$next}
 for($i=$stack.Count-1;$i-ge0;$i--){$dir=$stack[$i];if(!$directories.ContainsKey($dir)){$directories[$dir]=[AglitRecoveryHeld]::Directory($dir)}}
}
function Hold-File([string]$file){
 Hold-Parents $file
 if(!$held.ContainsKey($file)){$f=[AglitRecoveryHeld]::File($file,$false);$held[$file]=$f;$hashes[$file]=[AglitRecoveryHeld]::Hash($f)}
 return $held[$file]
}
function Read-Record([string]$file){return ([AglitRecoveryHeld]::Text((Hold-File $file))|ConvertFrom-Json)}
try {
 foreach($name in $leaves){$p=Join-Path $r.toolingRoot ('scripts\deploy\'+$name);$null=Hold-File $p;Need ($hashes[$p]-ceq$r.sourceHashes.$name)}
 $owner=Read-Record $r.authority
 Need ($owner.kind-ceq'aglit-native-package-publication-owner-v1'-and$owner.configPath-is[string]-and$owner.input-is[string])
 $workspace=[IO.Path]::GetDirectoryName($r.authority)
 Need ($owner.input-ieq[IO.Path]::Combine($workspace,'publication-input.json'))
 $publicationInput=Read-Record $owner.input
 Need ($publicationInput.platform-ceq'win'-and$publicationInput.package-ceq'desktop-app'-and$publicationInput.channel-ceq'canary')
 if($publicationInput.PSObject.Properties.Name-ccontains'sourceAdmission'){
  # Preserve frozen input metadata; abandonment grants no publishing eligibility.
  $ref=$publicationInput.sourceAdmission;Closed $ref @('file','sha256')
  Need ($ref.file-ieq[IO.Path]::Combine($publicationInput.sourceRoot,'.deploy-state\desktop-app-source-admission.json')-and$ref.sha256-cmatch'^[a-f0-9]{64}$')
  $null=Hold-File $ref.file;Need ($hashes[$ref.file]-ceq$ref.sha256)
 }
 Need ($workspace-ieq[IO.Path]::Combine($env:USERPROFILE,'.aglit-ai\pipelines\staging',($publicationInput.package+'-win'),$publicationInput.operationId))
 if($publicationInput.PSObject.Properties.Name-ccontains'resume'){
  $ref=$publicationInput.resume.authority;Closed $ref @('file','sha256');$prior=[IO.Path]::GetDirectoryName($ref.file)
  Need ($ref.sha256-cmatch'^[a-f0-9]{64}$'-and[IO.Path]::GetFileName($ref.file)-ceq'publication-authority.json'-and[IO.Path]::GetDirectoryName($prior)-ieq[IO.Path]::Combine($env:USERPROFILE,'.aglit-ai\pipelines\staging',($publicationInput.package+'-win'))-and[IO.Path]::GetFileName($prior)-cmatch'^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$'-and$ref.file-ine$r.authority)
  $null=Hold-File $ref.file;Need ($hashes[$ref.file]-ceq$ref.sha256)
  $null=Hold-File ([IO.Path]::Combine($workspace,'publication-resume-proof.json'))
 }
 $stagePath=[IO.Path]::Combine($env:USERPROFILE,'.aglit-ai\pipelines\release-artifacts\.package-publication-staging',$publicationInput.operationId,'operation.json')
 Need ($publicationInput.stageEvidence-ieq$stagePath)
 $stage=Read-Record $stagePath
 $fence=[IO.Path]::Combine($publicationInput.sourceRoot,'scripts\deploy\package-publication-windows-owner.ps1');$null=Hold-File $fence
 Need ($hashes[$fence]-ceq'1f3a05870f48d1e6990ef3add936e2b852d4618a1583efff28f69e64d910b67b')
 $null=Hold-File ([IO.Path]::Combine([IO.Path]::GetDirectoryName($stagePath),'completion.json'))
 foreach($name in @('publication-verification-result.json','publication-child.json','publication-verification-child.json')){$null=Hold-File ([IO.Path]::Combine($workspace,$name))}
 $config=Read-Record $owner.configPath
 Need ($config.commandCredentialPath-is[string]-and$config.ingressCredentialPath-is[string]-and$config.githubExecutable-is[string])
 $null=Hold-File $config.commandCredentialPath;$null=Hold-File $config.ingressCredentialPath
 $null=Hold-File $r.node
 Need ($stage.windowsRetirement.profile.ownerImage-ieq$r.node-and$hashes[$r.node]-ceq$stage.windowsRetirement.profile.ownerImageSha256)
 # Preserve the existing configured WinGet selector and its canonical target.
 $selector=$config.githubExecutable;Hold-Parents $selector;$aliases[$selector]=[AglitRecoveryHeld]::Alias($selector)
 $follow=[AglitRecoveryHeld]::File($selector,$true)
 try{$target=[AglitRecoveryHeld]::Final($follow.SafeFileHandle);Hold-Parents $target;$null=Hold-File $target;Need ([AglitRecoveryHeld]::Hash($follow)-ceq$hashes[$target])}finally{$follow.Dispose()}
 $start=New-Object Diagnostics.ProcessStartInfo;$start.FileName=$r.node
 $mode=if($draft){if($r.settle){'--settle-incomplete-draft-held'}else{'--inspect-incomplete-draft-held'}}else{if($r.settle){'--settle-unpublished-held'}else{'--inspect-unpublished-held'}}
 $script=Join-Path $r.toolingRoot 'scripts\deploy\package-publication-owner.cjs'
 $start.Arguments='"'+$script+'" '+$mode+' "'+$r.authority+'"';if($draft){$start.Arguments+=' --release-id '+$r.releaseId};$start.WorkingDirectory=$r.toolingRoot;$start.UseShellExecute=$false;$start.CreateNoWindow=$true
 $start.RedirectStandardInput=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
 foreach($key in @('NODE_OPTIONS','NODE_PATH','PIPELINE_RUNNER_TOKEN','PIPELINE_BUILD_TOKEN','PIPELINE_GITHUB_TOKEN')){$start.EnvironmentVariables.Remove($key)}
 $child=New-Object Diagnostics.Process;$child.StartInfo=$start;Need ($child.Start())
 $out=$child.StandardOutput.ReadToEndAsync();$err=$child.StandardError.ReadToEndAsync()
 $self=[Diagnostics.Process]::GetCurrentProcess()
 try{$gate=@{kind='aglit-windows-publication-recovery-custody-v1';parentPid=$PID;parentBirthFileTime=[AglitRecoveryHeld]::Birth($self.Handle);authority=$r.authority;toolingRoot=$r.toolingRoot}|ConvertTo-Json -Compress}finally{$self.Dispose()}
 foreach($file in $held.Keys){Need ([AglitRecoveryHeld]::Hash($held[$file])-ceq$hashes[$file])}
 $child.StandardInput.WriteLine($gate);$child.StandardInput.Close();$gateSent=$true
 # No kill/replay: the source-owned metadata/snapshot calls have finite deadlines.
 $child.WaitForExit();$closed=$true
 $stdout=$out.GetAwaiter().GetResult();$stderr=$err.GetAwaiter().GetResult()
 foreach($file in $held.Keys){Need ([AglitRecoveryHeld]::Hash($held[$file])-ceq$hashes[$file])}
 Need ($stdout.Length-le32768-and$stderr.Length-le4096)
 if($child.ExitCode-ne0){
  $reason=$stderr.Trim();if($reason-cmatch'^package-publication-recovery-(source-admission|parent-custody|native-proof|github|central-inspect(?:-(?:http-[1-5][0-9]{2}|transport|response|active|unauthorized))?|settlement)$'){[Console]::Error.WriteLine($reason);exit 1}
  throw 'package-publication-recovery-child-denied'
 }
 Need ($stderr.Length-eq0)
 $result=$stdout|ConvertFrom-Json
 if($draft){Closed $result @('version','state','binding','nativeOwnerClosed','incompleteDraft','draft')}else{Closed $result @('version','state','binding','nativeOwnerClosed','unpublished')}
 Need ($result.version-eq1-and$result.state-cin@('held','closed')-and$result.nativeOwnerClosed-ceq$true)
 Closed $result.binding @('packageName','channel','platform','source','version','receiptSha256','operationId')
 Need ($result.binding.packageName-ceq'desktop-app'-and$result.binding.platform-ceq'win'-and$result.binding.channel-ceq'canary'-and$result.binding.source-ceq$owner.binding.source-and$result.binding.version-ceq$owner.binding.version-and$result.binding.receiptSha256-ceq$owner.binding.receiptSha256-and$result.binding.operationId-ceq$owner.binding.operationId)
 if($draft){Closed $result.incompleteDraft @('releaseId','snapshotSha256');Need ($result.incompleteDraft.releaseId-eq$r.releaseId-and$result.incompleteDraft.snapshotSha256-cmatch'^[a-f0-9]{64}$'-and$result.draft.releaseId-eq$r.releaseId)}else{Closed $result.unpublished @('snapshotSha256');Need ($result.unpublished.snapshotSha256-cmatch'^[a-f0-9]{64}$')}
 [Console]::Write(($result|ConvertTo-Json -Depth 5 -Compress))
} catch {[Console]::Error.WriteLine('package-publication-recovery-custody-held');exit 1}
finally {
 if($child-and!$closed){if(!$gateSent){try{$child.StandardInput.Close()}catch{}};$child.WaitForExit()}
 foreach($h in $held.Values){$h.Dispose()};foreach($h in $aliases.Values){$h.Dispose()};foreach($h in $directories.Values){$h.Dispose()};if($child){$child.Dispose()}
}
