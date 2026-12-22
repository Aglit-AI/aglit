# Azure Artifact Signing child for windows-artifact-signing.cjs.
#   -Mode Inspect: one JSON line per catalog file with its Authenticode status.
#   -Mode Sign:    signs every catalog file with the selected certificate profile.
# The service principal is a Windows Credential Manager generic credential
# (default target Aglit/AzureArtifactSigning, user name <tenant-id>/<client-id>,
# password = client secret) of the OS account that runs the build. Its secret
# lives only in this process's environment for the TrustedSigning module and
# is never printed. Setup: docs/operations/windows-artifact-signing.md
param(
  [Parameter(Mandatory = $true)][ValidateSet('Sign', 'Inspect')][string]$Mode,
  [Parameter(Mandatory = $true)][string]$Catalog,
  [string]$Endpoint,
  [string]$Account,
  [string]$CertificateProfile,
  [string]$CredentialTarget,
  [string]$AzurePowerShellPrincipal
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$files = @(Get-Content -LiteralPath $Catalog -Encoding UTF8 | Where-Object { $_ })
if ($files.Count -eq 0) { throw 'No files to process' }

function Test-ArtifactSigningRoot($leaf) {
  $chain = [System.Security.Cryptography.X509Certificates.X509Chain]::new()
  try {
    # Authenticode already validated the timestamp and signature. Use the leaf's
    # issuance time for this separate check of the issuing hierarchy.
    $chain.ChainPolicy.VerificationTime = $leaf.NotBefore.AddSeconds(1)
    $chain.ChainPolicy.RevocationMode = 'NoCheck'
    if (!$chain.Build($leaf)) { return $false }
    $root = $chain.ChainElements[$chain.ChainElements.Count - 1].Certificate
    $sha256 = [System.Security.Cryptography.SHA256]::Create()
    try {
      return [BitConverter]::ToString($sha256.ComputeHash($root.RawData)).Replace('-', '') -ceq '5367F20C7ADE0E2BCA790915056D086B720C33C1FA2A2661ACF787E3292E1270'
    } finally { $sha256.Dispose() }
  } finally { $chain.Dispose() }
}

if ($Mode -eq 'Inspect') {
  [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
  $microsoftRoots = @{}
  foreach ($file in $files) {
    $s = Get-AuthenticodeSignature -LiteralPath $file
    $leaf = $s.SignerCertificate
    $ekus = @()
    if ($leaf) {
      $extension = $leaf.Extensions['2.5.29.37']
      if ($extension) {
        $usage = [System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($extension, $extension.Critical)
        $ekus = @($usage.EnhancedKeyUsages | ForEach-Object { $_.Value })
      }
    }
    $microsoftRoot = $false
    if ($leaf -and $s.Status -eq 'Valid' -and $ekus -contains '1.3.6.1.4.1.311.97.1.0') {
      if (!$microsoftRoots.ContainsKey($leaf.Thumbprint)) {
        $microsoftRoots[$leaf.Thumbprint] = Test-ArtifactSigningRoot $leaf
      }
      $microsoftRoot = $microsoftRoots[$leaf.Thumbprint]
    }
    [pscustomobject]@{
      path = [string]$file
      status = [string]$s.Status
      subject = if ($leaf) { $leaf.Subject } else { $null }
      issuer = if ($leaf) { $leaf.Issuer } else { $null }
      thumbprint = if ($leaf) { $leaf.Thumbprint.ToUpperInvariant() } else { $null }
      timestamped = [bool]$s.TimeStamperCertificate
      ekus = $ekus
      microsoftRoot = $microsoftRoot
    } | ConvertTo-Json -Compress
  }
  exit 0
}

foreach ($name in 'Endpoint', 'Account', 'CertificateProfile') {
  if (-not (Get-Variable -Name $name -ValueOnly)) { throw "Missing -$name" }
}
if ([bool]$CredentialTarget -eq [bool]$AzurePowerShellPrincipal) { throw 'Exactly one Azure signing credential is required' }

function Set-EnvironmentSigningCredential($target) {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AglitArtifactSigningCredential {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  private struct CREDENTIAL {
    public int Flags; public int Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public int CredentialBlobSize; public IntPtr CredentialBlob; public int Persist;
    public int AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredRead(string target, int type, int flags, out IntPtr credential);
  [DllImport("advapi32.dll")]
  private static extern void CredFree(IntPtr buffer);
  public static string[] Read(string target) {
    IntPtr handle;
    if (!CredRead(target, 1, 0, out handle)) return null;
    try {
      CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(handle, typeof(CREDENTIAL));
      string secret = c.CredentialBlobSize > 0 ? Marshal.PtrToStringUni(c.CredentialBlob, c.CredentialBlobSize / 2) : "";
      return new string[] { c.UserName, secret };
    } finally { CredFree(handle); }
  }
}
'@
  $credential = [AglitArtifactSigningCredential]::Read($target)
  if (-not $credential) { throw "Windows Credential Manager of $env:USERNAME has no generic credential '$target'. See docs/operations/windows-artifact-signing.md" }
  $identity = @($credential[0] -split '/')
  $guid = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
  if ($identity.Count -ne 2 -or $identity[0] -notmatch $guid -or $identity[1] -notmatch $guid) { throw "Credential '$target' user name must be <tenant-id>/<client-id>" }
  if (-not $credential[1]) { throw "Credential '$target' has no client secret" }
  $env:AZURE_TENANT_ID = $identity[0]
  $env:AZURE_CLIENT_ID = $identity[1]
  $env:AZURE_CLIENT_SECRET = $credential[1]
}

# Installed once per runner (see the setup doc); never downloaded during a build.
# Native package builds pin PSModulePath to System32, so search the AllUsers and
# CurrentUser module roots explicitly.
$roots = @(
  (Join-Path $env:ProgramFiles 'WindowsPowerShell\Modules'),
  (Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'WindowsPowerShell\Modules')
)
$module = @($roots | Where-Object { Test-Path -LiteralPath (Join-Path $_ 'TrustedSigning') } | ForEach-Object { Get-ChildItem -LiteralPath (Join-Path $_ 'TrustedSigning') -Directory } |
  Where-Object { $_.Name -as [version] } | ForEach-Object {
    [pscustomobject]@{ Version = [version]$_.Name; Path = Join-Path $_.FullName 'TrustedSigning.psd1' } } |
  Where-Object { Test-Path -LiteralPath $_.Path } | Sort-Object Version -Descending | Select-Object -First 1)[0]
if (-not $module -or $module.Version -lt [version]'0.5.0') { throw 'TrustedSigning PowerShell module 0.5.0+ is not installed for this account. See docs/operations/windows-artifact-signing.md' }
Import-Module $module.Path

$credentialOptions = @{
  ExcludeWorkloadIdentityCredential = $true
  ExcludeManagedIdentityCredential = $true
  ExcludeSharedTokenCacheCredential = $true
  ExcludeVisualStudioCredential = $true
  ExcludeVisualStudioCodeCredential = $true
  ExcludeAzureCliCredential = $true
  ExcludeAzureDeveloperCliCredential = $true
  ExcludeInteractiveBrowserCredential = $true
}
try {
  if ($AzurePowerShellPrincipal) {
    # The signing client launches PowerShell separately and needs the PS 7
    # SecureString API when reading an access token from modern Az.Accounts.
    $powerShell = @(
      (Join-Path $env:LOCALAPPDATA 'Aglit\ArtifactSigning\PowerShell\pwsh.exe'),
      (Join-Path $env:ProgramFiles 'PowerShell\7\pwsh.exe')
    ) | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    if (!$powerShell) { throw 'Install Microsoft PowerShell 7 on the Artifact Signing runner' }
    $powerShellSignature = Get-AuthenticodeSignature -LiteralPath $powerShell
    if ($powerShellSignature.Status -ne 'Valid' -or
        $powerShellSignature.SignerCertificate.GetNameInfo('SimpleName', $false) -ne 'Microsoft Corporation') {
      throw 'The runner PowerShell 7 executable requires a valid Microsoft signature'
    }
    $env:Path = "$(Split-Path -Parent $powerShell);$env:Path"
    $env:PSModulePath = (@($env:PSModulePath) + @($roots)) -join ';'
    $env:AGLIT_EXPECTED_SIGNING_PRINCIPAL = $AzurePowerShellPrincipal
    $checkContext = @'
$ErrorActionPreference = 'Stop'
Import-Module Az.Accounts
$context = Get-AzContext
if ($context.Account.Type -ne 'ServicePrincipal' -or
    "$($context.Tenant.Id)/$($context.Account.Id)" -ne $env:AGLIT_EXPECTED_SIGNING_PRINCIPAL) { exit 1 }
'@
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($checkContext))
    & $powerShell -NoProfile -NonInteractive -EncodedCommand $encoded
    if ($LASTEXITCODE -ne 0) { throw 'The runner Azure PowerShell context does not match the approved signing principal' }
    $credentialOptions.ExcludeEnvironmentCredential = $true
  } else {
    Set-EnvironmentSigningCredential $CredentialTarget
    $credentialOptions.ExcludeAzurePowerShellCredential = $true
  }
  # One call signs the whole list. A call per file restarted SignTool and its
  # dependency checks each time (5.0 s a file instead of 3.2 s). Catalog paths
  # never contain a comma, the module's list separator.
  Invoke-TrustedSigning @credentialOptions -Endpoint $Endpoint -CodeSigningAccountName $Account -CertificateProfileName $CertificateProfile `
    -Files ($files -join ',') -FileDigest SHA256 -TimestampRfc3161 'http://timestamp.acs.microsoft.com' -TimestampDigest SHA256 `
    -Timeout ([Math]::Max(300, $files.Count * 60)) | Out-Host
  foreach ($file in $files) {
    $s = Get-AuthenticodeSignature -LiteralPath $file
    if ($s.Status -ne 'Valid') { throw "Signing did not produce a valid signature ($($s.Status)): $file" }
  }
} finally {
  Remove-Item Env:AZURE_CLIENT_SECRET, Env:AZURE_CLIENT_ID, Env:AZURE_TENANT_ID, Env:AGLIT_EXPECTED_SIGNING_PRINCIPAL -ErrorAction SilentlyContinue
}
