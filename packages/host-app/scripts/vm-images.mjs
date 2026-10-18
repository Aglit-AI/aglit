#!/usr/bin/env node

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const packageRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(packageRoot, '../..');
// Fleet-specific image metadata is operator data, never host app resources.
const manifestPath = path.join(repoRoot, 'packages/pipeline-app/data/managed-vm-images.json');
const managedDeviceRegistryPath = path.join(
  repoRoot,
  'packages/pipeline-app/data/managed-device-registry.json'
);
const managedDeviceIdentityRoot = path.join(
  repoRoot,
  'packages/managed-devices/secrets/identities'
);
const DEFAULT_TOKEN_SECRET_PROJECT = 'peak-tide-473203-f4';
const DEFAULT_TOKEN_SECRET_NAME = 'cloudflare-api-token-aglit-managed-device-orchestrator-prod';

const normalizeString = value =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : '';

const parsePositiveIntegerOption = (value, optionName, fallback) => {
  const normalized = normalizeString(value);
  if (!normalized) return fallback;
  if (!/^\d+$/.test(normalized)) {
    throw new Error(`--${optionName} must be a positive integer`);
  }
  const parsed = Number.parseInt(normalized, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`--${optionName} must be a positive integer`);
  }
  return parsed;
};

const readManifest = () => {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!manifest || typeof manifest !== 'object' || !Array.isArray(manifest.images)) {
    throw new Error(`Invalid VM image manifest: ${manifestPath}`);
  }
  return manifest;
};

const parseArgs = () => {
  const parsed = {};
  const args = process.argv.slice(3);
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--' || !arg.startsWith('--')) {
      continue;
    }
    parsed[arg.slice(2)] =
      args[index + 1] && !args[index + 1].startsWith('--') ? args[index + 1] : '1';
    if (parsed[arg.slice(2)] !== '1') {
      index += 1;
    }
  }
  return parsed;
};

const printUsage = () => {
  console.log(`Usage: pnpm --filter @aglit-ai/host-app run vm:<command> -- [options]

Commands:
  list
  ensure-bucket
  stage | stage:mac
  upload | upload:mac
  download | download:mac
  restore | restore:mac | restore:windows

Common options:
  --device <mac|windows|linux|image-id>
  --device-id <managed-device-id>
  --target-device-id <managed-device-id>
  --target-host <user@magic-dns-host>
  --target-path <host-relative-or-absolute-path>
  --target-source-path <absolute Windows path already staged on target host>
  --replace
  --resume-existing
  --no-resume
  --chunk-size-mb <megabytes>
  --processor-count <guest-vcpus>
  --host-processor-reserve <logical-processors; default 2>
  --bootstrap
  --via-r2
  --stream-export (Mac source-only archive; no full temporary export file)
  --stream-import (Mac target-only restore; verify a private stopped import before promotion)
  --follow-part-prefix <prefix> (stream import: receive an ongoing capture privately; wait for its complete manifest before promotion)
  --resume-part-prefix <prefix> (stream export: compare every regenerated chunk before reuse)
  --prepared-export-path <path> (stream export: retain one verified archive for stable retries)

Bootstrap an existing Mac guest from repo root (no image restore):
  pnpm run bootstrap:managed-mac -- --host-id <host>

Managed Mac restore command:
  pnpm --filter @aglit-ai/host-app run vm:restore:mac -- --target-host <host> --target-path Projects/aglit-mac/tahoe-base --replace --bootstrap --via-r2`);
};

const resolveLocalPath = image =>
  path.isAbsolute(image.localPath) ? image.localPath : path.resolve(packageRoot, image.localPath);

const localImageExists = localPath => {
  try {
    return fs.statSync(localPath).size > 0;
  } catch {
    return false;
  }
};

const selectImages = (manifest, args) => {
  const selectedDevice = normalizeString(args.device || args.id);
  const selectedDeviceId = normalizeString(args['device-id']);
  const images = manifest.images.filter(image => {
    // Incident evidence is never part of a fleet baseline or platform restore.
    if (image.archiveOnly === true && selectedDevice !== image.id) {
      return false;
    }
    if (selectedDevice && image.id !== selectedDevice && image.platform !== selectedDevice) {
      return false;
    }
    if (selectedDeviceId && image.deviceId !== selectedDeviceId) {
      return false;
    }
    return true;
  });
  if (images.length === 0) {
    throw new Error(`No VM images matched selector ${JSON.stringify(args)}`);
  }
  return images;
};

const wrangler = (manifest, args, options = {}) => {
  const env = {
    ...process.env,
    CLOUDFLARE_API_TOKEN: resolveCloudflareToken(),
    CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID || normalizeString(manifest.accountId),
  };
  return execFileSync('corepack', ['pnpm', 'exec', 'wrangler', ...args], {
    cwd: packageRoot,
    env,
    encoding: options.encoding || 'utf8',
    stdio: options.stdio || 'inherit',
  });
};

const resolveCloudflareToken = () => {
  if (process.env.CLOUDFLARE_API_TOKEN?.trim()) {
    return process.env.CLOUDFLARE_API_TOKEN.trim();
  }
  const secretName =
    process.env.AGLIT_CLOUDFLARE_TOKEN_SECRET_NAME?.trim() || DEFAULT_TOKEN_SECRET_NAME;
  const projectId =
    process.env.AGLIT_CLOUDFLARE_TOKEN_SECRET_PROJECT?.trim() ||
    process.env.GCP_PROJECT_ID?.trim() ||
    DEFAULT_TOKEN_SECRET_PROJECT;
  try {
    return execFileSync(
      process.env.GCLOUD_BIN?.trim() || 'gcloud',
      [
        'secrets',
        'versions',
        'access',
        'latest',
        `--secret=${secretName}`,
        `--project=${projectId}`,
      ],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          CLOUDSDK_CORE_DISABLE_PROMPTS: '1',
        },
      }
    ).trim();
  } catch (gcloudError) {
    try {
      const raw = execFileSync(
        'corepack',
        ['pnpm', 'exec', 'wrangler', 'auth', 'token', '--json'],
        {
          cwd: packageRoot,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          env: process.env,
        }
      );
      const token = normalizeString(JSON.parse(raw).token);
      if (token) {
        return token;
      }
    } catch {
      // Preserve the original gcloud error when neither credential source works.
    }
    throw gcloudError;
  }
};

const ensureBucket = manifest => {
  const output = wrangler(manifest, ['r2', 'bucket', 'list'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (String(output).includes(`name:           ${manifest.bucket}`)) {
    console.log(`R2 bucket exists: ${manifest.bucket}`);
    return;
  }
  try {
    wrangler(manifest, ['r2', 'bucket', 'create', manifest.bucket]);
  } catch (error) {
    const stderr = String(error?.stderr || '');
    const stdout = String(error?.stdout || '');
    const message = `${stdout}\n${stderr}`;
    if (!message.includes('already exists')) {
      throw error;
    }
  }
};

const listImages = (manifest, images) => {
  for (const image of images) {
    const localPath = resolveLocalPath(image);
    const exists = localImageExists(localPath);
    console.log(
      [
        image.id,
        image.deviceId,
        `${manifest.bucket}/${image.objectKey}`,
        exists ? localPath : `${localPath} (missing)`,
      ].join('\t')
    );
  }
};

const uploadImages = async (manifest, images, args = {}) => {
  ensureBucket(manifest);
  for (const image of images) {
    if (image.platform === 'win' && args['via-r2'] === '1') {
      if (args['wrangler-relay'] === '1') {
        await relayUploadWindowsImageChunks(manifest, image, args);
      } else {
        remoteUploadWindowsImageChunks(manifest, image, args);
      }
      continue;
    }
    const localPath = resolveLocalPath(image);
    if (!localImageExists(localPath)) {
      throw new Error(`Local VM image missing for ${image.id}: ${localPath}`);
    }
    wrangler(manifest, [
      'r2',
      'object',
      'put',
      `${manifest.bucket}/${image.objectKey}`,
      '--remote',
      '--file',
      localPath,
    ]);
  }
};

const downloadImages = (manifest, images) => {
  for (const image of images) {
    const localPath = resolveLocalPath(image);
    fs.mkdirSync(path.dirname(localPath), { recursive: true });
    wrangler(manifest, [
      'r2',
      'object',
      'get',
      `${manifest.bucket}/${image.objectKey}`,
      '--remote',
      '--file',
      localPath,
    ]);
  }
};

const sshTarget = image => `aglit@${image.host}`;

const targetSshHost = (image, args) => {
  const host = normalizeString(args['target-host'] || args.host || args['host-id']);
  if (!host) {
    return sshTarget(image);
  }
  return host.includes('@') ? host : `aglit@${host}`;
};

const isMacTartExport = image =>
  image.platform === 'mac' &&
  (image.artifactFormat === 'tartExport' || String(image.localPath || '').endsWith('.tvm'));

const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, {
    stdio: options.stdio || 'inherit',
    encoding: options.encoding || 'utf8',
  });
  if (result.error) {
    throw result.error;
  }
  if ((result.status ?? 1) !== 0) {
    throw new Error(`${command} failed with exit status ${result.status}`);
  }
  return result.stdout;
};

const ensureManagedMacHostPython = target => {
  const scriptPath = path.join(repoRoot, 'scripts/deploy/ensure-managed-mac-host-python.sh');
  const result = spawnSync('ssh', [target, 'bash', '-s'], {
    input: fs.readFileSync(scriptPath),
    stdio: ['pipe', 'inherit', 'inherit'],
    encoding: 'utf8',
  });
  if (result.error) {
    throw result.error;
  }
  if ((result.status ?? 1) !== 0) {
    throw new Error(
      `failed to install user-space python on ${target} with exit status ${result.status}`
    );
  }
};

const runRemotePython = (target, source, { ensureHostPython = false, captureOutput = false } = {}) => {
  if (ensureHostPython) {
    ensureManagedMacHostPython(target);
  }
  const result = spawnSync(
    'ssh',
    [target, 'env', 'PATH=$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH', 'python3', '-'],
    {
      input: source,
      stdio: ['pipe', captureOutput ? 'pipe' : 'inherit', 'inherit'],
      encoding: 'utf8',
    }
  );
  if (result.error) {
    throw result.error;
  }
  if ((result.status ?? 1) !== 0) {
    throw new Error(`remote python failed on ${target} with exit status ${result.status}`);
  }
  return result.stdout;
};

const runRemoteRuby = (target, source) => {
  const result = spawnSync(
    'ssh',
    ['-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=12', target, 'ruby', '-'],
    {
      input: source,
      stdio: ['pipe', 'inherit', 'inherit'],
      encoding: 'utf8',
    }
  );
  if (result.error) {
    throw result.error;
  }
  if ((result.status ?? 1) !== 0) {
    throw new Error(`remote ruby failed on ${target} with exit status ${result.status}`);
  }
};

const runRemoteNode = (target, source) => {
  const result = spawnSync(
    'ssh',
    ['-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=12', target, 'node', '-'],
    {
      input: source,
      stdio: ['pipe', 'inherit', 'inherit'],
      encoding: 'utf8',
    }
  );
  if (result.error) {
    throw result.error;
  }
  if ((result.status ?? 1) !== 0) {
    throw new Error(`remote node failed on ${target} with exit status ${result.status}`);
  }
};

const runRemotePowerShell = (target, source) => {
  const remoteCommand =
    'powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass ' +
    '-Command "$input | Out-String | Invoke-Expression"';
  const result = spawnSync('ssh', [target, remoteCommand], {
    input: source,
    stdio: ['pipe', 'pipe', 'inherit'],
    encoding: 'utf8',
  });
  if (result.error) {
    throw result.error;
  }
  if ((result.status ?? 1) !== 0) {
    throw new Error(`remote PowerShell failed on ${target} with exit status ${result.status}`);
  }
  return result.stdout;
};

const prepareWindowsCaptureArtifact = (image, options = {}) => {
  const target = sshTarget(image);
  const config = {
    vmName: normalizeString(image.vmName),
    capturePath: normalizeString(image.sourcePath),
    reusePreparedCapture: options.reusePreparedCapture === true,
    optimizePreparedCapture: options.optimizePreparedCapture === true,
  };
  if (!config.vmName || !config.capturePath) {
    throw new Error(`Windows image ${image.id} requires vmName and sourcePath`);
  }

  // A Hyper-V checkpoint stores the live guest state in the attached AVHDX,
  // not in its parent VHDX. Always resolve the disk from the VM and flatten the
  // complete chain into a dedicated capture artifact. Requiring the VM to be
  // off prevents a crash-consistent or partially changing image from passing
  // as a fleet base image.
  const psScript = `
$ErrorActionPreference = 'Stop'
$config = ConvertFrom-Json @'
${JSON.stringify(config)}
'@
$vm = Get-VM -Name ([string]$config.vmName) -ErrorAction Stop
if ([string]$vm.State -ne 'Off' -and -not [bool]$config.reusePreparedCapture) {
  throw "Source VM $($config.vmName) must be Off before capture; current state=$($vm.State)"
}
$disks = @(Get-VMHardDiskDrive -VMName ([string]$config.vmName) -ErrorAction Stop)
if ($disks.Count -ne 1 -or [string]::IsNullOrWhiteSpace([string]$disks[0].Path)) {
  throw "Expected exactly one attached disk for $($config.vmName); found $($disks.Count)"
}
$attachedPath = [System.IO.Path]::GetFullPath([string]$disks[0].Path)
$capturePath = [System.IO.Path]::GetFullPath([string]$config.capturePath)
$chain = New-Object System.Collections.Generic.List[string]
$cursorPath = $attachedPath
while (-not [string]::IsNullOrWhiteSpace($cursorPath)) {
  $normalized = [System.IO.Path]::GetFullPath($cursorPath)
  $chain.Add($normalized) | Out-Null
  $cursorVhd = Get-VHD -Path $normalized -ErrorAction Stop
  $cursorPath = [string]$cursorVhd.ParentPath
}
if ($chain -contains $capturePath) {
  throw "Capture path must not overwrite any disk in the active VM chain: $capturePath"
}
$captureMetadataPath = $capturePath + '.capture.json'
if ([bool]$config.reusePreparedCapture -and (Test-Path -LiteralPath $capturePath -PathType Leaf) -and (Test-Path -LiteralPath $captureMetadataPath -PathType Leaf)) {
  $existingMetadata = Get-Content -LiteralPath $captureMetadataPath -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
  $captureItem = Get-Item -LiteralPath $capturePath -ErrorAction Stop
  if (
    [string]$existingMetadata.format -ne 'aglit-windows-vm-capture-v1' -or
    -not ($chain -contains [string]$existingMetadata.sourceAttachedPath) -or
    [string]$existingMetadata.capturePath -ine $capturePath -or
    [int64]$existingMetadata.captureSize -ne [int64]$captureItem.Length
  ) {
    throw "Prepared Windows capture provenance does not match the current source VM disk chain"
  }
  if ([bool]$config.optimizePreparedCapture) {
    Optimize-VHD -Path $capturePath -Mode Full -ErrorAction Stop
    $captureItem = Get-Item -LiteralPath $capturePath -ErrorAction Stop
    $existingMetadata.capturedAtUtc = (Get-Date).ToUniversalTime().ToString('o')
    $existingMetadata | Add-Member -NotePropertyName optimizedAtUtc -NotePropertyValue $existingMetadata.capturedAtUtc -Force
    $existingMetadata.captureSize = [int64]$captureItem.Length
    $existingMetadata | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $captureMetadataPath -Encoding UTF8
  }
  $existingMetadata | ConvertTo-Json -Depth 6 -Compress
  return
}
$captureDirectory = Split-Path -Parent $capturePath
New-Item -ItemType Directory -Path $captureDirectory -Force | Out-Null
$temporaryPath = Join-Path $captureDirectory (".{0}.{1}.vhdx" -f ([System.IO.Path]::GetFileNameWithoutExtension($capturePath)), [Guid]::NewGuid().ToString('N'))
try {
  Convert-VHD -Path $attachedPath -DestinationPath $temporaryPath -VHDType Dynamic -ErrorAction Stop
  $capturedVhd = Get-VHD -Path $temporaryPath -ErrorAction Stop
  if ([string]$capturedVhd.VhdType -eq 'Differencing' -or -not [string]::IsNullOrWhiteSpace([string]$capturedVhd.ParentPath)) {
    throw "Flattened capture unexpectedly retained a parent disk: $($capturedVhd.ParentPath)"
  }
  Move-Item -LiteralPath $temporaryPath -Destination $capturePath -Force
} finally {
  Remove-Item -LiteralPath $temporaryPath -Force -ErrorAction SilentlyContinue
}
$sourceVhd = Get-VHD -Path $attachedPath -ErrorAction Stop
$metadata = [ordered]@{
  format = 'aglit-windows-vm-capture-v1'
  capturedAtUtc = (Get-Date).ToUniversalTime().ToString('o')
  vmName = [string]$config.vmName
  vmId = [string]$vm.Id
  sourceAttachedPath = $attachedPath
  sourceVhdType = [string]$sourceVhd.VhdType
  sourceParentPath = [string]$sourceVhd.ParentPath
  sourceChain = @($chain)
  capturePath = $capturePath
  captureSize = (Get-Item -LiteralPath $capturePath -ErrorAction Stop).Length
}
$metadata | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath ($capturePath + '.capture.json') -Encoding UTF8
$metadata | ConvertTo-Json -Depth 6 -Compress
`;
  const output = runRemotePowerShell(target, psScript).trim();
  if (!output) {
    throw new Error(`Windows capture preparation returned no provenance for ${image.id}`);
  }
  console.log(`Prepared checkpoint-aware Windows capture: ${output}`);
  try {
    return JSON.parse(output.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error(`Windows capture preparation returned invalid provenance for ${image.id}`);
  }
};

const chunkManifestKey = image => `${image.objectKey}.manifest.json`;

const chunkPartPrefix = image => `${image.objectKey}.parts`;

const remoteUploadMacImageChunks = (manifest, image, args = {}) => {
  const target = sshTarget(image);
  if (args['stream-export'] === '1') {
    if (args['source-only'] !== '1' && args['upload-only'] !== '1') {
      throw new Error('--stream-export requires --source-only or --upload-only; target restore is a separate operation');
    }
    const config = { accountId: manifest.accountId, bucket: manifest.bucket,
      token: resolveCloudflareToken(), objectKey: image.objectKey,
      vmName: image.vmName, sourceHost: image.host,
      resumePartPrefix: args['resume-part-prefix'] || undefined,
      preparedExportPath: args['prepared-export-path'] || undefined };
    const source = fs.readFileSync(path.join(__dirname, 'mac-stream-export.py'), 'utf8');
    runRemotePython(target, source + '\nmain(json.loads(' + JSON.stringify(JSON.stringify(config)) + '))\n');
    return;
  }
  const config = {
    accountId: normalizeString(manifest.accountId),
    bucket: normalizeString(manifest.bucket),
    token: resolveCloudflareToken(),
    objectKey: image.objectKey,
    manifestKey: chunkManifestKey(image),
    partPrefix: chunkPartPrefix(image),
    sourceExportPath: normalizeString(image.sourceExportPath) || `${image.sourcePath}.tvm`,
    vmName: image.vmName,
    chunkSize:
      Math.max(16, Number.parseInt(normalizeString(args['chunk-size-mb']) || '256', 10)) *
      1024 *
      1024,
    concurrency: Math.max(1, Number.parseInt(normalizeString(args.concurrency) || '8', 10)),
    startPart:
      Number.parseInt(args['upload-start-part'] || args['start-part'] || '', 10) ||
      Number.parseInt(process.env.AGLIT_VM_UPLOAD_START_PART || '', 10) ||
      0,
    reuseExisting: args['no-resume'] !== '1',
  };
  console.log(`Uploading ${image.id} chunks from ${target}:${config.sourceExportPath} to R2`);
  runRemotePython(
    target,
    `
import hashlib
import http.client
import json
import math
import os
import shutil
import subprocess
import sys
import time
from urllib.parse import quote

config = json.loads(${JSON.stringify(JSON.stringify(config))})

def expand_path(value):
    if value == "~":
        return os.path.expanduser("~")
    if value.startswith("~/"):
        return os.path.join(os.path.expanduser("~"), value[2:])
    if os.path.isabs(value):
        return value
    return os.path.join(os.path.expanduser("~"), value)

def api_path(key):
    return "/client/v4/accounts/{}/r2/buckets/{}/objects/{}".format(
        config["accountId"],
        config["bucket"],
        quote(key, safe="/"),
    )

def request(method, key, *, body_bytes=None, stream_path=None, offset=0, length=0, content_type="application/octet-stream"):
    conn = http.client.HTTPSConnection("api.cloudflare.com", timeout=120)
    path = api_path(key)
    conn.putrequest(method, path)
    conn.putheader("Authorization", "Bearer " + config["token"])
    conn.putheader("Content-Type", content_type)
    if body_bytes is not None:
        conn.putheader("Content-Length", str(len(body_bytes)))
    elif stream_path is not None:
        conn.putheader("Content-Length", str(length))
    else:
        conn.putheader("Content-Length", "0")
    conn.endheaders()
    if body_bytes is not None:
        conn.send(body_bytes)
    elif stream_path is not None:
        remaining = length
        with open(stream_path, "rb") as handle:
            handle.seek(offset)
            while remaining > 0:
                chunk = handle.read(min(1024 * 1024, remaining))
                if not chunk:
                    raise RuntimeError("unexpected EOF while uploading {}".format(stream_path))
                conn.send(chunk)
                remaining -= len(chunk)
    response = conn.getresponse()
    payload = response.read()
    if response.status >= 300:
        raise RuntimeError("R2 {} {} failed: {} {}".format(method, key, response.status, payload[:500]))
    return payload

def find_tart():
    for candidate in (
        shutil.which("tart"),
        os.path.expanduser("~/.local/bin/tart"),
        "/opt/homebrew/bin/tart",
        "/usr/local/bin/tart",
    ):
        if candidate and os.path.exists(candidate):
            return candidate
    raise RuntimeError("Tart is not installed on source host")

export_path = expand_path(config["sourceExportPath"])
if not os.path.exists(export_path) or os.path.getsize(export_path) == 0:
    os.makedirs(os.path.dirname(export_path), exist_ok=True)
    subprocess.run([find_tart(), "export", config["vmName"], export_path], check=True)

size = os.path.getsize(export_path)
chunk_size = int(config["chunkSize"])
part_count = int(math.ceil(size / chunk_size))
digest = hashlib.sha256()
started = time.time()
with open(export_path, "rb") as handle:
    for index in range(part_count):
        offset = index * chunk_size
        length = min(chunk_size, size - offset)
        handle.seek(offset)
        remaining = length
        while remaining > 0:
            data = handle.read(min(1024 * 1024, remaining))
            if not data:
                raise RuntimeError("unexpected EOF while hashing {}".format(export_path))
            digest.update(data)
            remaining -= len(data)
        key = "{}/{}".format(config["partPrefix"], str(index).zfill(6))
        if index < int(config.get("startPart") or 0):
            elapsed = max(time.time() - started, 1)
            hashed = min(size, offset + length)
            rate = hashed / elapsed / (1024 * 1024)
            print("skipped existing chunk {}/{} ({:.1f} MiB/{:.1f} MiB, {:.1f} MiB/s hash)".format(
                index + 1,
                part_count,
                hashed / (1024 * 1024),
                size / (1024 * 1024),
                rate,
            ), flush=True)
            continue
        last_error = None
        for attempt in range(1, 6):
            try:
                request("PUT", key, stream_path=export_path, offset=offset, length=length)
                last_error = None
                break
            except Exception as error:
                last_error = error
                print("upload chunk {}/{} attempt {} failed: {}".format(index + 1, part_count, attempt, error), flush=True)
                time.sleep(min(60, 5 * attempt))
        if last_error is not None:
            raise last_error
        elapsed = max(time.time() - started, 1)
        uploaded = min(size, offset + length)
        rate = uploaded / elapsed / (1024 * 1024)
        print("uploaded chunk {}/{} ({:.1f} MiB/{:.1f} MiB, {:.1f} MiB/s)".format(
            index + 1,
            part_count,
            uploaded / (1024 * 1024),
            size / (1024 * 1024),
            rate,
        ), flush=True)

manifest = {
    "format": "aglit-vm-chunks-v1",
    "artifactFormat": "tartExport",
    "objectKey": config["objectKey"],
    "partPrefix": config["partPrefix"],
    "partCount": part_count,
    "chunkSize": chunk_size,
    "size": size,
    "sha256": digest.hexdigest(),
    "vmName": config["vmName"],
}
request(
    "PUT",
    config["manifestKey"],
    body_bytes=json.dumps(manifest, sort_keys=True).encode("utf-8"),
    content_type="application/json",
)
print("uploaded manifest {} for {} bytes".format(config["manifestKey"], size), flush=True)
`
  );
};

const remoteUploadWindowsImageChunks = (manifest, image, args = {}) => {
  const target = sshTarget(image);
  const preparedCapture = prepareWindowsCaptureArtifact(image, {
    reusePreparedCapture: args['reuse-capture'] === '1',
    optimizePreparedCapture: args['optimize-capture'] === '1',
  });
  const captureId = normalizeString(preparedCapture.capturedAtUtc).replace(/[^0-9A-Za-z]+/g, '-');
  if (!captureId) {
    throw new Error(`Windows capture provenance is missing capturedAtUtc for ${image.id}`);
  }
  const config = {
    accountId: normalizeString(manifest.accountId),
    bucket: normalizeString(manifest.bucket),
    token: resolveCloudflareToken(),
    objectKey: image.objectKey,
    manifestKey: chunkManifestKey(image),
    // Each capture owns an immutable part namespace. A previous image can
    // never satisfy resume checks for a new capture merely by sharing sizes.
    partPrefix: `${chunkPartPrefix(image)}/${captureId}`,
    captureId,
    sourcePath: normalizeString(image.sourcePath),
    vmName: image.vmName,
    chunkSize:
      Math.max(4, Number.parseInt(normalizeString(args['chunk-size-mb']) || '256', 10)) *
      1024 *
      1024,
    concurrency: Math.max(1, Number.parseInt(normalizeString(args.concurrency) || '8', 10)),
    startPart:
      Number.parseInt(args['upload-start-part'] || args['start-part'] || '', 10) ||
      Number.parseInt(process.env.AGLIT_VM_UPLOAD_START_PART || '', 10) ||
      0,
    // Chunk length does not prove chunk identity. A newly flattened VHDX can
    // have the same size/part layout as an older image while every block has
    // changed. Default to a complete upload; explicit resume is only safe for
    // retrying the exact same immutable capture artifact.
    reuseExisting: args.resume === '1' && args['no-resume'] !== '1',
  };
  console.log(`Uploading ${image.id} chunks from ${target}:${config.sourcePath} to R2`);
  runRemoteNode(
    target,
    `
const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');

const config = JSON.parse(${JSON.stringify(JSON.stringify(config))});
const sourcePath = config.sourcePath;
const size = fs.statSync(sourcePath).size;
if (!size) throw new Error('Windows VHDX is empty: ' + sourcePath);
const captureMetadataPath = sourcePath + '.capture.json';
if (!fs.existsSync(captureMetadataPath)) {
  throw new Error('Windows capture provenance is missing: ' + captureMetadataPath);
}
const capture = JSON.parse(fs.readFileSync(captureMetadataPath, 'utf8').replace(/^\uFEFF/, ''));
if (capture.format !== 'aglit-windows-vm-capture-v1' || capture.capturePath.toLowerCase() !== sourcePath.toLowerCase()) {
  throw new Error('Windows capture provenance does not match artifact: ' + captureMetadataPath);
}
const captureId = String(capture.capturedAtUtc || '').replace(/[^0-9A-Za-z]+/g, '-');
if (!captureId || captureId !== config.captureId) {
  throw new Error('Windows capture identity does not match upload namespace');
}
const partCount = Math.ceil(size / config.chunkSize);
const agent = new https.Agent({ keepAlive: true });

const apiPath = key =>
  '/client/v4/accounts/' + config.accountId + '/r2/buckets/' + config.bucket + '/objects/' +
  key.split('/').map(encodeURIComponent).join('/');

const responseError = (operation, key, response, body = '') => {
  const error = new Error(
    'R2 ' + operation + ' ' + key + ' failed: ' + response.statusCode +
    (body ? ' ' + body.slice(0, 500) : '')
  );
  error.statusCode = response.statusCode;
  const retryAfter = response.headers['retry-after'];
  if (retryAfter) {
    const seconds = Number(retryAfter);
    const retryAt = Date.parse(retryAfter);
    error.retryAfterMs = Number.isFinite(seconds)
      ? seconds * 1000
      : Number.isFinite(retryAt)
        ? Math.max(0, retryAt - Date.now())
        : 0;
  }
  return error;
};

const putBuffer = (key, body, contentType = 'application/octet-stream') =>
  new Promise((resolve, reject) => {
    const request = https.request({
      hostname: 'api.cloudflare.com',
      method: 'PUT',
      path: apiPath(key),
      agent,
      headers: {
        Authorization: 'Bearer ' + config.token,
        'Content-Type': contentType,
        'Content-Length': body.length,
      },
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        const responseBody = Buffer.concat(chunks).toString('utf8');
        if (response.statusCode >= 300) {
          reject(responseError('PUT', key, response, responseBody));
        } else {
          resolve();
        }
      });
    });
    request.setTimeout(120000, () => request.destroy(new Error('R2 PUT ' + key + ' timed out')));
    request.on('error', reject);
    request.end(body);
  });

const objectHasLength = (key, expectedLength) =>
  new Promise((resolve, reject) => {
    const request = https.request({
      hostname: 'api.cloudflare.com',
      method: 'GET',
      path: apiPath(key),
      agent,
      headers: {
        Authorization: 'Bearer ' + config.token,
      },
    }, response => {
      const statusCode = response.statusCode;
      const contentLength = Number(response.headers['content-length']);
      response.destroy();
      if (statusCode === 404) {
        resolve(false);
        return;
      }
      if (statusCode >= 300) {
        reject(responseError('GET metadata', key, response));
        return;
      }
      resolve(contentLength === expectedLength);
    });
    request.setTimeout(45000, () => request.destroy(new Error('R2 GET metadata ' + key + ' timed out')));
    request.on('error', reject);
    request.end();
  });

const putRange = (key, start, length) =>
  new Promise((resolve, reject) => {
    const request = https.request({
      hostname: 'api.cloudflare.com',
      method: 'PUT',
      path: apiPath(key),
      agent,
      headers: {
        Authorization: 'Bearer ' + config.token,
        'Content-Type': 'application/octet-stream',
        'Content-Length': length,
      },
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        const responseBody = Buffer.concat(chunks).toString('utf8');
        if (response.statusCode >= 300) {
          reject(responseError('PUT', key, response, responseBody));
        } else {
          resolve();
        }
      });
    });
    request.setTimeout(300000, () => request.destroy(new Error('R2 PUT ' + key + ' timed out')));
    request.on('error', reject);
    const stream = fs.createReadStream(sourcePath, { start, end: start + length - 1 });
    stream.on('error', reject);
    stream.pipe(request);
  });

const retry = async operation => {
  let lastError;
  for (let attempt = 1; attempt <= 12; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      console.log('attempt ' + attempt + ' failed: ' + error.message);
      // Cloudflare occasionally leaves a keep-alive connection pinned to an
      // unhealthy edge: every worker then starts receiving 401/5xx responses
      // until the whole uploader is restarted. Closing the pooled sockets here
      // preserves completed R2 parts and lets the retry establish a fresh TLS
      // connection without an expensive full resume scan.
      if (
        error.statusCode === 401 ||
        error.statusCode === 502 ||
        error.statusCode === 503 ||
        error.statusCode === 504 ||
        error.code === 'ECONNRESET' ||
        error.code === 'EPIPE'
      ) {
        agent.destroy();
      }
      // OAuth access tokens cannot recover by retrying the same credential.
      // Exit the remote uploader immediately so the local upload supervisor
      // can refresh Wrangler auth and resume at its contiguous chunk boundary.
      if (error.statusCode === 401) {
        throw error;
      }
      const retryAfterMs = Number(error.retryAfterMs) || 0;
      const exponentialMs = Math.min(120000, 2000 * (2 ** Math.min(attempt - 1, 6)));
      const jitterMs = Math.floor(Math.random() * 3000);
      await new Promise(resolve => setTimeout(resolve, Math.max(retryAfterMs, exponentialMs) + jitterMs));
      if (error.statusCode !== 429 && attempt >= 5) break;
    }
  }
  throw lastError;
};

(async () => {
  const startedAt = Date.now();
  let nextIndex = Math.min(config.startPart, partCount);
  let completedBytes = Math.min(size, nextIndex * config.chunkSize);
  if (nextIndex > 0) {
    console.log('resuming after ' + nextIndex + ' existing chunks');
  }
  const worker = async () => {
    while (true) {
      const index = nextIndex++;
      if (index >= partCount) return;
    const start = index * config.chunkSize;
    const length = Math.min(config.chunkSize, size - start);
    const key = config.partPrefix + '/' + String(index).padStart(6, '0');
    if (config.reuseExisting && await retry(() => objectHasLength(key, length))) {
      completedBytes += length;
      console.log('reused chunk ' + (index + 1) + '/' + partCount);
      continue;
    }
    await retry(() => putRange(key, start, length));
    completedBytes += length;
    const elapsed = Math.max(1, (Date.now() - startedAt) / 1000);
    const rate = (completedBytes - Math.min(size, config.startPart * config.chunkSize)) / elapsed / 1024 / 1024;
    console.log(
      'uploaded chunk ' +
      (index + 1) + '/' + partCount + ' (' +
      (completedBytes / 1024 / 1024).toFixed(1) + ' MiB/' +
      (size / 1024 / 1024).toFixed(1) + ' MiB, ' + rate.toFixed(1) + ' MiB/s)'
    );
    }
  }
  await Promise.all(Array.from({ length: Math.min(config.concurrency, partCount - config.startPart) }, worker));

  const digest = crypto.createHash('sha256');
  await new Promise((resolve, reject) => {
    const stream = fs.createReadStream(sourcePath);
    stream.on('data', chunk => digest.update(chunk));
    stream.on('error', reject);
    stream.on('end', resolve);
  });
  const chunkManifest = {
    format: 'aglit-vm-chunks-v1',
    artifactFormat: 'vhdx',
    objectKey: config.objectKey,
    partPrefix: config.partPrefix,
    partCount,
    chunkSize: config.chunkSize,
    size,
    sha256: digest.digest('hex'),
    vmName: config.vmName,
    capture,
  };
  await retry(() => putBuffer(config.manifestKey, Buffer.from(JSON.stringify(chunkManifest)), 'application/json'));
  console.log('uploaded manifest ' + config.manifestKey + ' for ' + size + ' bytes');
})().catch(error => {
  console.error(error.stack || error.message || String(error));
  process.exit(1);
});
`
  );
};

const relayUploadWindowsImageChunks = async (manifest, image, args = {}) => {
  const target = sshTarget(image);
  const preparedCapture = prepareWindowsCaptureArtifact(image, {
    reusePreparedCapture: args['reuse-capture'] === '1',
    optimizePreparedCapture: args['optimize-capture'] === '1',
  });
  const captureId = normalizeString(preparedCapture.capturedAtUtc).replace(/[^0-9A-Za-z]+/g, '-');
  if (!captureId) {
    throw new Error(`Windows capture provenance is missing capturedAtUtc for ${image.id}`);
  }
  const sourcePath = normalizeString(image.sourcePath);
  const size = Number(preparedCapture.captureSize);
  if (!Number.isSafeInteger(size) || size <= 0) {
    throw new Error(
      `Windows capture size is invalid for Wrangler relay: ${preparedCapture.captureSize}`
    );
  }
  const chunkSize =
    Math.max(4, Number.parseInt(normalizeString(args['chunk-size-mb']) || '256', 10)) * 1024 * 1024;
  const partCount = Math.ceil(size / chunkSize);
  const startPart = Math.min(
    partCount,
    Number.parseInt(args['upload-start-part'] || args['start-part'] || '', 10) ||
      Number.parseInt(process.env.AGLIT_VM_UPLOAD_START_PART || '', 10) ||
      0
  );
  const concurrency = Math.max(1, Number.parseInt(normalizeString(args.concurrency) || '8', 10));
  if (args.resume === '1' && startPart === 0) {
    throw new Error(
      'Wrangler relay resume requires an explicit --upload-start-part at the last confirmed contiguous chunk'
    );
  }
  const partPrefix = `${chunkPartPrefix(image)}/${captureId}`;
  const startedAt = Date.now();
  let nextIndex = startPart;
  let completedBytes = Math.min(size, startPart * chunkSize);

  const collect = stream => {
    let output = '';
    stream.setEncoding('utf8');
    stream.on('data', chunk => {
      output = `${output}${chunk}`.slice(-4000);
    });
    return () => output;
  };

  const uploadPart = (index, start, length, key) =>
    new Promise((resolve, reject) => {
      const remoteSource = `
const fs = require('node:fs');
const config = JSON.parse(${JSON.stringify(
        JSON.stringify({ sourcePath, start, end: start + length - 1 })
      )});
const stream = fs.createReadStream(config.sourcePath, { start: config.start, end: config.end });
stream.on('error', error => {
  console.error(error.stack || error.message || String(error));
  process.exitCode = 1;
});
stream.pipe(process.stdout);
`;
      const ssh = spawn(
        'ssh',
        ['-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=12', target, 'node', '-'],
        { stdio: ['pipe', 'pipe', 'pipe'] }
      );
      const wrangler = spawn(
        'corepack',
        [
          'pnpm',
          'exec',
          'wrangler',
          'r2',
          'object',
          'put',
          `${manifest.bucket}/${key}`,
          '--pipe',
          '--remote',
          '--content-type',
          'application/octet-stream',
        ],
        { cwd: packageRoot, stdio: ['pipe', 'pipe', 'pipe'] }
      );
      const sshError = collect(ssh.stderr);
      const wranglerOutput = collect(wrangler.stdout);
      const wranglerError = collect(wrangler.stderr);
      let sshStatus;
      let wranglerStatus;
      let settled = false;
      const finish = () => {
        if (settled || sshStatus === undefined || wranglerStatus === undefined) return;
        settled = true;
        if (sshStatus === 0 && wranglerStatus === 0) {
          resolve();
          return;
        }
        reject(
          new Error(
            [
              `Wrangler relay failed for chunk ${index + 1}/${partCount}`,
              `ssh=${sshStatus} wrangler=${wranglerStatus}`,
              sshError(),
              wranglerError(),
              wranglerOutput(),
            ]
              .filter(Boolean)
              .join('\n')
          )
        );
      };
      ssh.on('error', reject);
      wrangler.on('error', reject);
      ssh.on('close', status => {
        sshStatus = status;
        finish();
      });
      wrangler.on('close', status => {
        wranglerStatus = status;
        finish();
      });
      ssh.stdout.pipe(wrangler.stdin);
      ssh.stdin.end(remoteSource);
    });

  const retryPart = async (index, start, length, key) => {
    let lastError;
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      try {
        await uploadPart(index, start, length, key);
        return;
      } catch (error) {
        lastError = error;
        console.error(`Wrangler relay attempt ${attempt} failed: ${error.message}`);
        await new Promise(resolve =>
          setTimeout(resolve, Math.min(30000, 2000 * 2 ** (attempt - 1)))
        );
      }
    }
    throw lastError;
  };

  console.log(
    `Relaying ${image.id} chunks from ${target}:${sourcePath} through authenticated Wrangler/R2`
  );
  if (startPart > 0) {
    console.log(`resuming after ${startPart} confirmed chunks`);
  }
  const worker = async () => {
    while (true) {
      const index = nextIndex++;
      if (index >= partCount) return;
      const start = index * chunkSize;
      const length = Math.min(chunkSize, size - start);
      const key = `${partPrefix}/${String(index).padStart(6, '0')}`;
      await retryPart(index, start, length, key);
      completedBytes += length;
      const elapsed = Math.max(1, (Date.now() - startedAt) / 1000);
      const uploadedBytes = completedBytes - Math.min(size, startPart * chunkSize);
      console.log(
        `relayed chunk ${index + 1}/${partCount} (` +
          `${(completedBytes / 1024 / 1024).toFixed(1)} MiB/` +
          `${(size / 1024 / 1024).toFixed(1)} MiB, ` +
          `${(uploadedBytes / elapsed / 1024 / 1024).toFixed(1)} MiB/s)`
      );
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, partCount - startPart) }, worker));

  console.log('Computing remote capture SHA-256 before publishing the manifest');
  const hashResult = spawnSync(
    'ssh',
    ['-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=12', target, 'node', '-'],
    {
      input: `
const crypto = require('node:crypto');
const fs = require('node:fs');
const sourcePath = ${JSON.stringify(sourcePath)};
const digest = crypto.createHash('sha256');
const stream = fs.createReadStream(sourcePath);
stream.on('data', chunk => digest.update(chunk));
stream.on('error', error => { console.error(error.stack || error.message); process.exit(1); });
stream.on('end', () => console.log(digest.digest('hex')));
`,
      stdio: ['pipe', 'pipe', 'inherit'],
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
    }
  );
  if (hashResult.error) throw hashResult.error;
  if ((hashResult.status ?? 1) !== 0) {
    throw new Error(`Remote SHA-256 failed on ${target} with exit status ${hashResult.status}`);
  }
  const sha256 = normalizeString(hashResult.stdout);
  if (!/^[0-9a-f]{64}$/i.test(sha256)) {
    throw new Error(`Remote SHA-256 output is invalid: ${sha256}`);
  }
  const chunkManifest = {
    format: 'aglit-vm-chunks-v1',
    artifactFormat: 'vhdx',
    objectKey: image.objectKey,
    partPrefix,
    partCount,
    chunkSize,
    size,
    sha256,
    vmName: image.vmName,
    capture: preparedCapture,
  };
  const manifestUpload = spawnSync(
    'corepack',
    [
      'pnpm',
      'exec',
      'wrangler',
      'r2',
      'object',
      'put',
      `${manifest.bucket}/${chunkManifestKey(image)}`,
      '--pipe',
      '--remote',
      '--content-type',
      'application/json',
    ],
    {
      cwd: packageRoot,
      input: Buffer.from(JSON.stringify(chunkManifest)),
      stdio: ['pipe', 'inherit', 'inherit'],
    }
  );
  if (manifestUpload.error) throw manifestUpload.error;
  if ((manifestUpload.status ?? 1) !== 0) {
    throw new Error(`Wrangler manifest upload failed with exit status ${manifestUpload.status}`);
  }
  console.log(`uploaded manifest ${chunkManifestKey(image)} for ${size} bytes`);
};

const remoteDownloadAndRestoreMacImageChunks = (manifest, image, args) => {
  const target = targetSshHost(image, args);
  ensureManagedMacHostPython(target);
  const restorePath =
    normalizeString(args['target-path'] || args.path) || defaultMacRestorePath(image);
  const replace = args.replace === '1' || args.force === '1';
  const config = {
    accountId: normalizeString(manifest.accountId),
    bucket: normalizeString(manifest.bucket),
    token: resolveCloudflareToken(),
    manifestKey: chunkManifestKey(image),
    partPrefix: chunkPartPrefix(image),
    partCount: Number.parseInt(args['part-count'] || '', 10) || null,
    chunkSize: 256 * 1024 * 1024,
    restorePath,
    replace,
    vmName: image.vmName,
  };
  if (args['stream-import'] === '1') {
    config.objectKey = image.objectKey;
    config.sourceHost = image.host;
    if (args['follow-part-prefix']) {
      config.followPartPrefix = args['follow-part-prefix'];
      const snapshotScript = `
import hashlib,json,os,pathlib,shutil,subprocess
vm=json.loads(${JSON.stringify(JSON.stringify(image.vmName))})
tart=shutil.which('tart') or str(pathlib.Path.home()/'.local/bin/tart')
info=json.loads(subprocess.check_output([tart,'get',vm,'--format','json'],timeout=20))
if info.get('Running') or info.get('State')!='stopped':raise RuntimeError('Live capture source must remain stopped')
root=pathlib.Path(os.environ.get('TART_HOME',str(pathlib.Path.home()/'.tart')))
digest=hashlib.sha256((root/'vms'/vm/'config.json').read_bytes()).hexdigest()
print(json.dumps(dict(sourceConfigSha256=digest,sourceDiskBytes=int(info['Disk'])*1000**3,sourceSpecs={k:info[k] for k in ('CPU','Memory','Disk')})))
`;
      config.sourceSnapshot = JSON.parse(runRemotePython(sshTarget(image), snapshotScript, { captureOutput: true }));
    }
    const source = fs.readFileSync(path.join(__dirname, 'mac-stream-import.py'), 'utf8');
    console.log(`Streaming verified ${image.id} capture into private Tart storage on ${target}:${restorePath}`);
    runRemotePython(target, source + '\nmain(json.loads(' + JSON.stringify(JSON.stringify(config)) + '))\n');
    return;
  }
  console.log(`Downloading ${image.id} chunks from R2 and restoring on ${target}:${restorePath}`);
  runRemoteRuby(
    target,
    `
require 'digest'
require 'fileutils'
require 'json'
require 'net/http'
require 'open3'
require 'time'
require 'uri'

config = JSON.parse(${JSON.stringify(JSON.stringify(config))})

def expand_path(value)
  return Dir.home if value == '~'
  return File.join(Dir.home, value[2..]) if value.start_with?('~/')
  return value if value.start_with?('/')
  File.join(Dir.home, value)
end

def api_uri(config, key)
  escaped_key = key.split('/').map { |part| URI.encode_www_form_component(part) }.join('/')
  URI("https://api.cloudflare.com/client/v4/accounts/#{config['accountId']}/r2/buckets/#{config['bucket']}/objects/#{escaped_key}")
end

def get_object(config, key)
  uri = api_uri(config, key)
  request = Net::HTTP::Get.new(uri)
  request['Authorization'] = "Bearer #{config['token']}"
  response = Net::HTTP.start(uri.hostname, uri.port, use_ssl: true, read_timeout: 120, open_timeout: 30) do |http|
    http.request(request)
  end
  unless response.code.to_i < 300
    raise "R2 GET #{key} failed: #{response.code} #{response.body&.byteslice(0, 500)}"
  end
  response
end

def stream_object_to_file(config, key, path)
  uri = api_uri(config, key)
  request = Net::HTTP::Get.new(uri)
  request['Authorization'] = "Bearer #{config['token']}"
  File.open(path, 'wb') do |part|
    Net::HTTP.start(uri.hostname, uri.port, use_ssl: true, read_timeout: 300, open_timeout: 30) do |http|
      http.request(request) do |response|
        unless response.code.to_i < 300
          raise "R2 GET #{key} failed: #{response.code} #{response.body&.byteslice(0, 500)}"
        end
        response.read_body { |piece| part.write(piece) }
      end
    end
  end
end

def try_get_json(config, key)
  JSON.parse(get_object(config, key).body)
rescue StandardError => error
  warn "Unable to read R2 JSON object #{key}: #{error}"
  nil
end

def find_tart
  path_tart, = Open3.capture2('sh', '-lc', 'command -v tart 2>/dev/null')
  [
    path_tart.strip,
    File.expand_path('~/.local/bin/tart'),
    '/opt/homebrew/bin/tart',
    '/usr/local/bin/tart',
  ].find { |candidate| candidate && !candidate.empty? && File.exist?(candidate) } ||
    raise('Tart is not installed on target host')
end

chunk_manifest = try_get_json(config, config['manifestKey'])
if chunk_manifest.nil? && config['partCount'].nil?
  raise "R2 chunk manifest #{config['manifestKey']} is unavailable and --part-count was not provided. Check the Cloudflare R2 token or upload the manifest from the source host first."
end
chunk_manifest ||= {
  'format' => 'aglit-vm-chunks-v1',
  'artifactFormat' => 'tartExport',
  'partPrefix' => config['partPrefix'],
  'partCount' => Integer(config['partCount']),
  'chunkSize' => Integer(config['chunkSize']),
  'size' => 0,
  'sha256' => '',
}
raise "Unexpected chunk manifest format: #{chunk_manifest['format']}" unless chunk_manifest['format'] == 'aglit-vm-chunks-v1'

archive = "/tmp/aglit-vm-#{config['vmName']}-#{Time.now.to_i}.tvm"
digest = Digest::SHA256.new
written = 0
started = Time.now
part_path = "#{archive}.part"
File.open(archive, 'wb') do |output|
  Integer(chunk_manifest['partCount']).times do |index|
    key = "#{chunk_manifest['partPrefix']}/#{index.to_s.rjust(6, '0')}"
    loop do
      begin
        stream_object_to_file(config, key, part_path)
        File.open(part_path, 'rb') do |part|
          while (piece = part.read(8 * 1024 * 1024))
            output.write(piece)
            digest.update(piece)
            written += piece.bytesize
          end
        end
        break
      rescue StandardError => error
        FileUtils.rm_f(part_path)
        puts "waiting for chunk #{index + 1}/#{chunk_manifest['partCount']}: #{error}"
        STDOUT.flush
        sleep 15
      end
    end
    FileUtils.rm_f(part_path)
    GC.start
    elapsed = [Time.now - started, 1].max
    rate = written / elapsed / 1024.0 / 1024.0
    total_mib = Integer(chunk_manifest['size'] || 0) > 0 ? Integer(chunk_manifest['size']) / 1024.0 / 1024.0 : 0
    puts format('downloaded chunk %<idx>d/%<count>d (%<written>.1f MiB/%<total>.1f MiB, %<rate>.1f MiB/s)',
      idx: index + 1,
      count: chunk_manifest['partCount'],
      written: written / 1024.0 / 1024.0,
      total: total_mib,
      rate: rate)
    STDOUT.flush
  end
end
FileUtils.rm_f(part_path)

while chunk_manifest['sha256'].to_s.empty?
  refreshed = try_get_json(config, config['manifestKey'])
  if refreshed && !refreshed['sha256'].to_s.empty?
    chunk_manifest = refreshed
    break
  end
  puts "waiting for final chunk manifest #{config['manifestKey']}"
  STDOUT.flush
  sleep 15
end

raise "Downloaded size mismatch: #{written} != #{chunk_manifest['size']}" unless written == Integer(chunk_manifest['size'])
raise 'Downloaded sha256 mismatch' unless digest.hexdigest == chunk_manifest['sha256']

tart = find_tart
vm_name = config['vmName']
target_path = expand_path(config['restorePath'])
target_parent = File.dirname(target_path)
tart_link = File.join(Dir.home, '.tart', 'vms', vm_name)
replace = !!config['replace']

stdout, = Open3.capture2(tart, 'get', vm_name, '--format', 'json')
if stdout.include?('"Running" : true') || stdout.include?('"Running": true') || stdout.include?('"Running":true')
  system(tart, 'stop', vm_name)
end

if (File.exist?(target_path) || File.symlink?(target_path) || File.exist?(tart_link) || File.symlink?(tart_link)) && !replace
  raise 'Target VM already exists. Re-run with --replace to overwrite.'
end

timestamp = Time.now.strftime('%Y%m%d%H%M%S')
backup_path = ''
backup_link = ''
if File.exist?(target_path) || File.symlink?(target_path)
  backup_path = "#{target_path}.restore-backup-#{timestamp}"
  File.rename(target_path, backup_path)
end
if File.exist?(tart_link) || File.symlink?(tart_link)
  backup_link = "#{tart_link}.restore-backup-#{timestamp}"
  File.rename(tart_link, backup_link)
end

FileUtils.mkdir_p(target_parent)
FileUtils.mkdir_p(File.dirname(tart_link))
begin
  system(tart, 'import', archive, vm_name, exception: true)
  if tart_link != target_path
    FileUtils.rm_rf(target_path)
    File.rename(tart_link, target_path)
    File.symlink(target_path, tart_link)
  end
  system(tart, 'get', vm_name, '--format', 'json', exception: true)
rescue StandardError
  File.rename(backup_path, target_path) if !backup_path.empty? && !File.exist?(target_path)
  File.rename(backup_link, tart_link) if !backup_link.empty? && !File.exist?(tart_link) && !File.symlink?(tart_link)
  raise
else
  FileUtils.rm_rf(backup_path) unless backup_path.empty?
  FileUtils.rm_rf(backup_link) unless backup_link.empty?
ensure
  FileUtils.rm_f(archive)
end
`
  );
};

const stageImage = image => {
  const localPath = resolveLocalPath(image);
  fs.mkdirSync(path.dirname(localPath), { recursive: true });

  if (image.platform === 'mac') {
    console.log(`Staging ${image.id} from ${sshTarget(image)}:${image.sourcePath}`);
    if (isMacTartExport(image)) {
      const sourceExportPath = normalizeString(image.sourceExportPath) || `${image.sourcePath}.tvm`;
      const remoteCommand = [
        'set -euo pipefail',
        `export_spec=${quoteShell(sourceExportPath)}`,
        `vm_name=${quoteShell(image.vmName)}`,
        String.raw`
expand_path() {
  case "$1" in
    "~") printf '%s\n' "$HOME" ;;
    "~/"*) printf '%s/%s\n' "$HOME" "$(printf '%s' "$1" | sed 's#^~/##')" ;;
    /*) printf '%s\n' "$1" ;;
    *) printf '%s\n' "$HOME/$1" ;;
  esac
}
export_path="$(expand_path "$export_spec")"
if [ ! -s "$export_path" ]; then
  tart_bin="$(command -v tart || true)"
  if [ -z "$tart_bin" ] && [ -x "$HOME/.local/bin/tart" ]; then tart_bin="$HOME/.local/bin/tart"; fi
  if [ -z "$tart_bin" ] && [ -x "/opt/homebrew/bin/tart" ]; then tart_bin="/opt/homebrew/bin/tart"; fi
  if [ -z "$tart_bin" ] && [ -x "/usr/local/bin/tart" ]; then tart_bin="/usr/local/bin/tart"; fi
  if [ -z "$tart_bin" ]; then echo "Tart is not installed on source host" >&2; exit 1; fi
  mkdir -p "$(dirname "$export_path")"
  "$tart_bin" export "$vm_name" "$export_path"
fi
printf '%s\n' "$export_path"
`,
      ].join('; ');
      const remotePath = run('ssh', [sshTarget(image), remoteCommand], {
        stdio: ['ignore', 'pipe', 'inherit'],
      }).trim();
      if (!remotePath) {
        throw new Error(`Could not resolve source Tart export path for ${image.id}`);
      }
      run('scp', [`${sshTarget(image)}:${remotePath}`, localPath]);
      return;
    }
    const remoteCommand = [
      'set -euo pipefail',
      `src_spec=${quoteShell(image.sourcePath)}`,
      String.raw`
expand_path() {
  case "$1" in
    "~") printf '%s\n' "$HOME" ;;
    "~/"*) printf '%s/%s\n' "$HOME" "$(printf '%s' "$1" | sed 's#^~/##')" ;;
    /*) printf '%s\n' "$1" ;;
    *) printf '%s\n' "$HOME/$1" ;;
  esac
}
src="$(expand_path "$src_spec")"
`,
      'tar -C "$(dirname "$src")" -czf - "$(basename "$src")"',
    ].join('; ');
    const output = fs.openSync(localPath, 'w');
    const result = spawnSync('ssh', [sshTarget(image), remoteCommand], {
      stdio: ['ignore', output, 'inherit'],
    });
    fs.closeSync(output);
    if (result.error) {
      fs.rmSync(localPath, { force: true });
      throw result.error;
    }
    if ((result.status ?? 1) !== 0) {
      fs.rmSync(localPath, { force: true });
      throw new Error(`ssh archive failed for ${image.id}`);
    }
    return;
  }

  const source =
    image.platform === 'win'
      ? (() => {
          prepareWindowsCaptureArtifact(image);
          return `${sshTarget(image)}:${quoteScpWindowsPath(image.sourcePath)}`;
        })()
      : `${sshTarget(image)}:${image.sourcePath}`;
  console.log(`Staging ${image.id} from ${source}`);
  run('scp', [source, localPath]);
};

const stageImages = images => {
  for (const image of images) {
    stageImage(image);
  }
};

const defaultMacRestorePath = image =>
  normalizeString(image.restorePath) || `~/Projects/aglit-mac/${image.vmName}`;

const defaultWindowsRestorePath = image =>
  normalizeString(image.restorePath) || normalizeString(image.sourcePath);

const restoreMacImage = (manifest, image, args) => {
  if (!normalizeString(image.vmName)) {
    throw new Error(`Mac image ${image.id} is missing vmName`);
  }
  if (args['stream-import'] === '1' &&
      (args['via-r2'] !== '1' || args['target-only'] !== '1' ||
       args['source-only'] === '1' || args['upload-only'] === '1' || args['stream-export'] === '1')) {
    throw new Error('--stream-import requires --via-r2 and --target-only; source capture is a separate operation');
  }
  if (args['follow-part-prefix']) {
    if (args['stream-import'] !== '1' || args.bootstrap === '1') {
      throw new Error('--follow-part-prefix requires --stream-import without --bootstrap; live candidates must remain stopped');
    }
    const escapedKey = image.objectKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp(`^${escapedKey}\\.parts/[0-9a-f-]{36}$`).test(args['follow-part-prefix'])) {
      throw new Error('--follow-part-prefix must belong to the selected image capture namespace');
    }
  }
  if (args['via-r2'] === '1') {
    if (!isMacTartExport(image)) {
      throw new Error('--via-r2 restore currently requires a mac Tart export image');
    }
    if (args['target-only'] === '1') {
      remoteDownloadAndRestoreMacImageChunks(manifest, image, args);
      return;
    }
    if (args['source-only'] === '1' || args['upload-only'] === '1') {
      remoteUploadMacImageChunks(manifest, image, args);
      return;
    }
    remoteUploadMacImageChunks(manifest, image, args);
    remoteDownloadAndRestoreMacImageChunks(manifest, image, args);
    return;
  }
  const localPath = resolveLocalPath(image);
  if (!localImageExists(localPath)) {
    console.log(
      `Local image missing for ${image.id}; downloading ${manifest.bucket}/${image.objectKey}`
    );
    downloadImages(manifest, [image]);
  }
  if (!localImageExists(localPath)) {
    throw new Error(`Local VM image missing for ${image.id}: ${localPath}`);
  }

  const target = targetSshHost(image, args);
  const restorePath =
    normalizeString(args['target-path'] || args.path) || defaultMacRestorePath(image);
  const replace = args.replace === '1' || args.force === '1';
  const remoteArchive = `/tmp/aglit-vm-${image.id}-${Date.now()}-${path.basename(localPath)}`;

  console.log(`Uploading ${localPath} to ${target}:${remoteArchive}`);
  run('scp', [localPath, `${target}:${remoteArchive}`]);

  console.log(`Restoring Tart VM ${image.vmName} on ${target}:${restorePath}`);
  if (isMacTartExport(image)) {
    const remoteCommand = [
      'set -euo pipefail',
      `archive=${quoteShell(remoteArchive)}`,
      `vm_name=${quoteShell(image.vmName)}`,
      `target_spec=${quoteShell(restorePath)}`,
      `replace=${quoteShell(replace ? '1' : '0')}`,
      String.raw`
expand_path() {
  case "$1" in
    "~") printf '%s\n' "$HOME" ;;
    "~/"*) printf '%s/%s\n' "$HOME" "$(printf '%s' "$1" | sed 's#^~/##')" ;;
    /*) printf '%s\n' "$1" ;;
    *) printf '%s\n' "$HOME/$1" ;;
  esac
}
target_path="$(expand_path "$target_spec")"
target_parent="$(dirname "$target_path")"
tart_link="$HOME/.tart/vms/$vm_name"
tart_bin="$(command -v tart || true)"
if [ -z "$tart_bin" ] && [ -x "$HOME/.local/bin/tart" ]; then tart_bin="$HOME/.local/bin/tart"; fi
if [ -z "$tart_bin" ] && [ -x "/opt/homebrew/bin/tart" ]; then tart_bin="/opt/homebrew/bin/tart"; fi
if [ -z "$tart_bin" ] && [ -x "/usr/local/bin/tart" ]; then tart_bin="/usr/local/bin/tart"; fi
if [ -z "$tart_bin" ]; then echo "Tart is not installed on target host" >&2; exit 1; fi
if "$tart_bin" get "$vm_name" --format json >/dev/null 2>&1; then
  if "$tart_bin" get "$vm_name" --format json | grep -q '"Running"[[:space:]]*:[[:space:]]*true'; then
    "$tart_bin" stop "$vm_name" >/dev/null 2>&1 || true
  fi
fi
if [ -e "$target_path" ] || [ -L "$target_path" ] || [ -e "$tart_link" ] || [ -L "$tart_link" ]; then
  if [ "$replace" != "1" ]; then
    echo "Target VM already exists at $target_path or $tart_link. Re-run with --replace to overwrite." >&2
    exit 1
  fi
fi
backup_path=""
backup_link=""
if [ -e "$target_path" ] || [ -L "$target_path" ]; then
  backup_path="$target_path.restore-backup-$(date +%Y%m%d%H%M%S)"
  mv "$target_path" "$backup_path"
fi
if [ -e "$tart_link" ] || [ -L "$tart_link" ]; then
  backup_link="$tart_link.restore-backup-$(date +%Y%m%d%H%M%S)"
  mv "$tart_link" "$backup_link"
fi
mkdir -p "$target_parent" "$HOME/.tart/vms"
if ! "$tart_bin" import "$archive" "$vm_name"; then
  [ -z "$backup_path" ] || mv "$backup_path" "$target_path"
  [ -z "$backup_link" ] || mv "$backup_link" "$tart_link"
  exit 1
fi
imported_path="$tart_link"
if [ "$imported_path" != "$target_path" ]; then
  rm -rf "$target_path"
  mv "$imported_path" "$target_path"
  ln -sfn "$target_path" "$tart_link"
fi
if ! "$tart_bin" get "$vm_name" --format json; then
  [ -z "$backup_path" ] || mv "$backup_path" "$target_path"
  [ -z "$backup_link" ] || mv "$backup_link" "$tart_link"
  exit 1
fi
[ -z "$backup_path" ] || rm -rf "$backup_path"
[ -z "$backup_link" ] || rm -rf "$backup_link"
rm -f "$archive"
`,
    ].join('; ');
    run('ssh', [target, remoteCommand]);
    return;
  }
  const remoteCommand = [
    'set -euo pipefail',
    `archive=${quoteShell(remoteArchive)}`,
    `vm_name=${quoteShell(image.vmName)}`,
    `target_spec=${quoteShell(restorePath)}`,
    `replace=${quoteShell(replace ? '1' : '0')}`,
    String.raw`
expand_path() {
  case "$1" in
    "~") printf '%s\n' "$HOME" ;;
    "~/"*) printf '%s/%s\n' "$HOME" "$(printf '%s' "$1" | sed 's#^~/##')" ;;
    /*) printf '%s\n' "$1" ;;
    *) printf '%s\n' "$HOME/$1" ;;
  esac
}
target_path="$(expand_path "$target_spec")"
target_parent="$(dirname "$target_path")"
target_name="$(basename "$target_path")"
tart_bin="$(command -v tart || true)"
if [ -z "$tart_bin" ] && [ -x "$HOME/.local/bin/tart" ]; then tart_bin="$HOME/.local/bin/tart"; fi
if [ -z "$tart_bin" ] && [ -x "/opt/homebrew/bin/tart" ]; then tart_bin="/opt/homebrew/bin/tart"; fi
if [ -z "$tart_bin" ] && [ -x "/usr/local/bin/tart" ]; then tart_bin="/usr/local/bin/tart"; fi
if [ -z "$tart_bin" ]; then echo "Tart is not installed on target host" >&2; exit 1; fi
if "$tart_bin" get "$vm_name" --format json >/dev/null 2>&1; then
  if "$tart_bin" get "$vm_name" --format json | grep -q '"Running"[[:space:]]*:[[:space:]]*true'; then
    "$tart_bin" stop "$vm_name" >/dev/null 2>&1 || true
  fi
fi
if [ -e "$target_path" ] || [ -L "$target_path" ]; then
  if [ "$replace" != "1" ]; then
    echo "Target VM path already exists: $target_path. Re-run with --replace to overwrite." >&2
    exit 1
  fi
  backup_path="$target_path.restore-backup-$(date +%Y%m%d%H%M%S)"
  mv "$target_path" "$backup_path"
else
  backup_path=""
fi
mkdir -p "$target_parent" "$HOME/.tart/vms"
archive_root="$(tar -tzf "$archive" | sed -n '1s#/.*##p')"
if [ -z "$archive_root" ]; then
  echo "Could not determine archive root for $archive" >&2
  [ -z "$backup_path" ] || mv "$backup_path" "$target_path"
  exit 1
fi
rm -rf "$target_parent/$archive_root"
if ! tar -xzf "$archive" -C "$target_parent"; then
  [ -z "$backup_path" ] || mv "$backup_path" "$target_path"
  exit 1
fi
if [ "$archive_root" != "$target_name" ]; then
  rm -rf "$target_path"
  mv "$target_parent/$archive_root" "$target_path"
fi
ln -sfn "$target_path" "$HOME/.tart/vms/$vm_name"
if ! "$tart_bin" get "$vm_name" --format json; then
  [ -z "$backup_path" ] || mv "$backup_path" "$target_path"
  exit 1
fi
[ -z "$backup_path" ] || rm -rf "$backup_path"
rm -f "$archive"
`,
  ].join('; ');
  run('ssh', [target, remoteCommand]);
};

const restoreWindowsImage = (manifest, image, args) => {
  if (!normalizeString(image.vmName)) {
    throw new Error(`Windows image ${image.id} is missing vmName`);
  }
  const target = targetSshHost(image, args);
  const restorePath =
    normalizeString(args['target-path'] || args.path) || defaultWindowsRestorePath(image);
  if (!restorePath) {
    throw new Error(`Windows image ${image.id} is missing sourcePath/restorePath`);
  }
  const replace = args.replace === '1' || args.force === '1';
  const resumeExisting = args['resume-existing'] === '1';
  const viaR2 = args['via-r2'] === '1';
  const targetSourcePath = normalizeString(args['target-source-path']);
  const targetDeviceId = normalizeString(args['target-device-id']);
  let targetDevicePrivateKeyBase64 = '';
  if (targetDeviceId) {
    const registry = JSON.parse(fs.readFileSync(managedDeviceRegistryPath, 'utf8'));
    const targetDevice = registry.find(device => device?.deviceId === targetDeviceId);
    if (!targetDevice) {
      throw new Error(`Managed target device not found: ${targetDeviceId}`);
    }
    if (targetDevice.platform !== 'win' || targetDevice.runtimeTarget === 'host') {
      throw new Error(
        `Managed target device must be a VM-backed Windows device: ${targetDeviceId}`
      );
    }
    if (normalizeString(targetDevice.vmName) !== normalizeString(image.vmName)) {
      throw new Error(
        `Managed target device ${targetDeviceId} expects VM ${targetDevice.vmName || '<missing>'}, not ${image.vmName}`
      );
    }
    const identityPath = path.join(managedDeviceIdentityRoot, targetDeviceId, 'app-rsa-key.pem');
    const privateKey = fs.readFileSync(identityPath, 'utf8');
    const derivedFingerprint = crypto
      .createHash('sha256')
      .update(
        crypto.createPublicKey(privateKey).export({
          type: 'spki',
          format: 'der',
        })
      )
      .digest('hex');
    const expectedFingerprint = normalizeString(targetDevice.deviceIdentity?.publicKeyFingerprint);
    if (!expectedFingerprint || derivedFingerprint !== expectedFingerprint) {
      throw new Error(`Managed target identity fingerprint mismatch for ${targetDeviceId}`);
    }
    targetDevicePrivateKeyBase64 = Buffer.from(privateKey).toString('base64');
  }

  const config = {
    accountId: normalizeString(manifest.accountId),
    bucket: normalizeString(manifest.bucket),
    token: viaR2 ? resolveCloudflareToken() : '',
    objectKey: image.objectKey,
    manifestKey: chunkManifestKey(image),
    partPrefix: chunkPartPrefix(image),
    vmName: image.vmName,
    restorePath,
    memoryStartupBytes:
      Math.max(1, Number.parseInt(normalizeString(args['memory-gb']) || '12', 10)) *
      1024 *
      1024 *
      1024,
    // Resolve the default on the Hyper-V host, whose CPU topology may differ
    // from the machine running this command. An explicit processor count still
    // wins for hosts that need a fixed allocation.
    processorCount: parsePositiveIntegerOption(args['processor-count'], 'processor-count', 0),
    hostProcessorReserve: parsePositiveIntegerOption(
      args['host-processor-reserve'],
      'host-processor-reserve',
      2
    ),
    switchName: normalizeString(args['switch-name']) || 'Default Switch',
    replace,
    resumeExisting,
    viaR2,
    targetDeviceId,
    targetDevicePrivateKeyBase64,
    targetRuntimeUser: normalizeString(args['runtime-user']) || 'User',
    guestUser: normalizeString(args['guest-user']) || 'aglit',
    guestPassword:
      normalizeString(args['guest-password']) ||
      normalizeString(process.env.AGLIT_MANAGED_WINDOWS_GUEST_PASSWORD) ||
      'REDACTED_GUEST_PASSWORD',
    uploadedImagePath: targetSourcePath,
  };

  if (!viaR2 && !resumeExisting) {
    if (targetSourcePath) {
      console.log(`Using pre-staged Windows image on ${target}:${targetSourcePath}`);
    } else {
      const localPath = resolveLocalPath(image);
      if (!localImageExists(localPath)) {
        console.log(
          `Local image missing for ${image.id}; downloading ${manifest.bucket}/${image.objectKey}`
        );
        downloadImages(manifest, [image]);
      }
      if (!localImageExists(localPath)) {
        throw new Error(`Local VM image missing for ${image.id}: ${localPath}`);
      }
      const remoteTemp = `C:\\Users\\aglit\\aglit-vm-${image.id}-${Date.now()}-${path.basename(localPath)}`;
      console.log(`Uploading ${localPath} to ${target}:${remoteTemp}`);
      run('scp', [localPath, `${target}:${quoteScpWindowsPath(remoteTemp)}`]);
      config.uploadedImagePath = remoteTemp;
    }
  }

  console.log(
    `Restoring Hyper-V VM ${image.vmName} on ${target}:${restorePath}${viaR2 ? ' via R2' : ''}`
  );
  const psScript = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$config = ConvertFrom-Json @'
${JSON.stringify(config)}
'@

function Get-EncodedR2KeyPath {
  param([string]$Key)
  return (($Key -split '/') | ForEach-Object { [System.Uri]::EscapeDataString($_) }) -join '/'
}

function Download-R2Object {
  param(
    [string]$AccountId,
    [string]$Bucket,
    [string]$ObjectKey,
    [string]$Token,
    [string]$Destination,
    [bool]$Append = $false
  )

  Add-Type -AssemblyName System.Net.Http -ErrorAction Stop
  $encodedKey = Get-EncodedR2KeyPath -Key $ObjectKey
  $uri = "https://api.cloudflare.com/client/v4/accounts/$AccountId/r2/buckets/$Bucket/objects/$encodedKey"
  $request = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Get, $uri)
  $request.Headers.Authorization = [System.Net.Http.Headers.AuthenticationHeaderValue]::new('Bearer', $Token)
  $client = [System.Net.Http.HttpClient]::new()
  $client.Timeout = [TimeSpan]::FromHours(12)
  $response = $null
  $inputStream = $null
  $outputStream = $null
  try {
    $response = $client.SendAsync($request, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
    if (-not $response.IsSuccessStatusCode) {
      $body = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
      throw "R2 object download failed: $([int]$response.StatusCode) $($response.ReasonPhrase) $($body.Substring(0, [Math]::Min(500, $body.Length)))"
    }
    $inputStream = $response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
    $fileMode = if ($Append) { [System.IO.FileMode]::Append } else { [System.IO.FileMode]::Create }
    $outputStream = [System.IO.File]::Open($Destination, $fileMode, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
    $buffer = New-Object byte[] (4MB)
    $written = [int64]0
    $lastReport = [int64]0
    $startedAt = Get-Date
    while (($read = $inputStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
      $outputStream.Write($buffer, 0, $read)
      $written += $read
      if (($written - $lastReport) -ge 536870912) {
        $elapsed = [Math]::Max(1, ((Get-Date) - $startedAt).TotalSeconds)
        $rate = [Math]::Round(($written / 1MB) / $elapsed, 1)
        Write-Output ("[windows-vm-restore] downloaded {0:n1} MiB at {1:n1} MiB/s" -f ($written / 1MB), $rate)
        $lastReport = $written
      }
    }
    return $written
  } finally {
    if ($null -ne $outputStream) { $outputStream.Dispose() }
    if ($null -ne $inputStream) { $inputStream.Dispose() }
    if ($null -ne $response) { $response.Dispose() }
    $client.Dispose()
  }
}

function Get-R2JsonObject {
  param(
    [string]$AccountId,
    [string]$Bucket,
    [string]$ObjectKey,
    [string]$Token
  )

  Add-Type -AssemblyName System.Net.Http -ErrorAction Stop
  $encodedKey = Get-EncodedR2KeyPath -Key $ObjectKey
  $uri = "https://api.cloudflare.com/client/v4/accounts/$AccountId/r2/buckets/$Bucket/objects/$encodedKey"
  $request = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Get, $uri)
  $request.Headers.Authorization = [System.Net.Http.Headers.AuthenticationHeaderValue]::new('Bearer', $Token)
  $client = [System.Net.Http.HttpClient]::new()
  try {
    $response = $client.SendAsync($request).GetAwaiter().GetResult()
    $body = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
    if (-not $response.IsSuccessStatusCode) {
      throw "R2 object read failed: $([int]$response.StatusCode) $($response.ReasonPhrase)"
    }
    return $body | ConvertFrom-Json
  } finally {
    if ($null -ne $response) { $response.Dispose() }
    $client.Dispose()
  }
}

$vmName = [string]$config.vmName
$targetPath = [string]$config.restorePath
$replace = [bool]$config.replace
$resumeExisting = [bool]$config.resumeExisting
$viaR2 = [bool]$config.viaR2
$uploadedImagePath = [string]$config.uploadedImagePath
$memoryStartupBytes = [int64]$config.memoryStartupBytes
$configuredProcessorCount = [int]$config.processorCount
$hostProcessorReserve = [Math]::Max(1, [int]$config.hostProcessorReserve)
$hostLogicalProcessorCount = [int](
  Get-CimInstance Win32_Processor -ErrorAction Stop |
    Measure-Object -Property NumberOfLogicalProcessors -Sum
).Sum
$processorCount = if ($configuredProcessorCount -gt 0) {
  $configuredProcessorCount
} else {
  [Math]::Max(2, $hostLogicalProcessorCount - $hostProcessorReserve)
}
if ($processorCount -gt $hostLogicalProcessorCount) {
  throw "Requested $processorCount VM processors but host exposes only $hostLogicalProcessorCount logical processors"
}
Write-Output "[windows-vm-restore] processor policy host=$hostLogicalProcessorCount reserve=$hostProcessorReserve guest=$processorCount"
$switchName = [string]$config.switchName
$targetDeviceId = [string]$config.targetDeviceId
$targetDevicePrivateKeyBase64 = [string]$config.targetDevicePrivateKeyBase64
$targetRuntimeUser = [string]$config.targetRuntimeUser
$guestUser = [string]$config.guestUser
$guestPassword = [string]$config.guestPassword
$reseedTargetIdentity = -not [string]::IsNullOrWhiteSpace($targetDeviceId)
if ([string]::IsNullOrWhiteSpace($targetPath)) {
  throw 'restorePath is required'
}
if ((Test-Path -LiteralPath $targetPath) -and -not $replace -and -not $resumeExisting) {
  throw "Target VHDX already exists at $targetPath. Re-run with --replace to overwrite."
}

$vm = Get-VM -Name $vmName -ErrorAction SilentlyContinue
$disk = Get-VMHardDiskDrive -VMName $vmName -ErrorAction SilentlyContinue | Select-Object -First 1
$previousDiskPath = if ($disk) { [string]$disk.Path } else { '' }
$previousSwitchNames = @(
  Get-VMNetworkAdapter -VMName $vmName -ErrorAction SilentlyContinue |
    ForEach-Object { [string]$_.SwitchName } |
    Where-Object { -not [string]::IsNullOrWhiteSpace($_) }
)
if ($vm -and $vm.State -ne 'Off') {
  Write-Output "[windows-vm-restore] stopping VM $vmName"
  Stop-VM -Name $vmName -Force -TurnOff -ErrorAction Stop
  $deadline = (Get-Date).AddMinutes(5)
  do {
    Start-Sleep -Seconds 2
    $vm = Get-VM -Name $vmName -ErrorAction Stop
  } while ($vm.State -ne 'Off' -and (Get-Date) -lt $deadline)
  if ($vm.State -ne 'Off') {
    throw "VM $vmName did not stop before restore"
  }
}
if ($vm -and $reseedTargetIdentity) {
  Get-VMNetworkAdapter -VMName $vmName -ErrorAction SilentlyContinue |
    Disconnect-VMNetworkAdapter -ErrorAction Stop
}

$parent = Split-Path -Parent $targetPath
if (-not (Test-Path -LiteralPath $parent)) {
  New-Item -ItemType Directory -Path $parent -Force | Out-Null
}
$switch = Get-VMSwitch -Name $switchName -ErrorAction SilentlyContinue
if (-not $switch) {
  $switch = Get-VMSwitch | Select-Object -First 1
}
if (-not $switch) {
  throw 'No Hyper-V virtual switch is available for the managed Windows VM'
}
$timestamp = Get-Date -Format 'yyyyMMddHHmmss'
$backupPath = ''
$downloadPath = "$targetPath.download-$timestamp"
$restored = $false
$createdVm = $false

if ($resumeExisting) {
  if (-not (Test-Path -LiteralPath $targetPath)) {
    throw "Cannot resume Windows restore because the target VHDX is missing: $targetPath"
  }
  if (-not $vm) {
    throw "Cannot resume Windows restore because VM $vmName does not exist"
  }
  if (-not $disk -or [string]$disk.Path -ne $targetPath) {
    $actualDiskPath = if ($disk) { [string]$disk.Path } else { '<missing>' }
    throw "Cannot resume Windows restore because VM $vmName uses $actualDiskPath instead of $targetPath"
  }
  Write-Output "[windows-vm-restore] resuming existing network-isolated VM $vmName"
  $restored = $true
}
if (-not $resumeExisting) {
try {
  if (Test-Path -LiteralPath $targetPath) {
    $backupPath = "$targetPath.restore-backup-$timestamp"
    Write-Output "[windows-vm-restore] backing up existing VHDX to $backupPath"
    Move-Item -LiteralPath $targetPath -Destination $backupPath -Force
  }

  if ($viaR2) {
    $chunkManifest = $null
    try {
      $chunkManifest = Get-R2JsonObject -AccountId ([string]$config.accountId) -Bucket ([string]$config.bucket) -ObjectKey ([string]$config.manifestKey) -Token ([string]$config.token)
    } catch {
      $chunkManifest = $null
    }
    if ($chunkManifest) {
      if ([string]$chunkManifest.format -ne 'aglit-vm-chunks-v1') {
        throw "Unexpected Windows chunk manifest format: $($chunkManifest.format)"
      }
      Remove-Item -LiteralPath $downloadPath -Force -ErrorAction SilentlyContinue
      $written = [int64]0
      $startedAt = Get-Date
      for ($index = 0; $index -lt [int]$chunkManifest.partCount; $index++) {
        $key = "{0}/{1}" -f [string]$chunkManifest.partPrefix, $index.ToString('000000')
        $bytes = Download-R2Object -AccountId ([string]$config.accountId) -Bucket ([string]$config.bucket) -ObjectKey $key -Token ([string]$config.token) -Destination $downloadPath -Append $true
        $written += [int64]$bytes
        $elapsed = [Math]::Max(1, ((Get-Date) - $startedAt).TotalSeconds)
        $rate = [Math]::Round(($written / 1MB) / $elapsed, 1)
        Write-Output ("[windows-vm-restore] downloaded chunk {0}/{1} ({2:n1} MiB/{3:n1} MiB, {4:n1} MiB/s)" -f ($index + 1), [int]$chunkManifest.partCount, ($written / 1MB), ([int64]$chunkManifest.size / 1MB), $rate)
      }
      if ($written -ne [int64]$chunkManifest.size) {
        throw "Downloaded VHDX size mismatch: $written != $($chunkManifest.size)"
      }
      $actualHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $downloadPath).Hash.ToLowerInvariant()
      if ($actualHash -ne ([string]$chunkManifest.sha256).ToLowerInvariant()) {
        throw 'Downloaded VHDX SHA-256 mismatch'
      }
    } else {
      Write-Output "[windows-vm-restore] downloading R2 object $($config.objectKey)"
      $bytes = Download-R2Object -AccountId ([string]$config.accountId) -Bucket ([string]$config.bucket) -ObjectKey ([string]$config.objectKey) -Token ([string]$config.token) -Destination $downloadPath
      if ($bytes -le 0) {
        throw 'Downloaded VHDX is empty'
      }
    }
  } else {
    if ([string]::IsNullOrWhiteSpace($uploadedImagePath) -or -not (Test-Path -LiteralPath $uploadedImagePath)) {
      throw "Uploaded image path is missing on target host: $uploadedImagePath"
    }
    Move-Item -LiteralPath $uploadedImagePath -Destination $downloadPath -Force
  }

  Move-Item -LiteralPath $downloadPath -Destination $targetPath -Force
  if (-not $vm) {
    if ($reseedTargetIdentity) {
      Write-Output "[windows-vm-restore] creating network-isolated VM $vmName"
      New-VM -Name $vmName -Generation 2 -MemoryStartupBytes $memoryStartupBytes -VHDPath $targetPath -ErrorAction Stop | Out-Null
    } else {
      Write-Output "[windows-vm-restore] creating VM $vmName on switch $($switch.Name)"
      New-VM -Name $vmName -Generation 2 -MemoryStartupBytes $memoryStartupBytes -VHDPath $targetPath -SwitchName $switch.Name -ErrorAction Stop | Out-Null
    }
    $createdVm = $true
    Set-VM -Name $vmName -AutomaticCheckpointsEnabled $false -ErrorAction Stop | Out-Null
    Set-VMMemory -VMName $vmName -DynamicMemoryEnabled $false -StartupBytes $memoryStartupBytes -ErrorAction Stop | Out-Null
    Set-VMFirmware -VMName $vmName -EnableSecureBoot On -SecureBootTemplate MicrosoftWindows -ErrorAction Stop | Out-Null
    $vm = Get-VM -Name $vmName -ErrorAction Stop
    $disk = Get-VMHardDiskDrive -VMName $vmName -ErrorAction Stop | Select-Object -First 1
  } elseif ($disk -and [string]$disk.Path -ne $targetPath) {
    Set-VMHardDiskDrive -VMHardDiskDrive $disk -Path $targetPath -ErrorAction Stop
  } elseif (-not $disk) {
    Add-VMHardDiskDrive -VMName $vmName -Path $targetPath -ErrorAction Stop
  }
  $restored = $true
} catch {
  if ($createdVm) {
    Remove-VM -Name $vmName -Force -ErrorAction SilentlyContinue
  }
  if (Test-Path -LiteralPath $downloadPath) {
    Remove-Item -LiteralPath $downloadPath -Force -ErrorAction SilentlyContinue
  }
  if (-not [string]::IsNullOrWhiteSpace($backupPath) -and (Test-Path -LiteralPath $backupPath) -and -not (Test-Path -LiteralPath $targetPath)) {
    Move-Item -LiteralPath $backupPath -Destination $targetPath -Force
  }
  if ($disk -and -not [string]::IsNullOrWhiteSpace($previousDiskPath) -and (Test-Path -LiteralPath $previousDiskPath)) {
    Set-VMHardDiskDrive -VMHardDiskDrive $disk -Path $previousDiskPath -ErrorAction SilentlyContinue
  }
  if (-not $createdVm -and $reseedTargetIdentity -and $previousSwitchNames.Count -gt 0) {
    $fallbackSwitch = Get-VMSwitch -Name $previousSwitchNames[0] -ErrorAction SilentlyContinue
    if ($fallbackSwitch) {
      Get-VMNetworkAdapter -VMName $vmName -ErrorAction SilentlyContinue |
        Connect-VMNetworkAdapter -SwitchName $fallbackSwitch.Name -ErrorAction SilentlyContinue
    }
  }
  throw
}
}

# Restore always powers an existing VM off before this point, so enforce the
# same host-relative CPU policy for both newly created and resumed guests.
Set-VMProcessor -VMName $vmName -Count $processorCount -ErrorAction Stop | Out-Null

if (-not [string]::IsNullOrWhiteSpace($backupPath) -and (Test-Path -LiteralPath $backupPath)) {
  Remove-Item -LiteralPath $backupPath -Force -ErrorAction SilentlyContinue
}
  Write-Output "[windows-vm-restore] starting VM $vmName"
  Start-VM -Name $vmName -ErrorAction Stop
  $heartbeatOk = $false
  $deadline = (Get-Date).AddMinutes(5)
  do {
    Start-Sleep -Seconds 3
    $heartbeat = Get-VMIntegrationService -VMName $vmName -Name 'Heartbeat' -ErrorAction SilentlyContinue
    $runningVm = Get-VM -Name $vmName -ErrorAction SilentlyContinue
    if ($runningVm -and $runningVm.Uptime.TotalSeconds -ge 15 -and $heartbeat -and $heartbeat.PrimaryStatusDescription -match 'OK') {
      $heartbeatOk = $true
      break
    }
  } while ((Get-Date) -lt $deadline)
  if (-not $heartbeatOk) {
    throw "Restored VM $vmName started but heartbeat did not become OK"
  }
  if ($reseedTargetIdentity) {
    # Heartbeat becomes healthy before PowerShell Direct is consistently ready.
    Start-Sleep -Seconds 20
    if ([string]::IsNullOrWhiteSpace($targetDevicePrivateKeyBase64)) {
      throw "Managed target identity key is missing for $targetDeviceId"
    }
    $securePassword = ConvertTo-SecureString $guestPassword -AsPlainText -Force
    $credential = [pscredential]::new($guestUser, $securePassword)
    $identityDeadline = (Get-Date).AddMinutes(5)
    $identitySeeded = $false
    do {
      try {
        Invoke-Command -VMName $vmName -Credential $credential -ArgumentList $targetDevicePrivateKeyBase64,$targetRuntimeUser -ScriptBlock {
          param($KeyBase64, $RuntimeUser)
          $bytes = [Convert]::FromBase64String($KeyBase64)
          $runtimeSid = [Security.Principal.WindowsIdentity]::GetCurrent().User
          if (-not [string]::IsNullOrWhiteSpace($RuntimeUser)) {
            $expectedSid = ([Security.Principal.NTAccount]::new([Environment]::MachineName, $RuntimeUser)).Translate([Security.Principal.SecurityIdentifier])
            if ($runtimeSid.Value -cne $expectedSid.Value) { throw 'Original runtime user session required for identity enrollment' }
          }
          $targets = New-Object System.Collections.Generic.List[string]
          if ($env:APPDATA) {
            $targets.Add((Join-Path $env:APPDATA 'Aglit AI\app-rsa-key.pem'))
          }
          if ($env:USERPROFILE) {
            $targets.Add((Join-Path $env:USERPROFILE 'AppData\Roaming\Aglit AI\app-rsa-key.pem'))
          }
          if (-not [string]::IsNullOrWhiteSpace($RuntimeUser)) {
            $targets.Add("C:\Users\$RuntimeUser\AppData\Roaming\Aglit AI\app-rsa-key.pem")
          }
          $written = 0
          foreach ($keyPath in ($targets | Select-Object -Unique)) {
            $parent = Split-Path -Parent $keyPath
            New-Item -ItemType Directory -Path $parent -Force | Out-Null
            [System.IO.File]::WriteAllBytes($keyPath, $bytes)
            # An elevated runtime user's default token owner can be Administrators.
            # Preserve access rules; the enrolled runtime SID owns its new identity.
            $keyAcl = Get-Acl -LiteralPath $keyPath
            $keyAccess = $keyAcl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access)
            $keyAcl.SetOwner($runtimeSid)
            Set-Acl -LiteralPath $keyPath -AclObject $keyAcl
            $writtenAcl = Get-Acl -LiteralPath $keyPath
            if ($writtenAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $runtimeSid.Value -or $writtenAcl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access) -cne $keyAccess) {
              throw 'Original runtime identity owner or access rules differ after enrollment'
            }
            if ((Get-Item -LiteralPath $keyPath -ErrorAction Stop).Length -le 0) {
              throw "Managed device identity key is empty after write: $keyPath"
            }
            $written += 1
          }
          if ($written -lt 1) {
            throw 'Managed device identity key had no APPDATA/user-profile target'
          }
        } -ErrorAction Stop
        $identitySeeded = $true
      } catch {
        Start-Sleep -Seconds 3
      }
    } while (-not $identitySeeded -and (Get-Date) -lt $identityDeadline)
    if (-not $identitySeeded) {
      throw "Could not seed managed target identity for $targetDeviceId through PowerShell Direct"
    }
    Write-Output "[windows-vm-restore] seeded managed identity $targetDeviceId while network-isolated"
    Stop-VM -Name $vmName -Force -TurnOff -ErrorAction Stop
    Start-VM -Name $vmName -ErrorAction Stop
    $restartDeadline = (Get-Date).AddMinutes(5)
    do {
      Start-Sleep -Seconds 3
      $heartbeat = Get-VMIntegrationService -VMName $vmName -Name 'Heartbeat' -ErrorAction SilentlyContinue
      $runningVm = Get-VM -Name $vmName -ErrorAction SilentlyContinue
    } while ((-not $runningVm -or $runningVm.Uptime.TotalSeconds -lt 15 -or -not $heartbeat -or $heartbeat.PrimaryStatusDescription -notmatch 'OK') -and (Get-Date) -lt $restartDeadline)
    if (-not $runningVm -or $runningVm.Uptime.TotalSeconds -lt 15 -or -not $heartbeat -or $heartbeat.PrimaryStatusDescription -notmatch 'OK') {
      throw "Restored VM $vmName did not recover heartbeat after identity seeding"
    }
    Start-Sleep -Seconds 20
    Invoke-Command -VMName $vmName -Credential $credential -ScriptBlock {
      $staleStartupTasks = @(
        'Aglit AI Prod Startup',
        'Aglit AI Prod Interactive Recovery'
      )
      foreach ($taskName in $staleStartupTasks) {
        $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
        if ($task) {
          Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
          Disable-ScheduledTask -TaskName $taskName -ErrorAction Stop | Out-Null
        }
      }
      Get-Process -Name 'Aglit AI','cloudflared','chrome','msedge' -ErrorAction SilentlyContinue |
        Stop-Process -Force -ErrorAction SilentlyContinue
    } -ErrorAction Stop
    Write-Output "[windows-vm-restore] quarantined inherited runtime before network attachment"
    $networkAdapters = @(Get-VMNetworkAdapter -VMName $vmName -ErrorAction SilentlyContinue)
    if ($networkAdapters.Count -eq 0) {
      Add-VMNetworkAdapter -VMName $vmName -SwitchName $switch.Name -ErrorAction Stop
    } else {
      $networkAdapters | Connect-VMNetworkAdapter -SwitchName $switch.Name -ErrorAction Stop
    }
    Write-Output "[windows-vm-restore] connected $vmName after managed identity verification"
  }
  $restoredDisk = Get-VMHardDiskDrive -VMName $vmName -ErrorAction Stop | Select-Object -First 1
  [pscustomobject]@{
    status = 'ok'
    vmName = $vmName
    state = (Get-VM -Name $vmName).State.ToString()
    diskPath = [string]$restoredDisk.Path
    restorePath = $targetPath
    targetDeviceId = $targetDeviceId
  } | ConvertTo-Json -Compress
`;
  const result = spawnSync(
    'ssh',
    [
      target,
      'powershell -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$script = [Console]::In.ReadToEnd(); & ([ScriptBlock]::Create($script))"',
    ],
    {
      input: psScript,
      stdio: ['pipe', 'inherit', 'inherit'],
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
    }
  );
  if (result.error) {
    throw result.error;
  }
  if ((result.status ?? 1) !== 0) {
    throw new Error(`Windows restore failed on ${target} with exit status ${result.status}`);
  }
};

const restoreImages = (manifest, images, args) => {
  for (const image of images) {
    if (image.platform === 'mac') {
      restoreMacImage(manifest, image, args);
    } else if (image.platform === 'win') {
      restoreWindowsImage(manifest, image, args);
    } else {
      throw new Error(`Restore is not implemented for ${image.platform} images (${image.id})`);
    }
  }

  if (args.bootstrap === '1') {
    const platforms = new Set(images.map(image => image.platform));
    if (platforms.size > 1) {
      throw new Error('--bootstrap restore only supports one platform at a time');
    }
    const hostId = normalizeString(args['host-id']);
    const deviceId = normalizeString(args['device-id']);
    const targetDeviceId = normalizeString(args['target-device-id']);
    const targetHost = normalizeString(args['target-host'] || args.host);
    const platform = images[0]?.platform;
    const bootstrapArgs =
      platform === 'mac'
        ? hostId
          ? ['--host-id', hostId]
          : deviceId
            ? ['--device-id', deviceId]
            : targetHost && images.length === 1
              ? ['--ssh-host', targetHost, '--vm-name', images[0].vmName]
              : []
        : hostId
          ? ['--host-id', hostId]
          : targetDeviceId
            ? ['--device-id', targetDeviceId]
            : deviceId
              ? ['--device-id', deviceId]
              : [];
    if (bootstrapArgs.length === 0) {
      throw new Error(
        platform === 'mac'
          ? '--bootstrap requires --host-id, --device-id, or one --target-host image'
          : '--bootstrap for Windows requires --host-id or --device-id'
      );
    }
    if (platform === 'mac' && (args['skip-app-install'] === '1' || targetHost)) {
      bootstrapArgs.push('--skip-app-install');
    }
    run(
      path.join(
        repoRoot,
        platform === 'win'
          ? 'scripts/deploy/bootstrap-remote-windows-guest.sh'
          : 'scripts/deploy/bootstrap-remote-mac-vm.sh'
      ),
      bootstrapArgs
    );
  }
};

const quoteShell = value => `'${String(value).replace(/'/g, `'\\''`)}'`;

const quoteScpWindowsPath = value => {
  const normalized = String(value).replace(/\\/g, '/');
  const match = /^([A-Za-z]):\/(.*)$/.exec(normalized);
  return match ? `/${match[1]}:/${match[2]}` : normalized;
};

const command = process.argv[2] || 'list';
const args = parseArgs();
if (command === 'help' || args.help === '1' || args.h === '1') {
  printUsage();
  process.exit(0);
}
const manifest = readManifest();
const images = selectImages(manifest, args);

if (command === 'list') {
  listImages(manifest, images);
} else if (command === 'ensure-bucket') {
  ensureBucket(manifest);
} else if (command === 'stage') {
  stageImages(images);
} else if (command === 'upload') {
  await uploadImages(manifest, images, args);
} else if (command === 'download') {
  downloadImages(manifest, images);
} else if (command === 'restore') {
  restoreImages(manifest, images, args);
} else {
  throw new Error(`Unknown command: ${command}`);
}
