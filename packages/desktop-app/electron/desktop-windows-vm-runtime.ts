import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { customerWindowsPowerShell, customerWindowsPowerShellEnvironment } from './customer-windows-native';
import { app } from 'electron';

const { unsignedImageSha256, signatureSize } = require('../scripts/utils/pe-authenticode.cjs') as {
  unsignedImageSha256(bytes: Buffer): string;
  signatureSize(bytes: Buffer): number;
};

type Pin = { bytes: number; sha256: string; authenticode?: true };
type Manifest = { kind: 'aglit-desktop-windows-vm-v1'; sourceCommit: string; files: Record<string, Pin> };
export interface AdmittedDesktopWindowsVm {
  readonly sourceCommit: string;
  assertFile(relative: string, bytes: Buffer): void;
}

const admitted = new WeakSet<object>();
const manifestPath = () => path.join(process.resourcesPath, 'app.asar', 'desktop-openvmm-manifest.json');
export const hasDesktopWindowsVmManifest = () => fs.existsSync(manifestPath());
export const isAdmittedDesktopWindowsVm = (value: unknown): value is AdmittedDesktopWindowsVm =>
  process.platform === 'win32' && !!value && typeof value === 'object' && admitted.has(value);

export async function admitDesktopWindowsVm(): Promise<AdmittedDesktopWindowsVm> {
  if (process.platform !== 'win32' || process.arch !== 'x64' || !app.isPackaged ||
      (process as NodeJS.Process & { windowsStore?: boolean }).windowsStore) throw Error('Native Windows Desktop VM package required');

  // The signed Electron image carries the original ASAR integrity record. Its
  // package manifest remains available when a separate application runtime runs.
  if (path.join(path.dirname(process.execPath), 'resources').toLowerCase() !== process.resourcesPath.toLowerCase())
    throw Error('Original Desktop executable required');
  const file = manifestPath();
  const metadata = fs.lstatSync(file);
  if (!metadata.isFile() || metadata.size < 1 || metadata.size > 16384) throw Error('Native Windows VM manifest required');
  const manifestBytes = fs.readFileSync(file);
  const manifest = JSON.parse(manifestBytes.toString('utf8')) as Manifest;
  if (!manifest || Object.keys(manifest).sort().join(',') !== 'files,kind,sourceCommit' ||
      manifest.kind !== 'aglit-desktop-windows-vm-v1' || !/^[a-f0-9]{40}$/.test(manifest.sourceCommit) ||
      !manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files))
    throw Error('Native Windows VM manifest required');

  const signature = await promisify(execFile)(customerWindowsPowerShell(), [
    '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(String.raw`
$ErrorActionPreference='Stop'
function Test-TemporaryArtifactPublisher($signature) {
  $leaf = $signature.SignerCertificate
  if (!$leaf -or !$signature.TimeStamperCertificate) { return $false }
  $extension = $leaf.Extensions['2.5.29.37']
  if (!$extension) { return $false }
  $usage = [System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($extension, $extension.Critical)
  $ekus = @($usage.EnhancedKeyUsages | ForEach-Object { $_.Value })
  if ($ekus -notcontains '1.3.6.1.4.1.311.97.1.0' -or
      $ekus -notcontains '1.3.6.1.4.1.311.97.671679781.663151708.525747025.49833456') { return $false }
  $chain = [System.Security.Cryptography.X509Certificates.X509Chain]::new()
  try {
    # Authenticode already validated the timestamp and signature. Use the leaf's
    # issuance time for this separate check of the issuing hierarchy.
    $chain.ChainPolicy.VerificationTime = $leaf.NotBefore.AddSeconds(1)
    $chain.ChainPolicy.RevocationMode = 'NoCheck'
    if (!$chain.Build($leaf)) { return $false }
    $root = $chain.ChainElements[$chain.ChainElements.Count - 1].Certificate
    $sha256 = [System.Security.Cryptography.SHA256]::Create()
    try {
      return [BitConverter]::ToString($sha256.ComputeHash($root.RawData)).Replace('-', '') -ceq '5367F20C7ADE0E2BCA790915056D086B720C33C1FA2A2661ACF787E3292E1270'
    } finally { $sha256.Dispose() }
  } finally { $chain.Dispose() }
}
$file=$env:AGLIT_DESKTOP_VM_EXECUTABLE
$signature=Get-AuthenticodeSignature -LiteralPath $file
if ($signature.Status -ne 'Valid' -or !$signature.SignerCertificate -or
    (($signature.SignerCertificate.Subject -notmatch '(?:^|,\s*)CN="?Aglit AI(?:[,"]|$)' -or
      $signature.SignerCertificate.Issuer -notmatch '(?:^|,\s*)CN="?Microsoft ID Verified CS ') -and
     !(Test-TemporaryArtifactPublisher $signature))) {
  throw 'Original Artifact Signing publisher required'
}
[Console]::Write('signed')
`, 'utf16le').toString('base64'),
  ], { encoding:'utf8', timeout:15000, maxBuffer:4096, windowsHide:true, env:{
    ...customerWindowsPowerShellEnvironment(), AGLIT_DESKTOP_VM_EXECUTABLE:process.execPath,
  } });
  if (signature.stdout.trim() !== 'signed' || !fs.readFileSync(file).equals(manifestBytes))
    throw Error('Original signed Windows VM package required');

  const capability = Object.freeze({
    sourceCommit: manifest.sourceCommit,
    assertFile(relative: string, bytes: Buffer) {
      const pin = Object.hasOwn(manifest.files, relative) ? manifest.files[relative] : undefined;
      if (!pin || !Number.isSafeInteger(pin.bytes) || pin.bytes < 1 || !/^[a-f0-9]{64}$/.test(pin.sha256) ||
          Object.keys(pin).sort().join(',') !== (pin.authenticode === true ? 'authenticode,bytes,sha256' : 'bytes,sha256'))
        throw Error('Original Windows VM resource required');
      if (pin.authenticode === true) {
        if (bytes.length < pin.bytes || bytes.length > pin.bytes + 1024 * 1024 || signatureSize(bytes) === 0 ||
            unsignedImageSha256(bytes) !== pin.sha256) throw Error('Signed Windows VM resource changed');
      } else if (bytes.length !== pin.bytes || createHash('sha256').update(bytes).digest('hex') !== pin.sha256) {
        throw Error('Pinned Windows VM resource changed');
      }
    },
  });
  admitted.add(capability);
  return capability;
}
