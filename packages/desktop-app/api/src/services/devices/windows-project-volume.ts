import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { once } from 'node:events';
import net from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { Duplex } from 'node:stream';
import { privateStreamFrames } from '../remote/private-stream-frames';

// Map one project at a time. The remount pass opens every project at once, and each
// PowerShell picked the same "first free" letter, so all but one failed with Windows
// error 85 (Eglit, 2026-12-10: EFTO-907's monorepo never mapped).
let mappingTail: Promise<void> = Promise.resolve();
function mappingTurn(): Promise<() => void> {
  let release!: () => void;
  const turn = new Promise<void>(resolve => { release = resolve; });
  const previous = mappingTail;
  mappingTail = previous.then(() => turn);
  return previous.then(() => release);
}

// Windows accepts IPv6 literals in UNC server names with hyphens in place of
// colons. The leading zeroes give each SMB credential session its own spelling
// of ::1 without requiring the machine to resolve wildcard .localhost names.
function ipv6LoopbackName(id: number): string {
  const fields = Array.from({ length: 8 }, (_, index) => {
    const width = 1 + ((id >>> (index * 2)) & 3);
    return (index === 7 ? '1' : '0').padStart(width, '0');
  });
  return fields.join('-') + '.ipv6-literal.net';
}

/**
 * Map the project share to a drive letter. `preferred` is the letter this project had
 * before: reusing it keeps a running agent's project path (for example `P:\`) valid
 * across reconnects and app restarts.
 */
export async function mapWindowsProject(stream: Duplex, share: string, user: string, password: string, preferred?: string) {
  if (!/^[a-f0-9-]{36}$/.test(share) || user !== 'projectmember' || !/^[a-f0-9]{64}$/.test(password)) throw Error('Invalid project session');
  if (preferred !== undefined && !/^[D-Z]:$/.test(preferred)) preferred = undefined;
  if (process.platform !== 'win32') throw Error('Windows SMB mapping required');
  // Windows caches SMB credentials by server name across ports. Use a fresh
  // local name for each tunnel, because the project password changes on reconnect.
  const serverName = 'aglit-project-' + randomBytes(8).toString('hex') + '.localhost';
  let connection: net.Socket | undefined;
  const server = net.createServer(socket => {
    if (connection) { socket.destroy(); return; }
    connection = socket;
    server.close();
    socket.on('error', () => stream.destroy());
    socket.on('close', () => stream.destroy());
    socket.pipe(privateStreamFrames()).pipe(stream);
    stream.pipe(socket);
  });
  const stop = () => { server.close(); connection?.destroy(); };
  let release: (() => void) | undefined;
  try {
    const addresses = await lookup(serverName, { all: true }).catch(() => []);
    const useLocalhost = addresses.some(entry => entry.address === '127.0.0.1') &&
      addresses.every(entry => entry.address === '127.0.0.1' || entry.address === '::1');
    server.listen(0, useLocalhost ? '127.0.0.1' : '::1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('Private SMB listener unavailable');
    const powershell = path.join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    // Invoke the installed SMB cmdlets with data on stdin. The connection is
    // nonpersistent and belongs to the current user's interactive logon.
    const command = [
      "$ErrorActionPreference = 'Stop'",
      "$request = [Console]::ReadLine() | ConvertFrom-Json",
      "$mappings = @(Get-SmbMapping)",
      "$serversInUse = @($mappings | ForEach-Object { $_.RemotePath.Split([char]92)[2] })",
      "$server = $request.servers | Where-Object { $serversInUse -notcontains $_ } | Select-Object -First 1",
      "if (!$server) { throw 'No private SMB server name available' }",
      "$remote = ([string][char]92) * 2 + $server + [char]92 + $request.share",
      "if (!(Get-Command New-SmbMapping).Parameters.ContainsKey('TcpPort')) { [Console]::WriteLine('PORT_UNSUPPORTED'); exit 1 }",
      "if (Get-SmbMapping -RemotePath $remote -ErrorAction SilentlyContinue) { throw 'Mapping already exists' }",
      // A killed mount worker leaves its nonpersistent drive in the logon session.
      // Reclaim only this share's disconnected, private loopback mappings after
      // their one-use forward has neither a listener nor a remaining connection.
      "$sharePattern = '^\\\\\\\\(?:aglit-project-[0-9a-f]{16}\\.localhost|(?:0{1,4}-){7}0{0,3}1\\.ipv6-literal\\.net)\\\\' + [regex]::Escape($remote.Split([char]92)[-1]) + '$'",
      "$stale = @(Get-SmbMapping | Where-Object { [string]$_.Status -eq 'Disconnected' -and !$_.GlobalMapping -and $_.RequirePrivacy -and $_.LocalPath -match '^[D-Z]:$' -and $_.RemotePath -match $sharePattern -and $_.TcpPort -gt 0 })",
      "if ($stale.Count) {",
      "  $network = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties()",
      "  $livePorts = @($network.GetActiveTcpListeners() | ForEach-Object Port) + @($network.GetActiveTcpConnections() | ForEach-Object { $_.LocalEndPoint.Port })",
      "  foreach ($old in $stale) { if ($livePorts -notcontains $old.TcpPort) { Remove-SmbMapping -RemotePath $old.RemotePath -Confirm:$false -ErrorAction SilentlyContinue } }",
      "}",
      // Disconnected SMB mappings can still reserve a letter absent from GetLogicalDrives.
      "$used = @([Environment]::GetLogicalDrives()) + @(Get-SmbMapping | Where-Object LocalPath | ForEach-Object { $_.LocalPath + [char]92 })",
      "$letters = @($request.preferred) + @(90..68 | ForEach-Object { ([char]$_).ToString() + ':' })",
      "$drive = $null",
      "foreach ($letter in ($letters | Where-Object { $_ -and $used -notcontains ($_ + [char]92) } | Select-Object -Unique)) {",
      "  try { New-SmbMapping -LocalPath $letter -RemotePath $remote -UserName $request.user -Password $request.password -TcpPort $request.port -RequirePrivacy $true -Persistent $false -ErrorAction Stop | Out-Null; $drive = $letter; break }",
      "  catch {",
      "    $native = [regex]::Match($_.FullyQualifiedErrorId, '^Windows System Error ([0-9]{1,6})(?:,|$)')",
      // Another process may have claimed the letter after the inventory read.
      "    if ($native.Success -and $native.Groups[1].Value -eq '85') { continue }",
      "    $code = if ($native.Success) { $native.Groups[1].Value } else { '0x{0:X8}' -f $_.Exception.HResult }",
      "    [Console]::WriteLine('SMB_ERROR:' + $code); exit 1",
      "  }",
      "}",
      "if (!$drive) { [Console]::WriteLine('NO_DRIVE'); exit 1 }",
      "try { $request=$null; [Console]::WriteLine($drive); [void][Console]::ReadLine() } finally { Get-SmbMapping -LocalPath $drive -ErrorAction SilentlyContinue | Where-Object { $_.RemotePath -eq $remote } | Remove-SmbMapping -Force -Confirm:$false }",
    ].join('\n');
    release = await mappingTurn();
    const child = spawn(powershell, ['-NoProfile','-NonInteractive','-Command',command], { windowsHide:true, stdio:['pipe','pipe','pipe'] });
    child.stderr.resume();
    child.stdin.on('error', () => stream.destroy());
    const closed = once(child, 'close').finally(() => { stop(); stream.destroy(); });
    const end = () => { child.stdin.end(); stop(); };
    stream.once('close', end);
    const reader = createInterface({input:child.stdout});
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_,reject) => { timer = setTimeout(() => { end(); reject(Error('Windows SMB mapping timed out')); },30000); });
    try {
      if (stream.destroyed) throw Error('Project stream disconnected');
      const ready = once(reader,'line');
      // Start with this listener's port. If Windows retained an old mapping after
      // port reuse, offer a distinct name for every possible project drive (D–Z).
      const servers = useLocalhost ? [serverName] :
        Array.from({ length: 24 }, (_, offset) => ipv6LoopbackName(address.port + offset));
      child.stdin.write(JSON.stringify({servers,share,port:address.port,user,password,preferred:preferred ?? null})+'\n');
      const line = await Promise.race([ready.then(([line]) => line), closed.then(() => undefined), deadline]);
      if (line === 'PORT_UNSUPPORTED') throw Error('Opening this project requires the Windows SMB client with alternate TCP port support (Windows 11 24H2 or later).');
      if (line === 'NO_DRIVE') throw Error('No drive letter is available for the Windows project share');
      const mappingError = /^SMB_ERROR:(\d{1,6}|0x[0-9A-F]{8})$/.exec(line ?? '');
      if (mappingError) throw Error('Windows could not connect the encrypted project share (Windows error ' + mappingError[1] + ')');
      if (typeof line !== 'string' || !/^[D-Z]:$/.test(line)) throw Error('Windows could not connect the encrypted project share');
      return {directory:line+'\\',closed,close:end};
    } catch (error) { end(); throw error; }
    finally { clearTimeout(timer); reader.close(); release?.(); }
  } catch (error) { release?.(); stop(); stream.destroy(); throw error; }
}
