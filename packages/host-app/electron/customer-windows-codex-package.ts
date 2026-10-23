import {customerWindowsCodexRelease} from '../../host-setup-shared/src/contracts/customer-native-public-assets';
/** One reviewed current-user official app admission shared by host OAuth and guest bootstrap.
 * Caller supplies its own private staging directory as $parent. Existing apps are preserved.
 */
export const customerWindowsCodexPackage = String.raw`
# Fixed reviewed official package, registered for this enrolled guest user only.
# Existing differing installations are preserved; there is no Store-page fallback.
$vendor=@(Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction SilentlyContinue)
if($vendor.Count -eq 0){
 $package=Join-Path $parent ('codex-'+[guid]::NewGuid().ToString()+'.msix')
 try{
  Invoke-WebRequest -UseBasicParsing -Uri '${customerWindowsCodexRelease.url}' -OutFile $package -MaximumRedirection 0 -TimeoutSec 240
  $st=Get-Item -LiteralPath $package -Force
  if(($st.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $st.Length -lt 1MB -or $st.Length -gt 2GB){throw 'Reviewed official Codex package required'}
  # Hold exact reviewed bytes against replacement/writes through OS registration.
  $held=[IO.File]::Open($package,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
  try{
  $sha=[Security.Cryptography.SHA256]::Create()
  try{$digest=([BitConverter]::ToString($sha.ComputeHash($held))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}
  if($held.Length -ne ${customerWindowsCodexRelease.bytes} -or $held.Length -ne $st.Length -or $digest -cne '${customerWindowsCodexRelease.sha256}'){throw 'Reviewed official Codex package required'}
  $held.Position=0
  $signature=Get-AuthenticodeSignature -LiteralPath $package
  if($signature.Status -ne 'Valid' -or !$signature.SignerCertificate -or $signature.SignerCertificate.Subject -cne 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B'){throw 'Verified official Codex publisher required'}
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip=[IO.Compression.ZipFile]::OpenRead($package)
  try{
   $manifestEntry=$zip.GetEntry('AppxManifest.xml');if(!$manifestEntry -or $manifestEntry.Length -lt 1 -or $manifestEntry.Length -gt 65536){throw 'Bounded official app manifest required'}
   $settings=New-Object Xml.XmlReaderSettings;$settings.DtdProcessing='Prohibit';$settings.XmlResolver=$null
   $stream=$manifestEntry.Open();$reader=[Xml.XmlReader]::Create($stream,$settings)
   try{$manifest=New-Object Xml.XmlDocument;$manifest.XmlResolver=$null;$manifest.Load($reader)}finally{$reader.Dispose();$stream.Dispose()}
   $identity=$manifest.DocumentElement.Identity
   if($identity.Name -cne 'OpenAI.Codex' -or $identity.Version -cne '${customerWindowsCodexRelease.version}' -or $identity.ProcessorArchitecture -cne 'x64' -or $identity.Publisher -cne 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B'){throw 'Reviewed official app identity required'}
  }finally{$zip.Dispose()}
  Add-AppxPackage -Path $package -ErrorAction Stop|Out-Null
  $vendor=@(Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction Stop)
  if($vendor.Count -ne 1 -or $vendor[0].Status -ne 'Ok' -or $vendor[0].SignatureKind -ne 'Store' -or $vendor[0].Publisher -cne 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B' -or $vendor[0].Version.ToString() -cne '${customerWindowsCodexRelease.version}'){throw 'Reviewed current-user Store registration required'}
  }finally{$held.Dispose()}
 }finally{if(Test-Path -LiteralPath $package){Remove-Item -LiteralPath $package -Force}}
}
if($vendor.Count -ne 1 -or $vendor[0].Status -ne 'Ok' -or $vendor[0].SignatureKind -ne 'Store' -or $vendor[0].Publisher -cne 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B' -or $vendor[0].Version.ToString() -cnotin @('26.1007.9446.0','${customerWindowsCodexRelease.version}','26.1016.8120.0','26.1016.8622.0')){throw 'Reviewed current-user official Codex Store registration required'}
$vendorPackage=$vendor[0]
if($vendorPackage.Name -ne 'OpenAI.Codex' -or !$vendorPackage.PackageFamilyName -or !$vendorPackage.InstallLocation){throw 'Actual OpenAI Store package required'}
`;
