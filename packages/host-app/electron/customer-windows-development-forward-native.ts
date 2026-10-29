import {customerWindowsHyperVDevelopmentStreamAdmission} from './customer-windows-hyperv-ui-program';
import {windowsDirectRemoteProgram,windowsDirectPipeline} from './customer-windows-direct-stream';
/** Source-only use of the existing original-owner PowerShell Direct stream. */
export const customerWindowsDevelopmentForwardRemoteProgram=windowsDirectRemoteProgram(String.raw`
if($scope.guestUiFile -isnot [string] -or [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($scope.guestUiFile)).TrimEnd([char]92) -ine [IO.Path]::GetFullPath($env:TEMP).TrimEnd([char]92) -or [IO.Path]::GetFileName($scope.guestUiFile) -cnotmatch '^aglit-ui-[a-f0-9-]{36}\.ps1$'){throw 'Original temporary source helper required'}
$info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$info.Arguments='-NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "'+$scope.guestUiFile+'"'
$info.UseShellExecute=$false;$info.CreateNoWindow=$true;$info.RedirectStandardInput=$true;$info.RedirectStandardOutput=$true;$info.RedirectStandardError=$true
`);
export const customerWindowsDevelopmentForwardNativeProgram=String.raw`
$session=$null;$ps=$null;$credential=$null;$secret=$null;$guestUiFile=$null
try{
${customerWindowsHyperVDevelopmentStreamAdmission()}
${windowsDirectPipeline(customerWindowsDevelopmentForwardRemoteProgram,String.raw`
$proof=$reader.ReadLine();if(!$proof -or $proof.Length -gt 16384){throw 'Bounded original source proof required'}
$scope=@{proof=($proof|ConvertFrom-Json);guestUiFile=$guestUiFile}|ConvertTo-Json -Compress -Depth 8
`,'hyperv-development-forward-remote.ps1')}
}catch{[Console]::Error.WriteLine('Original source forwarding unavailable');exit 1}
finally{if($secret){$secret.Dispose()};$credential=$null;if($ps){$ps.Dispose()};if($session -and $guestUiFile){Invoke-Command -Session $session -ScriptBlock {param($file)Remove-Item -LiteralPath $file} -ArgumentList $guestUiFile -ErrorAction SilentlyContinue};if($session){Remove-PSSession -Session $session -ErrorAction SilentlyContinue}}
`;
