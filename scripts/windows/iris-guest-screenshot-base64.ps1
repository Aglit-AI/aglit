$ErrorActionPreference = 'Stop'

$cred = New-Object System.Management.Automation.PSCredential(
  'aglit',
  (ConvertTo-SecureString 'REDACTED_GUEST_PASSWORD' -AsPlainText -Force)
)

Invoke-Command -VMName 'Aglit-Windows-VM' -Credential $cred -ScriptBlock {
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing

  $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  try {
    $graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
    $memory = New-Object System.IO.MemoryStream
    try {
      $bitmap.Save($memory, [System.Drawing.Imaging.ImageFormat]::Png)
      $bytes = $memory.ToArray()
      $sha = [System.BitConverter]::ToString(
        [System.Security.Cryptography.SHA256]::Create().ComputeHash($bytes)
      ).Replace('-', '').ToLowerInvariant()
      [ordered]@{
        ok = $true
        timestamp = (Get-Date).ToUniversalTime().ToString('o')
        width = $bounds.Width
        height = $bounds.Height
        sha256 = $sha
        pngBase64 = [Convert]::ToBase64String($bytes)
      } | ConvertTo-Json -Compress
    } finally {
      if ($memory) { $memory.Dispose() }
    }
  } finally {
    $graphics.Dispose()
    $bitmap.Dispose()
  }
}
