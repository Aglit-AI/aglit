#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const packageRoot = path.resolve(__dirname, '..');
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
    if (!arg.startsWith('--')) {
      continue;
    }
    parsed[arg.slice(2)] = args[index + 1] && !args[index + 1].startsWith('--') ? args[index + 1] : '1';
    if (parsed[arg.slice(2)] !== '1') {
      index += 1;
    }
  }
  return parsed;
};

const resolveLocalPath = image =>
  path.isAbsolute(image.localPath)
    ? image.localPath
    : path.resolve(packageRoot, image.localPath);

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
    CLOUDFLARE_ACCOUNT_ID:
      process.env.CLOUDFLARE_ACCOUNT_ID || normalizeString(manifest.accountId),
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
    const exists = fs.existsSync(localPath);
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
    if (!fs.existsSync(localPath)) {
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

const stageImage = image => {
  const localPath = resolveLocalPath(image);
  fs.mkdirSync(path.dirname(localPath), { recursive: true });

  if (image.platform === 'mac') {
    console.log(`Staging ${image.id} from ${sshTarget(image)}:${image.sourcePath}`);
    const remoteCommand = [
      'set -euo pipefail',
      `src=${quoteShell(image.sourcePath)}`,
      'tar -C "$(dirname "$src")" -czf - "$(basename "$src")"',
    ].join('; ');
    const result = spawnSync('ssh', [sshTarget(image), remoteCommand], {
      stdio: ['ignore', 'pipe', 'inherit'],
      encoding: 'buffer',
    });
    if (result.error) {
      throw result.error;
    }
    if ((result.status ?? 1) !== 0) {
      throw new Error(`ssh archive failed for ${image.id}`);
    }
    fs.writeFileSync(localPath, result.stdout);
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

const quoteShell = value => `'${String(value).replace(/'/g, `'\\''`)}'`;

const quoteScpWindowsPath = value => {
  const normalized = String(value).replace(/\\/g, '/');
  const match = /^([A-Za-z]):\/(.*)$/.exec(normalized);
  return match ? `/${match[1]}:/${match[2]}` : normalized;
};

const command = process.argv[2] || 'list';
const args = parseArgs();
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
} else {
  throw new Error(`Unknown command: ${command}`);
}
