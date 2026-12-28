import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { once } from 'node:events';
import net from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { Duplex } from 'node:stream';
import { privateStreamFrames } from '../remote/private-stream-frames';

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

// The worker owns one deviceless, nonpersistent mapping for its tunnel.
export async function mapWindowsProject(stream: Duplex, share: string, user: string, password: string) {
  if (!/^[a-f0-9-]{36}$/.test(share) || user !== 'projectmember' || !/^[a-f0-9]{64}$/.test(password)) throw Error('Invalid project session');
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
  try {
    const addresses = await lookup(serverName, { all: true }).catch(() => []);
    // Dual-stack wildcard names make Windows race ::1 against an IPv4-only
    // listener. Use a single loopback literal for those hosts, as on machines
    // without wildcard DNS. Retain the IPv4-only path for IPv4-only hosts.
    const useLocalhost = addresses.length > 0 && addresses.every(entry => entry.address === '127.0.0.1');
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
      "$port = $request.port",
      "try { New-SmbMapping -RemotePath $remote -UserName $request.user -Password $request.password -TcpPort $port -RequirePrivacy $true -Persistent $false -ErrorAction Stop | Out-Null }",
      "catch {",
      "  $native = [regex]::Match($_.FullyQualifiedErrorId, '^Windows System Error ([0-9]{1,6})(?:,|$)')",
      "  $code = if ($native.Success) { $native.Groups[1].Value } else { '0x{0:X8}' -f $_.Exception.HResult }",
      "  [Console]::WriteLine('SMB_ERROR:' + $code); exit 1",
      "}",
      "try { $request=$null; [Console]::WriteLine($remote); [void][Console]::ReadLine() } finally {",
      "  $owned = @(Get-SmbMapping -RemotePath $remote -ErrorAction SilentlyContinue)",
      "  if ($owned.Count -eq 1 -and !$owned[0].LocalPath -and !$owned[0].GlobalMapping -and $owned[0].RemotePath -ieq $remote -and $owned[0].TcpPort -eq $port -and $owned[0].RequirePrivacy) {",
      "    $owned[0] | Remove-SmbMapping -Force -Confirm:$false",
      "  }",
      "}",
    ].join('\n');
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
      const seed = randomBytes(2).readUInt16LE();
      const servers = useLocalhost ? [serverName] :
        Array.from({ length: 24 }, (_, offset) => ipv6LoopbackName(seed + offset));
      child.stdin.write(JSON.stringify({servers,share,port:address.port,user,password})+'\n');
      const line = await Promise.race([ready.then(([line]) => line), closed.then(() => undefined), deadline]);
      if (line === 'PORT_UNSUPPORTED') throw Error('Opening this project requires the Windows SMB client with alternate TCP port support (Windows 11 24H2 or later).');
      const mappingError = /^SMB_ERROR:(\d{1,6}|0x[0-9A-F]{8})$/.exec(line ?? '');
      if (mappingError) throw Error('Windows could not connect the encrypted project share (Windows error ' + mappingError[1] + ')');
      if (typeof line !== 'string' || !servers.some(name => line === '\\\\' + name + '\\' + share)) throw Error('Windows could not connect the encrypted project share');
      return {directory:path.win32.resolve(line),closed,close:end};
    } catch (error) { end(); throw error; }
    finally { clearTimeout(timer); reader.close(); }
  } catch (error) { stop(); stream.destroy(); throw error; }
}
