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
  [string]$CredentialTarget
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$files = @(Get-Content -LiteralPath $Catalog -Encoding UTF8 | Where-Object { $_ })
if ($files.Count -eq 0) { throw 'No files to process' }

if ($Mode -eq 'Inspect') {
  foreach ($file in $files) {
    $s = Get-AuthenticodeSignature -LiteralPath $file
    $leaf = $s.SignerCertificate
    [pscustomobject]@{
      path = $file
      status = [string]$s.Status
      subject = if ($leaf) { $leaf.Subject } else { $null }
      issuer = if ($leaf) { $leaf.Issuer } else { $null }
      thumbprint = if ($leaf) { $leaf.Thumbprint.ToUpperInvariant() } else { $null }
      timestamped = [bool]$s.TimeStamperCertificate
    } | ConvertTo-Json -Compress
  }
  exit 0
}

foreach ($name in 'Endpoint', 'Account', 'CertificateProfile', 'CredentialTarget') {
  if (-not (Get-Variable -Name $name -ValueOnly)) { throw "Missing -$name" }
}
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
$credential = [AglitArtifactSigningCredential]::Read($CredentialTarget)
if (-not $credential) { throw "Windows Credential Manager of $env:USERNAME has no generic credential '$CredentialTarget'. See docs/operations/windows-artifact-signing.md" }
$identity = @($credential[0] -split '/')
$guid = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
if ($identity.Count -ne 2 -or $identity[0] -notmatch $guid -or $identity[1] -notmatch $guid) { throw "Credential '$CredentialTarget' user name must be <tenant-id>/<client-id>" }
if (-not $credential[1]) { throw "Credential '$CredentialTarget' has no client secret" }

# Installed once per runner (see the setup doc); never downloaded during a build.
# Native package builds pin PSModulePath to System32, so search the AllUsers and
# CurrentUser module roots explicitly.
$roots = @(
  (Join-Path $env:ProgramFiles 'WindowsPowerShell\Modules'),
  (Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'WindowsPowerShell\Modules')
) | Where-Object { Test-Path -LiteralPath (Join-Path $_ 'TrustedSigning') }
$module = @($roots | ForEach-Object { Get-ChildItem -LiteralPath (Join-Path $_ 'TrustedSigning') -Directory } |
  Where-Object { $_.Name -as [version] } | ForEach-Object {
    [pscustomobject]@{ Version = [version]$_.Name; Path = Join-Path $_.FullName 'TrustedSigning.psd1' } } |
  Where-Object { Test-Path -LiteralPath $_.Path } | Sort-Object Version -Descending | Select-Object -First 1)[0]
if (-not $module -or $module.Version -lt [version]'0.5.0') { throw 'TrustedSigning PowerShell module 0.5.0+ is not installed for this account. See docs/operations/windows-artifact-signing.md' }
Import-Module $module.Path

$env:AZURE_TENANT_ID = $identity[0]
$env:AZURE_CLIENT_ID = $identity[1]
$env:AZURE_CLIENT_SECRET = $credential[1]
$credential = $null
try {
  foreach ($file in $files) {
    Invoke-TrustedSigning -Endpoint $Endpoint -CodeSigningAccountName $Account -CertificateProfileName $CertificateProfile `
      -Files $file -FileDigest SHA256 -TimestampRfc3161 'http://timestamp.acs.microsoft.com' -TimestampDigest SHA256 | Out-Host
    $s = Get-AuthenticodeSignature -LiteralPath $file
    if ($s.Status -ne 'Valid') { throw "Signing did not produce a valid signature ($($s.Status)): $file" }
  }
} finally {
  Remove-Item Env:AZURE_CLIENT_SECRET, Env:AZURE_CLIENT_ID, Env:AZURE_TENANT_ID -ErrorAction SilentlyContinue
}
