#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLISHED_AGENTS } from '../dist/index.js';
import { buildAgentArchive } from '../dist/index.js';

/**
 * Build ZIP archives for all published agents.
 * Archives are written to dist/archives/{agentId}.zip for manual upload.
 *
 * Note: Upload to KV/store still requires credentials and is not automated here.
 */

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const distRoot = path.join(projectRoot, 'dist');
const archivesRoot = path.join(distRoot, 'archives');

function ensureDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
}

function resolveToolsDir(): string | undefined {
  const dir = path.join(projectRoot, 'src', 'tools');
  return fs.existsSync(dir) ? dir : undefined;
}

function resolveScenariosDir(): string | undefined {
  const dir = path.join(projectRoot, 'src', 'scenarios');
  return fs.existsSync(dir) ? dir : undefined;
}

async function main() {
  ensureDir(archivesRoot);
  const toolsDir = resolveToolsDir();
  const scenariosDir = resolveScenariosDir();

  const entries = Object.entries(PUBLISHED_AGENTS);
  if (entries.length === 0) {
    console.log('[published-agents] No agents to build.');
    return;
  }

  for (const [key, published] of entries) {
    const archive = buildAgentArchive(published, toolsDir, scenariosDir);
    const outPath = path.join(archivesRoot, `${key}.zip`);
    fs.writeFileSync(outPath, archive.buffer);
    console.log(`📦 Built archive for ${key}: ${outPath}`);
  }

  console.log('[published-agents] Archives built. Upload to KV/store as needed.');
}

main().catch(err => {
  console.error('[published-agents] Deploy/build failed:', err);
  process.exit(1);
});
