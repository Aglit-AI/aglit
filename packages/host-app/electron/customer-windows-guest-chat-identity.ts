import {customerWindowsPrivateFilePrelude} from './customer-windows-private-file';

/** Read the device identifier inside the already admitted original guest. Native
 * enrollment is this customer connection's identity authority, not an Anywhere
 * Access registration. No registration key or remote access grant is created. */
export const customerWindowsGuestChatIdentity=customerWindowsPrivateFilePrelude+String.raw`
$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if($sid -cne $r.owner.guestSid -or (Get-CimInstance Win32_ComputerSystemProduct).UUID.ToLowerInvariant() -cne $r.owner.guestHardwareId){throw 'Original chat identity guest required'}
$root=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest';$profile=Join-Path $root 'profile'
$markerFile=Join-Path $profile 'native-local-owner.json';[AglitPrivateGuestFile]::Verify($markerFile,$sid,$false)
$marker=Get-Content -LiteralPath $markerFile -Raw|ConvertFrom-Json
foreach($key in @('kind','installationId','hostBinding','vmId','guestSid','guestHardwareId','enrollmentRevision')){if($marker.$key -cne $r.owner.$key){throw 'Original chat enrollment changed'}}
$node=Join-Path $root 'application\resources\app.asar.unpacked\dist-electron\runtime\node.exe';[AglitPrivateGuestFile]::Verify($node,$sid,$true)
if($r.nodeSha256 -cnotmatch '^[a-f0-9]{64}$' -or (Get-FileHash -LiteralPath $node -Algorithm SHA256).Hash.ToLowerInvariant() -cne $r.nodeSha256){throw 'Pinned chat identity runtime required'}
$code='const c=require("node:crypto"),os=require("node:os");process.stdout.write(JSON.stringify({deviceId:c.createHash("sha256").update([os.hostname(),os.platform(),os.arch()].join(":")).digest("hex").slice(0,16)}))'
$start=[Diagnostics.ProcessStartInfo]::new();$start.FileName=$node;$start.Arguments='-e "eval(Buffer.from('''+[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($code))+''',''base64'').toString())"'
$start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.RedirectStandardInput=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
$child=[Diagnostics.Process]::new();$child.StartInfo=$start
try{
 if(!$child.Start()){throw 'Native identity reader unavailable'}
 $out=$child.StandardOutput.ReadToEndAsync();$err=$child.StandardError.ReadToEndAsync();$child.StandardInput.Close()
 if(!$child.WaitForExit(10000)){$child.Kill();$child.WaitForExit();throw 'Native identity reader timed out'}
 $value=$out.GetAwaiter().GetResult();if($child.ExitCode -ne 0 -or $err.GetAwaiter().GetResult().Length -ne 0 -or $value.Length -gt 1024){throw 'Original device key identity unavailable'}
 [Console]::Write($value)
}finally{if(!$child.HasExited){$child.Kill();$child.WaitForExit()};$child.Dispose()}
`;
