#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import AdmZip from 'adm-zip';
import crypto from 'node:crypto';
import { resolveBuildDistRoot, resolveDeployDistRoot, resolveDistDirName } from './dist-paths.ts';

/**
 * Build ZIP archives for all default workspace agents.
 * Archives are written to {distDir}/archives/{agentId}.zip and uploaded to the
 * agent-store KV so the store can serve them without fallbacks.
 */

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const monorepoRoot = path.resolve(projectRoot, '..', '..');
const distDirName = resolveDistDirName();
const buildDistRoot = resolveBuildDistRoot();
const deployDistRoot = resolveDeployDistRoot();

// Load environment variables from .env files (for Cloudflare credentials)
function loadEnvFiles() {
  const envFiles = [
    path.join(monorepoRoot, '.env.shared'),
    path.join(monorepoRoot, '.env.development'),
    path.join(monorepoRoot, '.env.production'),
  ];
  for (const envFile of envFiles) {
    if (fs.existsSync(envFile)) {
      const content = fs.readFileSync(envFile, 'utf-8');
      for (const line of content.split('\n')) {
        const match = line.match(/^([^=:#]+)=(.*)$/);
        if (match) {
          const key = match[1].trim();
          const value = match[2].trim();
          if (!process.env[key]) {
            process.env[key] = value;
          }
        }
      }
    }
  }
}
loadEnvFiles();
const archivesRoot = path.join(deployDistRoot, 'archives');
const SYSTEM_OWNER_ID = '00000000-0000-0000-0000-000000000000';
const AGENT_ARCHIVE_PREFIX = 'agent-archive:';
const AGENT_INFO_PREFIX = 'agent-info:';
const AGENT_INDEX_PREFIX = 'agent-index:';
const AGENT_SCENARIOS_PREFIX = 'agent-scenarios:';
const AGENT_SCENARIOS_ZIP_PREFIX = 'agent-scenarios-zip:';
const IS_DEV =
  (process.env.AGLIT_ENV || process.env.NODE_ENV || '').toLowerCase() === 'development';

async function runCommand(command: string, args: string[], cwd: string): Promise<void> {
  const { spawn } = await import('node:child_process');
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(command, args, { cwd, stdio: 'inherit', shell: true });
    proc.on('close', code => {
      if (code === 0) resolve();
      else reject(new Error(`Command failed (${command} ${args.join(' ')}): ${code}`));
    });
    proc.on('error', reject);
  });
}

async function ensureBuilt() {
  const distIndex = path.join(buildDistRoot, 'src', 'index.js');
  if (fs.existsSync(distIndex)) {
    return;
  }
  console.log(`🔨 Building default-workspace (${distDirName} missing)...`);
  await runCommand('pnpm', ['run', IS_DEV ? 'build:dev' : 'build'], projectRoot);
}

function ensureDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
}

function resolveToolsDir(): string | undefined {
  const dir = path.join(projectRoot, '../root-workspace/src', 'tools');
  return fs.existsSync(dir) ? dir : undefined;
}

function resolveScenariosDir(): string | undefined {
  const dir = path.join(projectRoot, '../root-workspace/src', 'scenarios');
  return fs.existsSync(dir) ? dir : undefined;
}

function readAgentStoreNamespaceId(): string | null {
  const explicit =
    process.env.AGENT_STORE_NAMESPACE_ID ||
    process.env.AGLIT_AGENT_STORE_NAMESPACE_ID ||
    process.env.AGENT_STORE_KV_NAMESPACE_ID;
  if (explicit) return explicit;

  const wranglerPath = path.resolve(projectRoot, '../public-api/wrangler.toml');
  if (!fs.existsSync(wranglerPath)) {
    if (IS_DEV) {
      console.log(
        '[default-workspace] Skipping AGENT_STORE upload in dev: wrangler.toml was not found.'
      );
      return null;
    }
    throw new Error('AGENT_STORE namespace id not provided and wrangler.toml not found');
  }
  const toml = fs.readFileSync(wranglerPath, 'utf8');
  const match = toml.match(
    /\[\[kv_namespaces\]\][\s\S]*?binding\s*=\s*"AGENT_STORE"[\s\S]*?id\s*=\s*"([^"]+)"/
  );
  if (!match) {
    if (IS_DEV) {
      console.log(
        '[default-workspace] Skipping AGENT_STORE upload in dev: no AGENT_STORE binding was found in wrangler.toml.'
      );
      return null;
    }
    throw new Error('Unable to find AGENT_STORE namespace id in wrangler.toml');
  }
  return match[1];
}

const uploadKv = async (namespaceId: string, key: string, value: Buffer | string) => {
  // Avoid direct Cloudflare API calls in this repo (requires static API tokens).
  // Use Wrangler instead, relying on `wrangler login` locally or CI-managed auth.
  const tmpRoot = path.join(deployDistRoot, 'tmp-kv');
  ensureDir(tmpRoot);

  const hash = crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
  const tmpPath = path.join(tmpRoot, `kv-${hash}`);

  if (Buffer.isBuffer(value)) {
    fs.writeFileSync(tmpPath, value);
  } else {
    fs.writeFileSync(tmpPath, value, 'utf8');
  }

  try {
    await runCommand(
      'pnpm',
      [
        '--dir',
        path.join('packages', 'public-api'),
        'exec',
        'wrangler',
        'kv',
        'key',
        'put',
        key,
        '--namespace-id',
        namespaceId,
        '--path',
        tmpPath,
        '--remote',
        '--config',
        'wrangler.toml',
      ],
      monorepoRoot
    );
  } catch (error) {
    if (IS_DEV) {
      console.log(`⚠️  Skipping KV upload for ${key} (wrangler not authenticated in dev).`);
      return;
    }
    throw error;
  }
};

const extractScenarioArtifacts = (
  archiveBuffer: Buffer
): { manifest: any[]; zipBuffer: Buffer } | null => {
  const zip = new AdmZip(archiveBuffer);
  const entries = zip.getEntries();
  const scenarioZip = new AdmZip();
  let manifest: any[] | null = null;

  for (const entry of entries) {
    if (entry.entryName === 'defaults/scenarios/manifest.json') {
      try {
        manifest = JSON.parse(entry.getData().toString('utf8'));
      } catch {
        manifest = [];
      }
      scenarioZip.addFile(entry.entryName, entry.getData());
      continue;
    }
    if (entry.entryName.startsWith('defaults/scenarios/')) {
      scenarioZip.addFile(entry.entryName, entry.getData());
    }
  }

  if (!manifest && scenarioZip.getEntries().length === 0) {
    return null;
  }

  return {
    manifest: Array.isArray(manifest) ? manifest : [],
    zipBuffer: scenarioZip.toBuffer(),
  };
};

async function main() {
  await ensureBuilt();
  const mod = (await import(
    `../${distDirName}/src/index.js`
  )) as typeof import('../../root-workspace/src/index.ts');
  const { DEFAULT_WORKSPACE_AGENTS, buildAgentArchive, extractPublishableInfo } = mod;

  ensureDir(archivesRoot);
  const toolsDir = resolveToolsDir();
  const scenariosDir = resolveScenariosDir();
  const namespaceId = readAgentStoreNamespaceId();
  if (!namespaceId) {
    console.log('[default-workspace] Built defaults, skipping AGENT_STORE upload for local dev.');
    return;
  }

  const entries = Object.entries(DEFAULT_WORKSPACE_AGENTS);
  if (entries.length === 0) {
    console.log('[default-workspace] No agents to build.');
    return;
  }

  for (const [key, published] of entries) {
    const archive = buildAgentArchive(published, toolsDir, scenariosDir);
    const outPath = path.join(archivesRoot, `${key}.zip`);
    fs.writeFileSync(outPath, archive.buffer);
    console.log(`📦 Built archive for ${key}: ${outPath}`);

    // Upload archive
    const archiveKey = `${AGENT_ARCHIVE_PREFIX}${SYSTEM_OWNER_ID}:${key}`;
    await uploadKv(namespaceId, archiveKey, archive.buffer);

    // Upload index entry
    const indexKey = `${AGENT_INDEX_PREFIX}${key}`;
    const publishedAt = new Date().toISOString();
    await uploadKv(
      namespaceId,
      indexKey,
      JSON.stringify({ userId: SYSTEM_OWNER_ID, localAgentId: key, publishedAt })
    );

    // Upload agent info (publishable metadata)
    const info = extractPublishableInfo(published, SYSTEM_OWNER_ID);
    info.agentId = key;
    info.ownerId = SYSTEM_OWNER_ID;
    info.uploadedAt = publishedAt;
    const infoKey = `${AGENT_INFO_PREFIX}${SYSTEM_OWNER_ID}:${key}`;
    await uploadKv(namespaceId, infoKey, JSON.stringify(info));

    // Upload scenarios (manifest + zip) if present
    const scenarioArtifacts = extractScenarioArtifacts(Buffer.from(archive.buffer));
    if (scenarioArtifacts) {
      const scenariosKey = `${AGENT_SCENARIOS_PREFIX}${SYSTEM_OWNER_ID}:${key}`;
      const scenariosZipKey = `${AGENT_SCENARIOS_ZIP_PREFIX}${SYSTEM_OWNER_ID}:${key}`;
      await uploadKv(namespaceId, scenariosKey, JSON.stringify(scenarioArtifacts.manifest));
      await uploadKv(namespaceId, scenariosZipKey, scenarioArtifacts.zipBuffer);
    }
  }

  console.log('[default-workspace] Archives built and uploaded to AGENT_STORE KV.');
}

main().catch(err => {
  console.error('[default-workspace] Deploy/build failed:', err);
  process.exit(1);
});
