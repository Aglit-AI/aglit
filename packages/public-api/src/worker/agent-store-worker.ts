/**
 * Agent Store Worker - Handles store.aglit.ai requests
 *
 * Provides public access to published agents via simple /agents/{agentId} URLs.
 * Looks up agents in the following order:
 * 1. System-owned agents (SYSTEM_OWNER_ID)
 * 2. Agent index lookup (for user-published agents)
 */

import { unzipSync, zipSync } from 'fflate';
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
const AGENT_SCENARIOS_PREFIX = 'agent-scenarios:';
const AGENT_SCENARIOS_ZIP_PREFIX = 'agent-scenarios-zip:';
const AGENT_EVALS_DAILY_PREFIX = 'agent-evals-daily:';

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

const extractScenarioArtifacts = (
  archiveBuffer: ArrayBuffer
): { manifest: any[]; zipBuffer: ArrayBuffer } | null => {
  try {
    const files = unzipSync(new Uint8Array(archiveBuffer));
    const manifestEntry = files['defaults/scenarios/manifest.json'];
    const manifest: any[] = manifestEntry
      ? JSON.parse(new TextDecoder().decode(manifestEntry))
      : [];

    const scenarioEntries: Record<string, Uint8Array> = {};
    for (const [name, data] of Object.entries(files)) {
      if (name.startsWith('defaults/scenarios/')) {
        scenarioEntries[name] = data;
      }
    }

    if (Object.keys(scenarioEntries).length === 0) {
      return null;
    }

    const zipped = zipSync(scenarioEntries);
    return {
      manifest: Array.isArray(manifest) ? manifest : [],
      zipBuffer: zipped.buffer,
    };
  } catch (error) {
    console.warn('⚠️ [AgentStore] Failed to extract scenarios:', error);
    return null;
  }
};

const clampInt = (value: unknown, min: number, max: number): number => {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    return min;
  }
  return Math.min(Math.max(Math.floor(value), min), max);
};

const normalizeDailyEvaluation = (agentId: string, record: any): any | null => {
  if (!record || typeof record !== 'object') return null;
  const date = typeof record.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(record.date) ? record.date : null;
  const agentVersion =
    typeof record.agentVersion === 'string' && record.agentVersion.length <= 64
      ? record.agentVersion
      : null;
  const source = record.source === 'desktop' ? 'desktop' : 'desktop';
  if (!date || !agentVersion) return null;

  const safe: any = {
    date,
    agentId,
    agentVersion,
    desktopBuild:
      typeof record.desktopBuild === 'string' && record.desktopBuild.length <= 32
        ? record.desktopBuild
        : undefined,
    source,
    anonymized: true,
    sessions: clampInt(record.sessions, 0, 1_000_000),
    conversations: clampInt(record.conversations, 0, 1_000_000),
    messages: clampInt(record.messages, 0, 5_000_000),
    toolRuns: clampInt(record.toolRuns, 0, 5_000_000),
    successCount: clampInt(record.successCount, 0, 5_000_000),
    failureCount: clampInt(record.failureCount, 0, 5_000_000),
    resolutionRate:
      typeof record.resolutionRate === 'number' && record.resolutionRate >= 0 && record.resolutionRate <= 1
        ? record.resolutionRate
        : undefined,
    escalationCount: clampInt(record.escalationCount, 0, 1_000_000),
  };

  const ratings = record.ratings;
  if (ratings && typeof ratings === 'object') {
    const normalized: Record<string, number> = {};
    ['1', '2', '3', '4', '5'].forEach(key => {
      if (key in ratings) {
        normalized[key] = clampInt(ratings[key], 0, 1_000_000);
      }
    });
    if (Object.keys(normalized).length > 0) {
      safe.ratings = normalized;
    }
  }

  const latency = record.latencyMs;
  if (latency && typeof latency === 'object') {
    const normalized: Record<string, number> = {};
    ['p50E2E', 'p95E2E', 'p50FirstToken', 'p95FirstToken'].forEach(key => {
      if (key in latency) {
        normalized[key] = clampInt(latency[key], 0, 600_000);
      }
    });
    if (Object.keys(normalized).length > 0) {
      safe.latencyMs = normalized;
    }
  }

  const toolStats = Array.isArray(record.toolStats) ? record.toolStats : [];
  const normalizedToolStats = toolStats
    .map((entry: any) => {
      const toolId =
        typeof entry?.toolId === 'string' && entry.toolId.length <= 64 ? entry.toolId : null;
      if (!toolId) return null;
      return {
        toolId,
        success: clampInt(entry.success, 0, 1_000_000),
        failure: clampInt(entry.failure, 0, 1_000_000),
      };
    })
    .filter(Boolean);
  if (normalizedToolStats.length > 0) {
    safe.toolStats = normalizedToolStats;
  }

  const scenarioStats = Array.isArray(record.scenarioStats) ? record.scenarioStats : [];
  const normalizedScenarioStats = scenarioStats
    .map((entry: any) => {
      const scenarioId =
        typeof entry?.scenarioId === 'string' && entry.scenarioId.length <= 64
          ? entry.scenarioId
          : null;
      if (!scenarioId) return null;
      return {
        scenarioId,
        runs: clampInt(entry.runs, 0, 1_000_000),
        success: clampInt(entry.success, 0, 1_000_000),
        failure: clampInt(entry.failure, 0, 1_000_000),
      };
    })
    .filter(Boolean);
  if (normalizedScenarioStats.length > 0) {
    safe.scenarioStats = normalizedScenarioStats;
  }

  return safe;
};


const buildAgentArchiveKey = (userId: string, agentId: string): string =>
  `${AGENT_ARCHIVE_PREFIX}${userId}:${agentId}`;

const buildAgentInfoKey = (userId: string, agentId: string): string =>
  `${AGENT_INFO_PREFIX}${userId}:${agentId}`;

const buildAgentIndexKey = (agentId: string): string => `${AGENT_INDEX_PREFIX}${agentId}`;

const buildAgentPictureKey = (userId: string, agentId: string): string =>
  `${AGENT_PICTURE_PREFIX}${userId}:${agentId}`;

const buildAgentScenariosKey = (userId: string, agentId: string): string =>
  `${AGENT_SCENARIOS_PREFIX}${userId}:${agentId}`;

const buildAgentScenariosZipKey = (userId: string, agentId: string): string =>
  `${AGENT_SCENARIOS_ZIP_PREFIX}${userId}:${agentId}`;

const buildAgentEvaluationsKey = (agentId: string): string => `${AGENT_EVALS_DAILY_PREFIX}${agentId}`;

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

// Get agent scenarios manifest (public)
app.get('/agents/:agentId/scenarios', async c => {
  try {
    const agentId = c.req.param('agentId')?.trim();
    if (!agentId) {
      return c.json({ error: 'Bad Request', message: 'Agent ID is required.' }, 400);
    }

    // Determine owner (user or system)
    let lookupUserId: string | null = null;
    const indexEntry = await c.env.AGENT_STORE.get<AgentIndexEntry>(
      buildAgentIndexKey(agentId),
      'json'
    );
    lookupUserId = indexEntry?.userId || SYSTEM_OWNER_ID;

    let manifest: any[] | null = null;
    if (lookupUserId) {
      manifest = await c.env.AGENT_STORE.get<any[]>(
        buildAgentScenariosKey(lookupUserId, agentId),
        'json'
      );
    }

    if (!manifest) {
      // Fallback: derive from archive
      const archive = await c.env.AGENT_STORE.get(
        buildAgentArchiveKey(lookupUserId || SYSTEM_OWNER_ID, agentId),
        'arrayBuffer'
      );
      if (archive) {
        const artifacts = extractScenarioArtifacts(archive);
        manifest = artifacts?.manifest ?? null;
      }
    }

    if (!manifest) {
      return c.json([], 200);
    }

    return c.json(manifest, 200);
  } catch (error) {
    console.error('Store agent scenarios error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// Download agent scenarios zip (public)
app.get('/agents/:agentId/scenarios.zip', async c => {
  try {
    const agentId = c.req.param('agentId')?.trim();
    if (!agentId) {
      return c.json({ error: 'Bad Request', message: 'Agent ID is required.' }, 400);
    }

    let lookupUserId: string | null = null;
    const indexEntry = await c.env.AGENT_STORE.get<AgentIndexEntry>(
      buildAgentIndexKey(agentId),
      'json'
    );
    lookupUserId = indexEntry?.userId || SYSTEM_OWNER_ID;

    let scenarioZip: ArrayBuffer | null = null;
    if (lookupUserId) {
      scenarioZip = await c.env.AGENT_STORE.get(
        buildAgentScenariosZipKey(lookupUserId, agentId),
        'arrayBuffer'
      );
    }

    if (!scenarioZip) {
      const archive = await c.env.AGENT_STORE.get(
        buildAgentArchiveKey(lookupUserId || SYSTEM_OWNER_ID, agentId),
        'arrayBuffer'
      );
      if (archive) {
        const artifacts = extractScenarioArtifacts(archive);
        scenarioZip = artifacts?.zipBuffer ?? null;
      }
    }

    if (!scenarioZip) {
      return c.json(
        {
          error: 'Not Found',
          message: 'No scenarios found for this agent.',
        },
        404
      );
    }

    return new Response(scenarioZip, {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${agentId}-scenarios.zip"`,
        'Cache-Control': 'public, max-age=300',
      },
    });
  } catch (error) {
    console.error('Store agent scenarios zip error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// Submit daily evaluation aggregates (public)
app.post('/agents/:agentId/evaluations/daily', async c => {
  try {
    const agentId = c.req.param('agentId')?.trim();
    if (!agentId) {
      return c.json({ error: 'Bad Request', message: 'Agent ID is required.' }, 400);
    }

    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Bad Request', message: 'Invalid JSON body.' }, 400);
    }

    const evaluations = Array.isArray(body?.evaluations) ? body.evaluations : null;
    if (!evaluations) {
      return c.json({ error: 'Bad Request', message: 'evaluations array is required.' }, 400);
    }

    const normalized = evaluations
      .map(entry => normalizeDailyEvaluation(agentId, entry))
      .filter(Boolean) as any[];

    if (normalized.length === 0) {
      return c.json({ error: 'Bad Request', message: 'No valid evaluations provided.' }, 400);
    }

    const existing =
      (await c.env.AGENT_STORE.get(buildAgentEvaluationsKey(agentId), 'json')) || [];
    const mergedMap = new Map<string, any>();
    for (const entry of existing as any[]) {
      if (entry?.date && entry?.agentVersion) {
        const key = `${entry.date}:${entry.agentVersion}:${entry.source || 'desktop'}`;
        mergedMap.set(key, entry);
      }
    }
    for (const entry of normalized) {
      const key = `${entry.date}:${entry.agentVersion}:${entry.source || 'desktop'}`;
      mergedMap.set(key, entry);
    }

    const merged = Array.from(mergedMap.values()).sort((a, b) =>
      a.date === b.date ? 0 : a.date < b.date ? -1 : 1
    );
    await c.env.AGENT_STORE.put(buildAgentEvaluationsKey(agentId), JSON.stringify(merged));

    return c.json({ success: true, stored: merged.length });
  } catch (error) {
    console.error('Store agent evaluations error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// Get daily evaluation aggregates (public)
app.get('/agents/:agentId/evaluations/daily', async c => {
  try {
    const agentId = c.req.param('agentId')?.trim();
    if (!agentId) {
      return c.json({ error: 'Bad Request', message: 'Agent ID is required.' }, 400);
    }

    const since = c.req.query('since');
    const until = c.req.query('until');
    const data =
      ((await c.env.AGENT_STORE.get(buildAgentEvaluationsKey(agentId), 'json')) as any[]) || [];

    const filtered = data.filter(entry => {
      if (!entry?.date) return false;
      if (since && entry.date < since) return false;
      if (until && entry.date > until) return false;
      return true;
    });

    return c.json(filtered, 200);
  } catch (error) {
    console.error('Store agent evaluations fetch error:', error);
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
