[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$RuntimeUserName,[Parameter(Mandatory=$true)][string]$RuntimeProfileRoot)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
if($env:USERNAME -ine $RuntimeUserName -or [IO.Path]::GetFullPath($env:USERPROFILE) -ine [IO.Path]::GetFullPath($RuntimeProfileRoot)){throw 'Native controls must be prepared in the assigned runtime user profile'}
$p=Get-AppxPackage -Name 'OpenAI.Codex'
if(-not $p){
 $root=Join-Path $env:LOCALAPPDATA 'Aglit AI\ManagedBootstrap\codex-native'
 $cursor=$root
 while($cursor -and $cursor.StartsWith($RuntimeProfileRoot,[StringComparison]::OrdinalIgnoreCase)){
  if((Test-Path $cursor) -and ((Get-Item $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Unsafe native app bootstrap directory'}
  $cursor=Split-Path -Parent $cursor
 }
 New-Item -ItemType Directory -Path $root -Force|Out-Null
$package=Join-Path $root 'ChatGPT.msix'
$license=Join-Path $root 'ChatGPT-License.xml'
foreach($file in @($package,$license)){
 if((Test-Path $file) -and ((Get-Item $file -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Unsafe native app bootstrap file'}
}
Invoke-WebRequest -UseBasicParsing -Uri 'https://persistent.oaistatic.com/codex-app-prod/ChatGPT-x64.msix' -OutFile $package -TimeoutSec 180
Invoke-WebRequest -UseBasicParsing -Uri 'https://persistent.oaistatic.com/codex-app-prod/ChatGPT-License.xml' -OutFile $license -TimeoutSec 30
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip=[IO.Compression.ZipFile]::OpenRead($package)
try{
 $entry=$zip.GetEntry('AppxManifest.xml')
 if(-not $entry){throw 'Official MSIX manifest missing'}
 $reader=[IO.StreamReader]::new($entry.Open())
 try{$manifest=[xml]$reader.ReadToEnd()}finally{$reader.Dispose()}
 if($manifest.Package.Identity.Name -cne 'OpenAI.Codex' -or $manifest.Package.Identity.ProcessorArchitecture -cne 'x64'){throw 'Official package identity mismatch'}
 [ordered]@{name=$manifest.Package.Identity.Name;version=$manifest.Package.Identity.Version;publisher=$manifest.Package.Identity.Publisher;sha256=(Get-FileHash $package -Algorithm SHA256).Hash}|ConvertTo-Json -Compress
}finally{$zip.Dispose()}
if((Get-FileHash $package -Algorithm SHA256).Hash -ine '230573079DC6EC7060C76778D470C029BE90DDDCC1EFCB79427A3620864C816E'){throw 'Official native app changed; review its new Store package before deployment'}
$signature=Get-AuthenticodeSignature -LiteralPath $package
if($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -cne 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B'){throw 'Official native package signature is not trusted'}
[ordered]@{signatureStatus=[string]$signature.Status;signer=$signature.SignerCertificate.Subject}|ConvertTo-Json -Compress
# Windows AppX deployment verifies the Store signature and package integrity.
Add-AppxProvisionedPackage -Online -PackagePath $package -LicensePath $license -Regions all|Out-Null
Add-AppxPackage -Path $package -ErrorAction Stop
$installed=Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction Stop
if(-not $installed -or $installed.Status -ne 'Ok' -or $installed.SignatureKind -ne 'Store'){throw 'Native Store package registration not verified'}
$installed|Select-Object Name,Publisher,Version,InstallLocation,SignatureKind,Status|ConvertTo-Json -Compress

}
$p=Get-AppxPackage -Name 'OpenAI.Codex'
if(-not $p -or $p.Status -ne 'Ok' -or $p.SignatureKind -ne 'Store' -or $p.Publisher -cne 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B'){throw 'Verified official Store app missing'}
$r=Join-Path $p.InstallLocation 'app\resources'
$vendor=Join-Path $r 'plugins\openai-bundled'
$unified=Join-Path $vendor 'plugins\unified-computer-use'
$manifest=Get-Content (Join-Path $unified '.codex-plugin\plugin.json') -Raw|ConvertFrom-Json
if($manifest.name -cne 'unified-computer-use' -or $manifest.version -cne '26.1007.71326'){throw 'Unreviewed official plugin'}
$chrome=Join-Path $vendor 'plugins\chrome'
$reviewedChromeFiles=@{
 'scripts\installManifest.mjs'='AD99F90B9A50203FE656413546F2050982AB88215B0227EBE53120F1D99D03B6'
 'scripts\browser-client.mjs'='CE253A7FDAAAC7F1845283BE71A57510FEDA7422E7E7B2194A72EB2B2BA1522E'
 'extension-host\windows\x64\extension-host.exe'='B76503E9FF42C84EDB09C4EBFDDA125C136FF43DC853B7950B4E39E46CA448A3'
}
foreach($relative in $reviewedChromeFiles.Keys){
 if((Get-FileHash (Join-Path $chrome $relative) -Algorithm SHA256).Hash -ine $reviewedChromeFiles[$relative]){throw 'Native Chrome bootstrap bytes require review'}
}
$hostKey='HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.openai.codexextension'
$registered=Get-ItemProperty $hostKey -ErrorAction SilentlyContinue
if(-not $registered){
 $hostRoot=Join-Path $RuntimeProfileRoot ('.aglit-ai\native-browser-host\chrome-'+$p.Version)
 $cursor=$hostRoot
 while($cursor -and $cursor.StartsWith($RuntimeProfileRoot,[StringComparison]::OrdinalIgnoreCase)){
  if((Test-Path $cursor) -and ((Get-Item $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Unsafe native Chrome host directory'}
  $cursor=Split-Path -Parent $cursor
 }
 if(Test-Path $hostRoot){throw 'Native Chrome bootstrap stage already exists without registration'}
 if(@(Get-ChildItem $chrome -Recurse -Force|Where-Object {$_.Attributes -band [IO.FileAttributes]::ReparsePoint}).Count){throw 'Official Chrome asset links need separate review'}
 New-Item -ItemType Directory -Path (Split-Path -Parent $hostRoot) -Force|Out-Null
 Copy-Item $chrome -Destination $hostRoot -Recurse
 $runtimePaths=@{nodePath=(Join-Path $r 'cua_node\bin\node.exe');nodeReplPath=(Join-Path $r 'cua_node\bin\node_repl.exe');codexCliPath=(Join-Path $r 'codex.exe')}
 $installer=Join-Path $hostRoot 'install-native-host.cjs'
 $uri=([Uri](Join-Path $hostRoot 'scripts\installManifest.mjs')).AbsoluteUri
 $code="(async()=>{const {install}=await import("+($uri|ConvertTo-Json -Compress)+");await install({appServerRuntimePaths:"+($runtimePaths|ConvertTo-Json -Compress)+"});})().catch(e=>{console.error(e.message);process.exitCode=1;});"
 [IO.File]::WriteAllText($installer,$code,[Text.UTF8Encoding]::new($false))
 & $runtimePaths.nodePath $installer
 if($LASTEXITCODE -ne 0){throw 'Official Chrome native host registration failed'}
 $registered=Get-ItemProperty $hostKey -ErrorAction Stop
}
$hostManifest=Get-Content $registered.'(default)' -Raw|ConvertFrom-Json
if($hostManifest.name -cne 'com.openai.codexextension' -or $hostManifest.allowed_origins -notcontains 'chrome-extension://hehggadaopoacecdllhhajmbjkdcmajg/' -or
 (Get-FileHash $hostManifest.path -Algorithm SHA256).Hash -ine $reviewedChromeFiles['extension-host\windows\x64\extension-host.exe']){throw 'Native Chrome host registration does not match the verified Store bundle'}
# Keep Aglit's public plugin configuration separate from the native app's
# mutable cache. A first launch can replace that cache with browser-only pipes.
$nativeAssetRoot=Join-Path $RuntimeProfileRoot 'AppData\Roaming\Aglit AI\codex-home\.codex'
$marketplace=Join-Path $nativeAssetRoot '.tmp\bundled-marketplaces\openai-bundled'
$cache=Join-Path $nativeAssetRoot ('plugins\cache\openai-bundled\unified-computer-use\'+$manifest.version)
foreach($dest in @($marketplace,$cache)){
 $parent=Split-Path -Parent $dest
 $cursor=$parent
 while($cursor -and $cursor.StartsWith($nativeAssetRoot,[StringComparison]::OrdinalIgnoreCase)){
  if((Test-Path $cursor) -and ((Get-Item $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Unsafe native asset destination'}
  $cursor=Split-Path -Parent $cursor
 }
 New-Item -ItemType Directory -Path $parent -Force|Out-Null
 if(Test-Path $dest){
  if((Get-Item $dest -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Unsafe native cache'}
  continue
 }
 $source=if($dest -eq $marketplace){$vendor}else{$unified}
 if(@(Get-ChildItem $source -Recurse -Force|Where-Object {$_.Attributes -band [IO.FileAttributes]::ReparsePoint}).Count){throw 'Official asset links need separate review'}
 $stage=Join-Path $parent ('.native-assets-'+[guid]::NewGuid().ToString('N'))
 Copy-Item -LiteralPath $source -Destination $stage -Recurse

 [IO.Directory]::Move($stage,$dest)
}
  $modules=Join-Path $r 'cua_node\bin\node_modules'
  $node=Join-Path $r 'cua_node\bin\node.exe'
  $entry=Join-Path $modules '@oai\cua-repl\bin\cua-repl.mjs'
  foreach($file in @($node,$entry,(Join-Path $r 'codex.exe'),(Join-Path $modules '@oai\sky\bin\windows\codex-computer-use.exe'))){if(-not(Test-Path $file -PathType Leaf)){throw 'Official native runtime incomplete'}}
  $config=Get-Content (Join-Path $unified '.mcp.json') -Raw|ConvertFrom-Json
  $server=$config.mcpServers.cua_repl
  $server.command=$node;$server.args=@($entry);$server.enabled=$true
  $envConfig=[ordered]@{
   NODE_REPL_NATIVE_PIPE_CONNECT_TIMEOUT_MS='1000';NODE_REPL_NODE_MODULE_DIRS=$modules;NODE_REPL_NODE_PATH=$node
   NODE_REPL_TRUSTED_CODE_PATHS=($nativeAssetRoot+';'+$modules);CODEX_HOME=$nativeAssetRoot;BROWSER_USE_AVAILABLE_BACKENDS='chrome'
   BROWSER_USE_TINYSKY_ENABLED='1';BROWSER_USE_CODEX_APP_BUILD_FLAVOR='prod';BROWSER_USE_CODEX_APP_VERSION=[string]$p.Version
   NODE_REPL_TRUSTED_SERVICES='{"browser":"@oai/browser-desktop/service","sky":"@oai/sky/service"}'
   CODEX_CLI_PATH=(Join-Path $r 'codex.exe');CUA_REPL_NODE_REPL_PATH=(Join-Path $r 'cua_node\bin\node_repl.exe');CUA_REPL_ENABLED_SURFACES='browser,computer'
  }
  # Preserve the vendor's existing native pipe transport; direct helper spawn is
  # unavailable inside the trusted REPL. This is routing metadata, never auth.json.
  $vendorConfigPath=Join-Path $RuntimeProfileRoot ('.codex\plugins\cache\openai-bundled\unified-computer-use\'+$manifest.version+'\.mcp.json')
  $cursor=$vendorConfigPath
  while($cursor -and $cursor.StartsWith($RuntimeProfileRoot,[StringComparison]::OrdinalIgnoreCase)){
   if((Test-Path $cursor) -and ((Get-Item $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Unsafe vendor native pipe configuration'}
   $cursor=Split-Path -Parent $cursor
  }
  if(-not(Test-Path $vendorConfigPath -PathType Leaf)){throw 'Launch the verified native app once to provision its native pipe'}
  $vendorRuntime=Get-Content $vendorConfigPath -Raw|ConvertFrom-Json
  $vendorServer=$vendorRuntime.mcpServers.cua_repl
  $pipe=$vendorServer.env.SKY_CUA_NATIVE_PIPE_DIRECTORY
  $pipePattern='^'+[regex]::Escape('\\.\pipe\codex-computer-use-')+'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
  $vendorNode=[IO.Path]::GetFullPath([string]$vendorServer.command)
  $runtimeNodePrefix=Join-Path $RuntimeProfileRoot 'AppData\Local\OpenAI\Codex\runtimes\cua_node'
  $runtimeNodePattern='^'+[regex]::Escape($runtimeNodePrefix)+'\\[a-f0-9]{16}\\bin\\node\.exe$'
  if($vendorNode -ine $node -and $vendorNode -cnotmatch $runtimeNodePattern){throw 'Unverified vendor native runtime path'}
  $cursor=$vendorNode
  while($cursor -and $cursor.StartsWith($RuntimeProfileRoot,[StringComparison]::OrdinalIgnoreCase)){
   if((Test-Path $cursor) -and ((Get-Item $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Unsafe vendor runtime path'}
   $cursor=Split-Path -Parent $cursor
  }
  if(-not(Test-Path $vendorNode -PathType Leaf) -or (Get-FileHash $vendorNode -Algorithm SHA256).Hash -ine (Get-FileHash $node -Algorithm SHA256).Hash){throw 'Vendor native runtime differs from the verified Store bundle'}
  if($vendorServer.env.SKY_CUA_NATIVE_PIPE -cne '1' -or
   $vendorServer.env.NODE_REPL_UNTRUSTED_ENV_ALLOWLIST -cne 'CODEX_WINDOWS_REGISTERED_CORE' -or $pipe -cnotmatch $pipePattern){throw 'Unverified vendor native pipe transport'}
  $envConfig.SKY_CUA_NATIVE_PIPE='1'
  $envConfig.SKY_CUA_NATIVE_PIPE_DIRECTORY=$pipe
  $envConfig.NODE_REPL_UNTRUSTED_ENV_ALLOWLIST='CODEX_WINDOWS_REGISTERED_CORE'
  $server|Add-Member -NotePropertyName env -NotePropertyValue $envConfig -Force
  $server|Add-Member -NotePropertyName env_vars -NotePropertyValue @() -Force
  $configPath=Join-Path $cache '.mcp.json'
  if((Test-Path $configPath) -and ((Get-Item $configPath -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Unsafe native MCP configuration'}
  $temporaryConfig=$configPath+'.'+[guid]::NewGuid().ToString('N')+'.tmp'
  $previousConfig=$temporaryConfig+'.previous'
  try{
   [IO.File]::WriteAllText($temporaryConfig,($config|ConvertTo-Json -Depth 12),[Text.UTF8Encoding]::new($false))
   if(Test-Path $configPath){[IO.File]::Replace($temporaryConfig,$configPath,$previousConfig)}else{[IO.File]::Move($temporaryConfig,$configPath)}
  }finally{foreach($ownedFile in @($temporaryConfig,$previousConfig)){if(Test-Path $ownedFile){Remove-Item -LiteralPath $ownedFile -Force}}}
[ordered]@{prepared=$true;version=$manifest.version;credentialFilesCreated=$false;marketplace=$marketplace;cache=$cache}|ConvertTo-Json -Compress
