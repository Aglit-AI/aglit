import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';

// Fixed source-owned program, not a command/request-selected interpreter. Only
// process startup and the path API compilation are reused; inventory is fresh.
const program = String.raw`$ErrorActionPreference="Stop"
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class AglitDeploymentOwnershipPaths {
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
 private static extern uint GetLongPathName(string path,StringBuilder result,uint size);
 public static string LongPath(string path) {
  var result=new StringBuilder(32768);
  var length=GetLongPathName(path,result,(uint)result.Capacity);
  return length>0 && length<result.Capacity ? result.ToString() : path;
 }
}
'@
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false,$true)
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
while($null -ne ($request=[Console]::In.ReadLine())) {
 if($request -cne 'snapshot'){exit 1}
 try {
  $result=@(Get-CimInstance Win32_Process|ForEach-Object {
 $references=@([string]$_.CommandLine)
 if($_.ExecutablePath){$references+=[AglitDeploymentOwnershipPaths]::LongPath([string]$_.ExecutablePath)}
 foreach($argument in [regex]::Matches([string]$_.CommandLine,'"([^"\r\n]+)"|([^\s"]+)')){
  $value=$argument.Value.Trim('"')
  if($value -match '^(?:[A-Za-z]:\\|\\\\)'){$references+=[AglitDeploymentOwnershipPaths]::LongPath($value)}
 }
 [pscustomobject]@{ProcessId=$_.ProcessId;ParentProcessId=$_.ParentProcessId;CommandLine=($references -join ' ');NativeCommandLine=[string]$_.CommandLine;CreatedAt=$_.CreationDate.ToUniversalTime().ToFileTimeUtc().ToString();ExecutablePath=$_.ExecutablePath}
})|ConvertTo-Json -Compress
  [Console]::Out.WriteLine($result)
  [Console]::Out.Flush()
 } catch {exit 1}
}
`;
const maximumBytes = 16 * 1024 * 1024;
const unavailable = () => new Error('Cannot inspect Windows process ownership; preserving running generations');
type Reader = {
  child: ChildProcessWithoutNullStreams;
  output: string;
  bytes: number;
  stopped: boolean;
  pending?: { resolve: (value: string) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };
};
let reader: Reader | undefined;

function stop(current: Reader): void {
  if (current.stopped) return;
  current.stopped = true;
  if (reader === current) reader = undefined;
  const pending = current.pending; current.pending = undefined;
  if (pending) { clearTimeout(pending.timer); pending.reject(unavailable()); }
  current.output = ''; current.bytes = 0;
  current.child.stdin.destroy();
  // Only this original ChildProcess is owned; never find or kill by name/PID.
  try { current.child.kill(); } catch { /* Parent EOF also ends the fixed loop. */ }
}

export function disposeWindowsProcessInventory(): void {
  if (reader) stop(reader);
}
process.once('exit', disposeWindowsProcessInventory);

function start(): Reader {
  const root = process.env.SystemRoot;
  if (process.platform !== 'win32' || !root || !path.win32.isAbsolute(root) || /[\r\n]/.test(root)) throw unavailable();
  const child = spawn(path.win32.join(root, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', program],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const current: Reader = { child, output: '', bytes: 0, stopped: false };
  child.on('error', () => stop(current));
  child.once('close', () => stop(current));
  child.stdin.on('error', () => stop(current));
  // Do not persist native command lines, paths or error output in diagnostics.
  child.stderr.on('data', () => stop(current));
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    if (current.stopped) return;
    if (!current.pending) { stop(current); return; }
    current.bytes += Buffer.byteLength(chunk);
    if (current.bytes > maximumBytes) { stop(current); return; }
    current.output += chunk;
    const newline = current.output.indexOf('\n');
    if (newline < 0) return;
    const result = current.output.slice(0, newline).replace(/\r$/, '');
    try {
      if (newline !== current.output.length - 1 || !Array.isArray(JSON.parse(result))) throw unavailable();
    } catch { stop(current); return; }
    const pending = current.pending; current.pending = undefined;
    clearTimeout(pending.timer);
    current.output = ''; current.bytes = 0;
    pending.resolve(result);
  });
  return current;
}

/** One request at a time. Callers coalesce only unfinished work in the existing
 * supervisor reader; the next completed ownership check always requests again. */
export function readWindowsProcessInventory(): Promise<string> {
  try {
    const current = reader ??= start();
    if (current.stopped) {
      if (reader === current) reader = undefined;
      return Promise.reject(unavailable());
    }
    if (current.pending) return Promise.reject(unavailable());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => stop(current), 10000);
      current.pending = { resolve, reject, timer };
      current.child.stdin.write('snapshot\n', error => { if (error) stop(current); });
    });
  } catch { return Promise.reject(unavailable()); }
}
