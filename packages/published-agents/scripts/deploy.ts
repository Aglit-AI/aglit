#!/usr/bin/env node
/**
 * Deploy Script for Published Agents
 *
 * Usage:
 *   pnpm run deploy           # Deploys to production
 *   pnpm run deploy:dev       # Writes to local wrangler KV storage
 *   pnpm run deploy:prod      # Explicitly deploy to production
 *
 * Environment variables:
 *   AGLIT_ENV=development|production  # Target environment
 *   AGLIT_USER_ID                      # User ID for the agent archive (defaults to 'aglit-ai')
 *
 * For production, requires:
 *   - Cloudflare API token with KV write permissions
 *   - Account ID and namespace ID from wrangler.toml
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PublishableAgentInfo } from '@aglit-ai/types';
import { buildAgentArchive, extractPublishableInfo } from '../dist/archive-builder.js';
import { PUBLISHED_AGENTS } from '../dist/index.js';

// Note: Uses compiled dist/ files - run `pnpm build` first

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Configuration
const CLOUDFLARE_ACCOUNT_ID = '8ccd8a0c0c37fbe50594937c55680004';
const USER_REGISTRY_KV_ID = '5d7cc882e6d54b7ba1e6a108e79055e7';
const AGENT_ARCHIVE_PREFIX = 'agent-archive:';
const AGENT_INFO_PREFIX = 'agent-info:';
const DEFAULT_OWNER_ID = '00000000-0000-0000-0000-000000000000'; // System owner for default agents

interface DeployResult {
  agentId: string;
  success: boolean;
  message: string;
  shareUrl?: string;
  pageUrl?: string;
}

/**
 * Get the local wrangler KV storage path for development
 */
function getLocalKVPath(): string {
  const publicApiDir = path.resolve(__dirname, '../../public-api');
  // Wrangler dev stores KV data in .wrangler/state/dev/v3/kv/<namespace-id>
  return path.join(publicApiDir, '.wrangler', 'state', 'dev', 'v3', 'kv', USER_REGISTRY_KV_ID);
}

/**
 * Deploy agent archive to local wrangler KV (development)
 */
async function deployArchiveToLocal(agentId: string, archive: Buffer, filename: string): Promise<DeployResult> {
  const kvPath = getLocalKVPath();

  // Ensure the KV directory exists
  fs.mkdirSync(kvPath, { recursive: true });

  const ownerId = process.env.AGLIT_USER_ID || DEFAULT_OWNER_ID;
  const key = `${AGENT_ARCHIVE_PREFIX}${ownerId}:${agentId}`;

  // Wrangler KV local storage uses a specific format
  // Each key is stored as a file with the key name (URL-encoded)
  const encodedKey = encodeURIComponent(key);
  const dataPath = path.join(kvPath, encodedKey);

  // Write the archive buffer
  fs.writeFileSync(dataPath, archive);

  // Write metadata as a separate .meta file
  const metadata = {
    contentType: 'application/zip',
    uploadedAt: new Date().toISOString(),
    size: archive.length,
    filename,
  };
  fs.writeFileSync(`${dataPath}.meta`, JSON.stringify(metadata, null, 2));

  console.log(`  📁 Archive: ${dataPath}`);

  return {
    agentId,
    success: true,
    message: 'Archive deployed to local KV',
    shareUrl: `http://localhost:8787/api/users/${ownerId}/agents/${agentId}`,
  };
}

/**
 * Deploy agent info JSON to local wrangler KV (development)
 */
async function deployInfoToLocal(agentId: string, info: PublishableAgentInfo): Promise<DeployResult> {
  const kvPath = getLocalKVPath();

  // Ensure the KV directory exists
  fs.mkdirSync(kvPath, { recursive: true });

  const ownerId = process.env.AGLIT_USER_ID || DEFAULT_OWNER_ID;
  const key = `${AGENT_INFO_PREFIX}${ownerId}:${agentId}`;

  const encodedKey = encodeURIComponent(key);
  const dataPath = path.join(kvPath, encodedKey);

  // Write the info JSON
  const infoJson = JSON.stringify(info, null, 2);
  fs.writeFileSync(dataPath, infoJson);

  // Write metadata as a separate .meta file
  const metadata = {
    uploadedAt: info.uploadedAt,
    agentName: info.name,
  };
  fs.writeFileSync(`${dataPath}.meta`, JSON.stringify(metadata, null, 2));

  console.log(`  📁 Info: ${dataPath}`);

  return {
    agentId,
    success: true,
    message: 'Info deployed to local KV',
    pageUrl: `http://localhost:5173/users/${ownerId}/agents/${agentId}`,
  };
}

/**
 * Deploy agent archive to production Cloudflare KV
 */
async function deployArchiveToProduction(agentId: string, archive: Buffer, filename: string): Promise<DeployResult> {
  const apiToken = process.env.CLOUDFLARE_API_TOKEN;
  if (!apiToken) {
    return {
      agentId,
      success: false,
      message: 'CLOUDFLARE_API_TOKEN environment variable is required for production deployment',
    };
  }

  const ownerId = process.env.AGLIT_USER_ID || DEFAULT_OWNER_ID;
  const key = `${AGENT_ARCHIVE_PREFIX}${ownerId}:${agentId}`;

  const url = `https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/storage/kv/namespaces/${USER_REGISTRY_KV_ID}/values/${encodeURIComponent(key)}`;

  const metadata = {
    contentType: 'application/zip',
    uploadedAt: new Date().toISOString(),
    size: archive.length,
    filename,
  };

  try {
    const response = await fetch(url, {
      method: 'PUT',
      headers: {
        'Authorization': `Bearer ${apiToken}`,
        'Content-Type': 'application/octet-stream',
      },
      body: archive,
    });

    if (!response.ok) {
      const errorText = await response.text();
      return {
        agentId,
        success: false,
        message: `Cloudflare API error: ${response.status} ${errorText}`,
      };
    }

    // Also set the metadata
    const metadataUrl = `https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/storage/kv/namespaces/${USER_REGISTRY_KV_ID}/metadata/${encodeURIComponent(key)}`;
    await fetch(metadataUrl, {
      method: 'PUT',
      headers: {
        'Authorization': `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(metadata),
    });

    const shareUrl = `https://app.aglit.ai/api/users/${ownerId}/agents/${agentId}`;

    return {
      agentId,
      success: true,
      message: 'Archive deployed to production',
      shareUrl,
    };
  } catch (error) {
    return {
      agentId,
      success: false,
      message: `Network error: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Deploy agent info JSON to production Cloudflare KV
 */
async function deployInfoToProduction(agentId: string, info: PublishableAgentInfo): Promise<DeployResult> {
  const apiToken = process.env.CLOUDFLARE_API_TOKEN;
  if (!apiToken) {
    return {
      agentId,
      success: false,
      message: 'CLOUDFLARE_API_TOKEN environment variable is required for production deployment',
    };
  }

  const ownerId = process.env.AGLIT_USER_ID || DEFAULT_OWNER_ID;
  const key = `${AGENT_INFO_PREFIX}${ownerId}:${agentId}`;

  const url = `https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/storage/kv/namespaces/${USER_REGISTRY_KV_ID}/values/${encodeURIComponent(key)}`;

  const infoJson = JSON.stringify(info);

  try {
    const response = await fetch(url, {
      method: 'PUT',
      headers: {
        'Authorization': `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
      },
      body: infoJson,
    });

    if (!response.ok) {
      const errorText = await response.text();
      return {
        agentId,
        success: false,
        message: `Cloudflare API error for info: ${response.status} ${errorText}`,
      };
    }

    // Also set the metadata
    const metadataUrl = `https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/storage/kv/namespaces/${USER_REGISTRY_KV_ID}/metadata/${encodeURIComponent(key)}`;
    await fetch(metadataUrl, {
      method: 'PUT',
      headers: {
        'Authorization': `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        uploadedAt: info.uploadedAt,
        agentName: info.name,
      }),
    });

    const pageUrl = `https://aglit.ai/u/${ownerId}/agents/${agentId}`;

    return {
      agentId,
      success: true,
      message: 'Info deployed to production',
      pageUrl,
    };
  } catch (error) {
    return {
      agentId,
      success: false,
      message: `Network error: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Main deploy function
 */
async function main() {
  const env = process.env.AGLIT_ENV || 'production';
  const isDev = env === 'development';
  const ownerId = process.env.AGLIT_USER_ID || DEFAULT_OWNER_ID;

  console.log('\n🚀 Deploying Published Agents');
  console.log(`   Environment: ${env}`);
  console.log(`   Owner ID: ${ownerId}`);
  console.log('');

  const results: DeployResult[] = [];

  for (const [agentId, published] of Object.entries(PUBLISHED_AGENTS)) {
    console.log(`📦 Building archive for: ${agentId}`);

    // Build archive
    const archive = buildAgentArchive(published);
    console.log(`   Archive size: ${(archive.buffer.length / 1024).toFixed(2)} KB`);
    console.log(`   Filename: ${archive.filename}`);

    // Extract publishable info
    const info = extractPublishableInfo(published, ownerId);
    console.log(`   Agent name: ${info.name}`);
    console.log(`   Tools: ${info.toolIds?.length ?? 0}`);

    // Deploy archive
    const archiveResult = isDev
      ? await deployArchiveToLocal(agentId, archive.buffer, archive.filename)
      : await deployArchiveToProduction(agentId, archive.buffer, archive.filename);

    results.push(archiveResult);

    if (archiveResult.success) {
      console.log(`   ✅ ${archiveResult.message}`);
      if (archiveResult.shareUrl) {
        console.log(`   🔗 Download: ${archiveResult.shareUrl}`);
      }
    } else {
      console.log(`   ❌ ${archiveResult.message}`);
    }

    // Deploy info
    const infoResult = isDev
      ? await deployInfoToLocal(agentId, info)
      : await deployInfoToProduction(agentId, info);

    results.push(infoResult);

    if (infoResult.success) {
      console.log(`   ✅ ${infoResult.message}`);
      if (infoResult.pageUrl) {
        console.log(`   🌐 Page: ${infoResult.pageUrl}`);
      }
    } else {
      console.log(`   ❌ ${infoResult.message}`);
    }

    console.log('');
  }

  // Summary
  const successful = results.filter(r => r.success).length;
  const failed = results.filter(r => !r.success).length;

  console.log('📊 Deployment Summary');
  console.log(`   Total deployments: ${results.length}`);
  console.log(`   Successful: ${successful}`);
  console.log(`   Failed: ${failed}`);

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch(error => {
  console.error('❌ Deployment failed:', error);
  process.exit(1);
});
