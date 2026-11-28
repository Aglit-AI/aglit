import {customerWindowsCodexRelease} from '../../host-setup-shared/src/contracts/customer-native-public-assets';
/** Closed native dependency setup. No renderer paths, credentials or commands. */
export const customerWindowsCodexDependencyProgram=String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
if((($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'mode,packagePath,root' -or $r.mode -cnotin @('automatic','dependency') -or ![IO.Path]::IsPathRooted($r.root) -or ($null -ne $r.packagePath -and ($r.packagePath -isnot [string] -or $r.packagePath.Length -gt 32768 -or $r.packagePath -match '[\r\n]' -or ![IO.Path]::IsPathRooted($r.packagePath)))){throw 'Closed native Codex dependency required'}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$item=Get-Item -LiteralPath $r.root -Force;$acl=Get-Acl -LiteralPath $r.root
if(!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid -or !$acl.AreAccessRulesProtected){throw 'Private native dependency root required'}
foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private native dependency root required'}}
function OfficialCli($exe){
 $file=Get-Item -LiteralPath $exe -Force;$sig=Get-AuthenticodeSignature -LiteralPath $exe
 if($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $sig.Status -ne 'Valid' -or !$sig.SignerCertificate -or $sig.SignerCertificate.Subject -notmatch 'O="?OpenAI OpCo, LLC"?(,|$)'){throw 'Verified official Codex CLI required'}
 return $exe
}
if($r.mode -ceq 'automatic'){
 $vendor=@(Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction Stop)
 if($vendor.Count){
  if($vendor.Count -ne 1 -or $vendor[0].Status -ne 'Ok' -or $vendor[0].SignatureKind -ne 'Store' -or $vendor[0].Publisher -cne 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B'){throw 'Existing Codex registration preserved'}
  [Console]::Write((OfficialCli (Join-Path $vendor[0].InstallLocation 'app\resources\codex.exe')));exit 0
 }
}
$exe=Join-Path $r.root 'codex.exe'
if(Test-Path -LiteralPath $exe){
 $file=Get-Item -LiteralPath $exe -Force
 if($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $file.Length -ne ${customerWindowsCodexRelease.cli.bytes} -or (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant() -cne '${customerWindowsCodexRelease.cli.sha256}'){throw 'Existing native dependency preserved'}
 [Console]::Write((OfficialCli $exe));exit 0
}
$package=Join-Path $r.root 'official.msix'
if(!(Test-Path -LiteralPath $package)){
 $temporary=Join-Path $r.root ('d-'+[guid]::NewGuid().ToString('N')+'.msix')
 try{
  if($null -ne $r.packagePath){
   # The installed Host supplies only its independently pinned resource path.
   # The private copy still passes the same full hash and publisher checks below.
   [IO.File]::Copy($r.packagePath,$temporary,$false)
  }else{Invoke-WebRequest -UseBasicParsing -Uri '${customerWindowsCodexRelease.url}' -OutFile $temporary -MaximumRedirection 0 -TimeoutSec 240}
  $file=Get-Item -LiteralPath $temporary -Force
  if(($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $file.Length -ne ${customerWindowsCodexRelease.bytes} -or (Get-FileHash -LiteralPath $temporary -Algorithm SHA256).Hash.ToLowerInvariant() -cne '${customerWindowsCodexRelease.sha256}'){throw 'Reviewed official Codex package required'}
  Move-Item -LiteralPath $temporary -Destination $package
 }finally{if(Test-Path -LiteralPath $temporary){Remove-Item -LiteralPath $temporary -Force}}
}
$item=Get-Item -LiteralPath $package -Force
if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -ne ${customerWindowsCodexRelease.bytes}){throw 'Reviewed official Codex package required'}
$held=[IO.File]::Open($package,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
try{
 $sha=[Security.Cryptography.SHA256]::Create()
 try{$digest=([BitConverter]::ToString($sha.ComputeHash($held))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}
 if($digest -cne '${customerWindowsCodexRelease.sha256}'){throw 'Reviewed official Codex package required'}
 $signature=Get-AuthenticodeSignature -LiteralPath $package
 if($signature.Status -ne 'Valid' -or !$signature.SignerCertificate -or $signature.SignerCertificate.Subject -cne 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B'){throw 'Verified official Codex package required'}
 Add-Type -AssemblyName System.IO.Compression.FileSystem
 $zip=[IO.Compression.ZipFile]::OpenRead($package)
 try{
  $entry=$zip.GetEntry('app/resources/codex.exe')
  if(!$entry -or $entry.Length -lt 1MB -or $entry.Length -gt 512MB){throw 'Official Codex CLI payload required'}
  $exe=Join-Path $r.root 'codex.exe'
  if(Test-Path -LiteralPath $exe){
   $payloadStream=$entry.Open();$sha=[Security.Cryptography.SHA256]::Create()
   try{$expected=([BitConverter]::ToString($sha.ComputeHash($payloadStream))).Replace('-','')}finally{$sha.Dispose();$payloadStream.Dispose()}
   $leaf=Get-Item -LiteralPath $exe -Force
   if(($leaf.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $leaf.Length -ne $entry.Length -or (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash -cne $expected){throw 'Existing native dependency preserved'}
  }else{
   $payloadStream=$entry.Open();$output=[IO.File]::Open($exe,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
   try{$payloadStream.CopyTo($output)}finally{$output.Dispose();$payloadStream.Dispose()}
  }
  [Console]::Write((OfficialCli $exe))
 }finally{$zip.Dispose()}
}finally{$held.Dispose()}
`;
