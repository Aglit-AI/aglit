/** Keep the original batch environment, logging and task lifetime without opening
 * a console on the guest desktop. Used only by initial setup and its observer. */
export const customerWindowsHiddenGuestTaskPrelude=String.raw`
function GetHiddenGuestTaskAction([string]$launcher,[string]$startupLog,[string]$workingDirectory){
 $cmd=Join-Path $env:SystemRoot 'System32\cmd.exe'
 $argument='/d /c ""'+$launcher+'" 1>>"'+$startupLog+'" 2>&1"'
 $quote={param([string]$value) "'"+$value.Replace("'","''")+"'"}
 $program='$ErrorActionPreference=''Stop'';$p=Start-Process -FilePath '+(& $quote $cmd)+' -ArgumentList '+(& $quote $argument)+' -WorkingDirectory '+(& $quote $workingDirectory)+' -WindowStyle Hidden -Wait -PassThru;exit $p.ExitCode'
 [pscustomobject]@{Execute=(Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe');Arguments=('-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand '+[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($program)))}
}
function GetHiddenGuestStartupAction([string]$taskName){
 $program='$ErrorActionPreference=''Stop'';Start-ScheduledTask -TaskName '+"'"+$taskName.Replace("'","''")+"'"
 [pscustomobject]@{Execute=(Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe');Arguments=('-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand '+[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($program)))}
}
`;
