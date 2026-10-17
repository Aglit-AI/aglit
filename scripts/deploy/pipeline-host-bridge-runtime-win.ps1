$ErrorActionPreference='Stop'
$p=$null;$stream=$null;$wire=$null;$started=$false;$code=1
try {
 $s=Get-Item -LiteralPath $node
 if($s.PSIsContainer-or($s.Attributes-band[IO.FileAttributes]::ReparsePoint)-ne 0-or![IO.Path]::IsPathRooted($node)-or![string]::Equals([IO.Path]::GetFullPath($node),$node,[StringComparison]::OrdinalIgnoreCase)){throw 'Probe rejected'}
 $stream=[Console]::OpenStandardInput();$wire=New-Object IO.MemoryStream;$buf=New-Object byte[] 4096;$timer=[Diagnostics.Stopwatch]::StartNew()
 do {
  $remaining=15000-[int]$timer.ElapsedMilliseconds;if($remaining-le 0){throw 'Input deadline'}
  $read=$stream.ReadAsync($buf,0,$buf.Length);if(!$read.Wait($remaining)){throw 'Input deadline'};$n=$read.GetAwaiter().GetResult();if($n-le 0){throw 'Probe rejected'}
  $lf=[Array]::IndexOf($buf,[byte]10,0,$n);$take=if($lf-ge 0){$lf}else{$n};if($wire.Length+$take-gt 128000-or($lf-ge 0-and$lf-ne$n-1)){throw 'Probe rejected'};$wire.Write($buf,0,$take)
 }while($lf-lt 0)
 $remaining=15000-[int]$timer.ElapsedMilliseconds;if($remaining-le 0){throw 'Input deadline'}
 $end=$stream.ReadAsync($buf,0,1);if(!$end.Wait($remaining)-or$end.GetAwaiter().GetResult()-ne 0){throw 'Frame rejected'}
 $text=[Text.Encoding]::ASCII.GetString($wire.ToArray());if($text-notmatch'^[A-Za-z0-9+/]+={0,2}$'){throw 'Probe rejected'}
 $bytes=[Convert]::FromBase64String($text);if($bytes.Length-gt 65536){throw 'Probe rejected'}
 $hash=[Security.Cryptography.SHA256]::Create()
 try{$actual=([BitConverter]::ToString($hash.ComputeHash($bytes))).Replace('-','').ToLowerInvariant()}finally{$hash.Dispose()}
 if($actual-cne $expected){throw 'Probe rejected'}
 $utf8=New-Object Text.UTF8Encoding($false,$true);[void]$utf8.GetString($bytes)
 $info=New-Object Diagnostics.ProcessStartInfo;$info.FileName=$node;$info.Arguments='-';$info.UseShellExecute=$false;$info.CreateNoWindow=$true;$info.RedirectStandardInput=$true
 foreach($key in @('NODE_OPTIONS','NODE_EXTRA_CA_CERTS','NODE_PATH','ELECTRON_RUN_AS_NODE')){$info.EnvironmentVariables.Remove($key)}
 $p=New-Object Diagnostics.Process;$p.StartInfo=$info
 if(!$p.Start()){throw 'Probe rejected'};$started=$true
 $write=$p.StandardInput.BaseStream.WriteAsync($bytes,0,$bytes.Length);if(!$write.Wait(15000)){throw 'Probe rejected'};$write.GetAwaiter().GetResult();$p.StandardInput.Close()
 if(!$p.WaitForExit(60000)){throw 'Probe rejected'};$code=$p.ExitCode
} catch {[Console]::Error.WriteLine('Original host probe failed; inspect this attempt before retrying.')}
finally {
 if($started-and!$p.HasExited){$pidHeld=$p.Id;try{$p.Kill();if(!$p.WaitForExit(5000)){throw 'exit unknown'}}catch{[Console]::Error.WriteLine('Owned probe exit unconfirmed: '+$pidHeld);$code=1}}
 if($p){$p.Dispose()};if($wire){$wire.Dispose()};if($stream){$stream.Dispose()}
}
exit $code
