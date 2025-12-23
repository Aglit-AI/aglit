/**
 * Agent Store Worker - Handles store.aglit.ai requests
 *
 * Provides public access to published agents via simple /agents/{agentId} URLs.
 * Looks up agents in the following order:
 * 1. System-owned agents (SYSTEM_OWNER_ID)
 * 2. Agent index lookup (for user-published agents)
 */

import { Hono } from 'hono';
import type { KVNamespace } from '@cloudflare/workers-types';

interface Env {
  AGENT_STORE: KVNamespace;
  ENVIRONMENT: string;
}

// System owner ID for pre-published/community agents
const SYSTEM_OWNER_ID = '00000000-0000-0000-0000-000000000000';
const AGENT_ARCHIVE_PREFIX = 'agent-archive:';
const AGENT_INFO_PREFIX = 'agent-info:';
const AGENT_INDEX_PREFIX = 'agent-index:';
const AGENT_PICTURE_PREFIX = 'agent-picture:';
const DEFAULT_AGENT_ARCHIVE_CONTENT_TYPE = 'application/zip';

interface AgentArchiveMetadata {
  contentType: string;
  uploadedAt: string;
  size: number;
  filename?: string;
}

interface AgentPictureMetadata {
  contentType: string;
  uploadedAt: string;
  size: number;
}

interface AgentIndexEntry {
  userId: string;
  publishedAt: string;
}

const buildAgentArchiveKey = (userId: string, agentId: string): string =>
  `${AGENT_ARCHIVE_PREFIX}${userId}:${agentId}`;

const buildAgentInfoKey = (userId: string, agentId: string): string =>
  `${AGENT_INFO_PREFIX}${userId}:${agentId}`;

const buildAgentIndexKey = (agentId: string): string => `${AGENT_INDEX_PREFIX}${agentId}`;

const buildAgentPictureKey = (userId: string, agentId: string): string =>
  `${AGENT_PICTURE_PREFIX}${userId}:${agentId}`;

// Create Hono app for store routes
const app = new Hono<{ Bindings: Env }>();

// Health check
app.get('/health', c => {
  return c.json({
    status: 'healthy',
    service: 'agent-store',
    timestamp: new Date().toISOString(),
  });
});

// Get agent archive by ID
// Tries system-owned first, then looks up via agent index
app.get('/agents/:agentId', async c => {
  try {
    const agentId = c.req.param('agentId')?.trim();
    if (!agentId) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'Agent ID is required.',
        },
        400
      );
    }

    // Try to find the agent owner
    let lookupUserId: string | null = null;

    // First, check the agent index for user-published agents
    const indexEntry = await c.env.AGENT_STORE.get<AgentIndexEntry>(
      buildAgentIndexKey(agentId),
      'json'
    );

    if (indexEntry?.userId) {
      lookupUserId = indexEntry.userId;
    } else {
      // Fall back to system owner for pre-published agents
      lookupUserId = SYSTEM_OWNER_ID;
    }

    // Fetch the archive
    const stored = await c.env.AGENT_STORE.getWithMetadata<AgentArchiveMetadata>(
      buildAgentArchiveKey(lookupUserId, agentId),
      'arrayBuffer'
    );

    if (!stored || !stored.value) {
      // If not found under index/system owner, the agent doesn't exist in store
      return c.json(
        {
          error: 'Not Found',
          message: 'Agent not found in store.',
        },
        404
      );
    }

    const meta = (stored.metadata || {}) as AgentArchiveMetadata;
    const contentType = meta.contentType || DEFAULT_AGENT_ARCHIVE_CONTENT_TYPE;
    const filename = meta.filename || `${agentId}.zip`;

    return new Response(stored.value as ArrayBuffer, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Content-Length': String((stored.value as ArrayBuffer).byteLength),
        'Cache-Control': 'public, max-age=300',
        ...(meta.uploadedAt && { 'X-Uploaded-At': meta.uploadedAt }),
      },
    });
  } catch (error) {
    console.error('Store agent download error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// Get agent info (full PublishableAgentInfo for display)
app.get('/agents/:agentId/info', async c => {
  try {
    const agentId = c.req.param('agentId')?.trim();
    if (!agentId) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'Agent ID is required.',
        },
        400
      );
    }

    // Try to find the agent owner
    let lookupUserId: string | null = null;

    const indexEntry = await c.env.AGENT_STORE.get<AgentIndexEntry>(
      buildAgentIndexKey(agentId),
      'json'
    );

    if (indexEntry?.userId) {
      lookupUserId = indexEntry.userId;
    } else {
      lookupUserId = SYSTEM_OWNER_ID;
    }

    // Fetch the full agent info (PublishableAgentInfo)
    const agentInfo = await c.env.AGENT_STORE.get(buildAgentInfoKey(lookupUserId, agentId), 'json');

    if (!agentInfo) {
      return c.json(
        {
          error: 'Not Found',
          message: 'Agent not found in store.',
        },
        404
      );
    }

    return c.json(agentInfo);
  } catch (error) {
    console.error('Store agent info error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// Get agent picture by ID
app.get('/agents/:agentId/picture', async c => {
  try {
    const agentId = c.req.param('agentId')?.trim();
    if (!agentId) {
      return c.json(
        {
          error: 'Bad Request',
          message: 'Agent ID is required.',
        },
        400
      );
    }

    let lookupUserId: string | null = null;
    const indexEntry = await c.env.AGENT_STORE.get<AgentIndexEntry>(
      buildAgentIndexKey(agentId),
      'json'
    );

    if (indexEntry?.userId) {
      lookupUserId = indexEntry.userId;
    } else {
      lookupUserId = SYSTEM_OWNER_ID;
    }

    const stored = await c.env.AGENT_STORE.getWithMetadata<AgentPictureMetadata>(
      buildAgentPictureKey(lookupUserId, agentId),
      'arrayBuffer'
    );

    if (!stored || !stored.value) {
      return c.json(
        {
          error: 'Not Found',
          message: 'Agent picture not found.',
        },
        404
      );
    }

    const meta = (stored.metadata || {}) as AgentPictureMetadata;
    const contentType = meta.contentType || 'image/png';

    return new Response(stored.value as ArrayBuffer, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Length': String((stored.value as ArrayBuffer).byteLength),
        'Cache-Control': 'public, max-age=300',
        ...(meta.uploadedAt && { 'X-Uploaded-At': meta.uploadedAt }),
      },
    });
  } catch (error) {
    console.error('Store agent picture error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// 404 handler for store routes
app.notFound(c => {
  return c.json(
    {
      error: 'Not Found',
      message: `Route ${c.req.method} ${c.req.path} not found on agent store.`,
    },
    404
  );
});

export default app;
