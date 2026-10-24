'use strict';
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { tracingChannel } = require('node:diagnostics_channel');
let applying = false, observing = false;

// Windows can throttle hidden packagers independently of their scheduling
// priority. Select HighQoS for this process only; worker/lease limits still apply.
function applyWindowsBuildScheduling(pid) {
  if (process.platform !== 'win32') return false;
  const program = String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$self=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID)
if($self.ParentProcessId -ne $r.owner){throw 'Original build parent required'}
$target=Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.pid)
if(!$target -or ($r.pid -ne $r.owner -and $target.ParentProcessId -ne $r.owner)){throw 'Original build child required'}
Add-Type -TypeDefinition @'
using System;using System.ComponentModel;using System.Runtime.InteropServices;
public static class AglitWindowsBuildScheduling {
 [StructLayout(LayoutKind.Sequential)] struct State { public uint Version,ControlMask,StateMask; }
 [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr OpenProcess(uint access,bool inherit,uint pid);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetProcessInformation(IntPtr process,int kind,ref State state,uint size);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetProcessInformation(IntPtr process,int kind,ref State state,uint size);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr process);
 public static void Apply(uint pid) {
  IntPtr handle=OpenProcess(0x1200,false,pid);
  if(handle==IntPtr.Zero)throw new Win32Exception(Marshal.GetLastWin32Error());
  try {
   State state=new State {Version=1,ControlMask=1,StateMask=0};
   if(!SetProcessInformation(handle,4,ref state,12))throw new Win32Exception(Marshal.GetLastWin32Error());
   state=new State {Version=1};
   if(!GetProcessInformation(handle,4,ref state,12))throw new Win32Exception(Marshal.GetLastWin32Error());
   if((state.ControlMask&1)!=1||(state.StateMask&1)!=0)throw new InvalidOperationException();
  } finally {CloseHandle(handle);}
 }
}
'@
[AglitWindowsBuildScheduling]::Apply([uint32]$r.pid)
[Console]::Write('high-qos')
`;
  applying = true;
  try {
    const powershell = path.join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (key.toLowerCase() === 'psmodulepath') delete env[key];
    env.PSModulePath = path.join(path.dirname(powershell), 'Modules');
    const result = execFileSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(program, 'utf16le').toString('base64')], {
      input: JSON.stringify({ owner: process.pid, pid }), encoding: 'utf8', timeout: 15000,
      maxBuffer: 4096, windowsHide: true, env, stdio: ['pipe', 'pipe', 'pipe'],
    });
    if (result.trim() !== 'high-qos') throw Error('Build scheduling unavailable');
    return true;
  } catch {
    console.warn('[windows-build-scheduling] Performance scheduling could not be confirmed; continuing with the current policy.');
    return false;
  } finally { applying = false; }
}
function enableWindowsBuildScheduling() {
  if (process.platform !== 'win32') return false;
  const applied = applyWindowsBuildScheduling(process.pid);
  if (!observing) {
    observing = true;
    tracingChannel('child_process.spawn').subscribe({ end({ process: child }) {
      if (applying || !child?.once) return;
      // The diagnostic precedes assignment of child.pid; the spawn event does not.
      child.once('spawn', () => {
        if (Number.isSafeInteger(child.pid) && child.pid > 0) applyWindowsBuildScheduling(child.pid);
      });
    } });
  }
  if (applied) console.log('[windows-build-scheduling] HighQoS selected for this packager and direct children.');
  return applied;
}
module.exports = { enableWindowsBuildScheduling };
