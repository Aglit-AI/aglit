param([Parameter(Mandatory = $true)][string]$BootstrapSource)
$ErrorActionPreference = 'Stop'
$start = $BootstrapSource.IndexOf('Write-Output "[windows-bootstrap] ensuring Google Chrome is installed"')
$end = $BootstrapSource.IndexOf('Write-Output "[windows-bootstrap] configuring guest power policy', $start)
if ($start -lt 0 -or $end -le $start) { throw 'Chrome setup block is unavailable' }
$setup = [scriptblock]::Create($BootstrapSource.Substring($start, $end - $start))
# Run the real guest setup block with all host/install effects mocked.
function Invoke-GuestCommandWithRetry { param($VmName, $Credential, $ScriptBlock) & $ScriptBlock }
function Test-Path { param($LiteralPath, $PathType) return $script:installed }
function Invoke-WebRequest { param($Uri, $OutFile, [switch]$UseBasicParsing) $script:downloads++; if ($script:downloadFails) { throw 'Download failed' } }
function Get-AuthenticodeSignature { param($LiteralPath) return @{Status=$script:signature;SignerCertificate=@{Subject='CN=Google LLC, O=Google LLC, C=US'}} }
function Start-Process { param($FilePath,$ArgumentList,[switch]$Wait,[switch]$PassThru) $script:installs++;$script:installed=$true;return @{ExitCode=$script:exitCode} }
function Remove-Item { param($LiteralPath,[switch]$Force,$ErrorAction) $script:cleanups++ }
function Reset-Test { $script:installed=$false;$script:downloads=0;$script:installs=0;$script:cleanups=0;$script:signature='Valid';$script:exitCode=0;$script:downloadFails=$false }
function Assert-Equal($actual,$expected) { if ($actual -ne $expected) { throw "Expected $expected; got $actual" } }
$VmName='mock-vm';$cred=$null
Reset-Test; $script:installed=$true; & $setup; Assert-Equal $script:downloads 0; Assert-Equal $script:installs 0
Reset-Test; & $setup; Assert-Equal $script:downloads 1; Assert-Equal $script:installs 1; Assert-Equal $script:cleanups 1
Reset-Test; $script:signature='NotSigned'; $failed=$false;try { & $setup }catch { $failed=$true }; Assert-Equal $failed $true;Assert-Equal $script:installs 0;Assert-Equal $script:cleanups 1
Reset-Test; $script:exitCode=1603; $failed=$false;try { & $setup }catch { $failed=$true };Assert-Equal $failed $true;Assert-Equal $script:cleanups 1
Reset-Test; $script:downloadFails=$true; $failed=$false;try { & $setup }catch { $failed=$true };Assert-Equal $failed $true;Assert-Equal $script:installs 0;Assert-Equal $script:cleanups 1
Write-Output 'PASS: five Windows Chrome bootstrap behavior checks; all install/host effects mocked'
