#!/usr/bin/env node

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const packageRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(packageRoot, '../..');
const manifestPath = path.join(packageRoot, 'vm-images.json');
const DEFAULT_TOKEN_SECRET_PROJECT = 'peak-tide-473203-f4';
const DEFAULT_TOKEN_SECRET_NAME = 'cloudflare-api-token-aglit-managed-device-orchestrator-prod';

const normalizeString = value =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : '';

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
  console.log(`Usage: pnpm --filter @aglit-ai/vms run <command> -- [options]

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
  --target-host <user@magic-dns-host>
  --target-path <host-relative-or-absolute-path>
  --replace
  --bootstrap
  --via-r2

Managed Mac one-command bootstrap from repo root:
  pnpm run bootstrap:managed-mac -- --target-host <host>

Managed Mac restore command:
  pnpm --filter @aglit-ai/vms run restore:mac -- --target-host <host> --target-path Projects/aglit-mac/tahoe-base --replace --bootstrap --via-r2`);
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
  return execFileSync(
    process.env.GCLOUD_BIN?.trim() || 'gcloud',
    ['secrets', 'versions', 'access', 'latest', `--secret=${secretName}`, `--project=${projectId}`],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        CLOUDSDK_CORE_DISABLE_PROMPTS: '1',
      },
    }
  ).trim();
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

const uploadImages = (manifest, images) => {
  ensureBucket(manifest);
  for (const image of images) {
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

const runRemotePython = (target, source) => {
  const result = spawnSync('ssh', [target, 'python3', '-'], {
    input: source,
    stdio: ['pipe', 'inherit', 'inherit'],
    encoding: 'utf8',
  });
  if (result.error) {
    throw result.error;
  }
  if ((result.status ?? 1) !== 0) {
    throw new Error(`remote python failed on ${target} with exit status ${result.status}`);
  }
};

const runRemoteRuby = (target, source) => {
  const result = spawnSync('ssh', [target, 'ruby', '-'], {
    input: source,
    stdio: ['pipe', 'inherit', 'inherit'],
    encoding: 'utf8',
  });
  if (result.error) {
    throw result.error;
  }
  if ((result.status ?? 1) !== 0) {
    throw new Error(`remote ruby failed on ${target} with exit status ${result.status}`);
  }
};

const chunkManifestKey = image => `${image.objectKey}.manifest.json`;

const chunkPartPrefix = image => `${image.objectKey}.parts`;

const remoteUploadMacImageChunks = (manifest, image, args = {}) => {
  const target = sshTarget(image);
  const config = {
    accountId: normalizeString(manifest.accountId),
    bucket: normalizeString(manifest.bucket),
    token: resolveCloudflareToken(),
    objectKey: image.objectKey,
    manifestKey: chunkManifestKey(image),
    partPrefix: chunkPartPrefix(image),
    sourceExportPath: normalizeString(image.sourceExportPath) || `${image.sourcePath}.tvm`,
    vmName: image.vmName,
    chunkSize: 256 * 1024 * 1024,
    startPart:
      Number.parseInt(args['upload-start-part'] || args['start-part'] || '', 10) ||
      Number.parseInt(process.env.AGLIT_VM_UPLOAD_START_PART || '', 10) ||
      0,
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

const remoteDownloadAndRestoreMacImageChunks = (manifest, image, args) => {
  const target = targetSshHost(image, args);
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
File.open(archive, 'wb') do |output|
  Integer(chunk_manifest['partCount']).times do |index|
    key = "#{chunk_manifest['partPrefix']}/#{index.to_s.rjust(6, '0')}"
    response = nil
    loop do
      begin
        response = get_object(config, key)
        break
      rescue StandardError => error
        puts "waiting for chunk #{index + 1}/#{chunk_manifest['partCount']}: #{error}"
        STDOUT.flush
        sleep 15
      end
    end
    body = response.body
    output.write(body)
    digest.update(body)
    written += body.bytesize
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
      ? `${sshTarget(image)}:${quoteScpWindowsPath(image.sourcePath)}`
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
  const viaR2 = args['via-r2'] === '1';

  const config = {
    accountId: normalizeString(manifest.accountId),
    bucket: normalizeString(manifest.bucket),
    token: viaR2 ? resolveCloudflareToken() : '',
    objectKey: image.objectKey,
    vmName: image.vmName,
    restorePath,
    replace,
    viaR2,
  };

  if (!viaR2) {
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
    [string]$Destination
  )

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
    $outputStream = [System.IO.File]::Open($Destination, [System.IO.FileMode]::Create, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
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

$vmName = [string]$config.vmName
$targetPath = [string]$config.restorePath
$replace = [bool]$config.replace
$viaR2 = [bool]$config.viaR2
$uploadedImagePath = [string]$config.uploadedImagePath
if ([string]::IsNullOrWhiteSpace($targetPath)) {
  throw 'restorePath is required'
}
if ((Test-Path -LiteralPath $targetPath) -and -not $replace) {
  throw "Target VHDX already exists at $targetPath. Re-run with --replace to overwrite."
}

$vm = Get-VM -Name $vmName -ErrorAction Stop
$disk = Get-VMHardDiskDrive -VMName $vmName -ErrorAction SilentlyContinue | Select-Object -First 1
$previousDiskPath = if ($disk) { [string]$disk.Path } else { '' }
if ($vm.State -ne 'Off') {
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

$parent = Split-Path -Parent $targetPath
if (-not (Test-Path -LiteralPath $parent)) {
  New-Item -ItemType Directory -Path $parent -Force | Out-Null
}
$timestamp = Get-Date -Format 'yyyyMMddHHmmss'
$backupPath = ''
$downloadPath = "$targetPath.download-$timestamp"
$restored = $false

try {
  if (Test-Path -LiteralPath $targetPath) {
    $backupPath = "$targetPath.restore-backup-$timestamp"
    Write-Output "[windows-vm-restore] backing up existing VHDX to $backupPath"
    Move-Item -LiteralPath $targetPath -Destination $backupPath -Force
  }

  if ($viaR2) {
    Write-Output "[windows-vm-restore] downloading R2 object $($config.objectKey)"
    $bytes = Download-R2Object -AccountId ([string]$config.accountId) -Bucket ([string]$config.bucket) -ObjectKey ([string]$config.objectKey) -Token ([string]$config.token) -Destination $downloadPath
    if ($bytes -le 0) {
      throw 'Downloaded VHDX is empty'
    }
  } else {
    if ([string]::IsNullOrWhiteSpace($uploadedImagePath) -or -not (Test-Path -LiteralPath $uploadedImagePath)) {
      throw "Uploaded image path is missing on target host: $uploadedImagePath"
    }
    Move-Item -LiteralPath $uploadedImagePath -Destination $downloadPath -Force
  }

  Move-Item -LiteralPath $downloadPath -Destination $targetPath -Force
  if ($disk -and [string]$disk.Path -ne $targetPath) {
    Set-VMHardDiskDrive -VMHardDiskDrive $disk -Path $targetPath -ErrorAction Stop
  } elseif (-not $disk) {
    Add-VMHardDiskDrive -VMName $vmName -Path $targetPath -ErrorAction Stop
  }
  $restored = $true
} catch {
  if (Test-Path -LiteralPath $downloadPath) {
    Remove-Item -LiteralPath $downloadPath -Force -ErrorAction SilentlyContinue
  }
  if (-not [string]::IsNullOrWhiteSpace($backupPath) -and (Test-Path -LiteralPath $backupPath) -and -not (Test-Path -LiteralPath $targetPath)) {
    Move-Item -LiteralPath $backupPath -Destination $targetPath -Force
  }
  if ($disk -and -not [string]::IsNullOrWhiteSpace($previousDiskPath) -and (Test-Path -LiteralPath $previousDiskPath)) {
    Set-VMHardDiskDrive -VMHardDiskDrive $disk -Path $previousDiskPath -ErrorAction SilentlyContinue
  }
  throw
}

if ($restored) {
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
    if ($heartbeat -and $heartbeat.PrimaryStatusDescription -match 'OK') {
      $heartbeatOk = $true
      break
    }
  } while ((Get-Date) -lt $deadline)
  if (-not $heartbeatOk) {
    throw "Restored VM $vmName started but heartbeat did not become OK"
  }
  $restoredDisk = Get-VMHardDiskDrive -VMName $vmName -ErrorAction Stop | Select-Object -First 1
  [pscustomobject]@{
    status = 'ok'
    vmName = $vmName
    state = (Get-VM -Name $vmName).State.ToString()
    diskPath = [string]$restoredDisk.Path
    restorePath = $targetPath
  } | ConvertTo-Json -Compress
}
`;
  const result = spawnSync(
    'ssh',
    [target, 'powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-'],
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
  uploadImages(manifest, images);
} else if (command === 'download') {
  downloadImages(manifest, images);
} else if (command === 'restore') {
  restoreImages(manifest, images, args);
} else {
  throw new Error(`Unknown command: ${command}`);
}
