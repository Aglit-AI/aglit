import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { customerHostConfiguredProfile, isPrivateCustomerProfile } from '../../desktop-app/electron/customer-host-package';
import { installedCustomerWindowsGuestBaseline, customerWindowsGuestArchivePath } from './customer-windows-guest-baseline-install';
import { ensureCustomerWindowsPrivateDirectory, runCustomerWindowsVerification } from '../../desktop-app/electron/customer-windows-private-custody';
import { customerWindowsHostTransport, customerWindowsHostTransportFile } from '../../desktop-app/electron/customer-windows-host-transport';
import type { admitCustomerWindowsOriginalSourceLease } from './customer-windows-original-source-lease';

const nodeEntry = 'resources/app.asar.unpacked/dist-electron/runtime/node.exe';
const extractNode = String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$keys=(@($r.PSObject.Properties.Name|Sort-Object)-join ',')
if($keys -cnotin @('archive,bytes,file,sha256','bytes,file,sha256,source') -or
 $r.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $r.bytes -lt 1 -or $r.bytes -gt 256MB){throw 'Closed original Node extraction required'}
$zip=$null;$nodeStream=$null
try{
 if($keys -ceq 'archive,bytes,file,sha256'){
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip=[IO.Compression.ZipFile]::OpenRead($r.archive)
  $entry=$zip.GetEntry('resources/app.asar.unpacked/dist-electron/runtime/node.exe')
  if(!$entry -or $entry.Length -ne $r.bytes){throw 'Original baseline Node entry required'}
  $nodeStream=$entry.Open()
 }else{
  $nodeStream=[IO.FileStream]::new($r.source,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
  if($nodeStream.Length -ne $r.bytes){throw 'Original packaged Node required'}
 }
 $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
 $acl=[Security.AccessControl.FileSecurity]::new();$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
 foreach($who in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','Allow'))}
 $output=[IO.FileStream]::new($r.file,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::FullControl,[IO.FileShare]::None,65536,[IO.FileOptions]::WriteThrough,$acl)
 try{$nodeStream.CopyTo($output);$output.Flush($true)}finally{$output.Dispose()}
 if((Get-Item -LiteralPath $r.file).Length -ne $r.bytes -or (Get-FileHash -LiteralPath $r.file -Algorithm SHA256).Hash.ToLowerInvariant() -cne $r.sha256){throw 'Original Node bytes required'}
}finally{if($nodeStream){$nodeStream.Dispose()};if($zip){$zip.Dispose()}}
[Console]::Write('extracted')
`;

/** Reuse the exact original baseline Node for the owned source frontend. This
 * copies matching admitted Host bytes or extracts one public vendor executable;
 * it never reads guest data, downloads
 * another runtime, replaces a helper, or starts a model/API process. */
export async function prepareCustomerWindowsOriginalSourceNode(lease: Awaited<ReturnType<typeof admitCustomerWindowsOriginalSourceLease>>) {
  await lease.assertLive();
  const profile = customerHostConfiguredProfile(), baseline = installedCustomerWindowsGuestBaseline();
  if (!profile || !isPrivateCustomerProfile(profile)) throw Error('Original source profile required');
  const row = baseline.files.find(file => file.path === nodeEntry);
  if (!row || row.bytes < 1 || row.bytes > 256 * 1024 ** 2) throw Error('Original baseline Node required');
  let directory = profile;
  for (const segment of ['source-development-v1', 'runtime', baseline.baselineFingerprint]) {
    directory = path.join(directory, segment);
    await ensureCustomerWindowsPrivateDirectory(directory);
  }
  const file = path.join(directory, 'node.exe');
  const witness = async () => {
    await lease.assertLive();
    if (!isPrivateCustomerProfile(directory)) throw Error('Original source runtime directory required');
    const named = await fs.promises.lstat(file);
    if (!named.isFile() || named.isSymbolicLink() || named.nlink !== 1 || named.size !== row.bytes ||
        (await fs.promises.realpath(file)).toLowerCase() !== file.toLowerCase()) throw Error('Original source Node file required');
    const handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const stamp = (s: fs.Stats) => [s.dev, s.ino, s.nlink, s.size, s.mtimeMs, s.ctimeMs].join(':');
    try {
      if (stamp(named) !== stamp(await handle.stat())) throw Error('Original source Node occurrence required');
      const hash = createHash('sha256'), bytes = Buffer.alloc(65536); let offset = 0;
      for (;;) {
        const next = await handle.read(bytes, 0, bytes.length, offset);
        if (!next.bytesRead) break;
        hash.update(bytes.subarray(0, next.bytesRead)); offset += next.bytesRead;
        if (offset > row.bytes) throw Error('Bounded source Node required');
      }
      if (offset !== row.bytes || hash.digest('hex') !== row.sha256 || stamp(named) !== stamp(await handle.stat()) ||
          stamp(named) !== stamp(await fs.promises.lstat(file))) throw Error('Original source Node bytes changed');
    } finally { await handle.close(); }
    await lease.assertLive();
  };
  if (!await fs.promises.lstat(file).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; })) {
    await lease.assertLive();
    if (customerWindowsHostTransport.bytes === row.bytes && customerWindowsHostTransport.sha256 === row.sha256) {
      // A Host update can omit the old guest ZIP. Reuse only the already admitted
      // packaged executable when it is byte-identical to the original Node tuple.
      const source = await customerWindowsHostTransportFile();
      await lease.assertLive();
      if (await runCustomerWindowsVerification(extractNode, { source: source.file,
        bytes: row.bytes, file, sha256: row.sha256 }) !== 'extracted') throw Error('Original Node extraction unavailable');
      await source.verify();
    } else if (await runCustomerWindowsVerification(extractNode, { archive: customerWindowsGuestArchivePath(),
      bytes: row.bytes, file, sha256: row.sha256 }) !== 'extracted') throw Error('Original Node extraction unavailable');
  }
  await witness();
  return Object.freeze({ path: file, bytes: row.bytes, sha256: row.sha256,
    baselineFingerprint: baseline.baselineFingerprint, assertCurrent: witness });
}
