import type { AgentConfig } from '@aglit-ai/types';

import type { FileStorageManager } from '../core/file-storage-manager';

const PACKAGE_TRACKING_DATABASE = 'package-resources';
const REFERENCE_AGENT_OVERRIDES_KEY_PREFIX = 'reference-agent-overrides:';

export interface ReferenceAgentOverrideRecord {
  agentId: string;
  systemPromptAppend: string;
  updatedAt: string;
  updatedBy?: string;
}

interface StoredReferenceAgentOverridesRecord {
  referenceId: string;
  overrides: ReferenceAgentOverrideRecord[];
  updatedAt: string;
}

const buildOverridesStorageKey = (referenceId: string): string =>
  `${REFERENCE_AGENT_OVERRIDES_KEY_PREFIX}${referenceId}`;

const normalizeAgentId = (value: string | undefined): string => (value ?? '').trim();

const normalizePromptAppend = (value: string | undefined): string => (value ?? '').trim();

const normalizeOverrideRecord = (
  value: unknown,
  fallbackTimestamp: string
): ReferenceAgentOverrideRecord | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const agentId = normalizeAgentId(typeof record.agentId === 'string' ? record.agentId : undefined);
  const systemPromptAppend = normalizePromptAppend(
    typeof record.systemPromptAppend === 'string' ? record.systemPromptAppend : undefined
  );
  if (!agentId || !systemPromptAppend) {
    return null;
  }
  const updatedAt =
    typeof record.updatedAt === 'string' && record.updatedAt.trim().length > 0
      ? record.updatedAt.trim()
      : fallbackTimestamp;
  const updatedBy =
    typeof record.updatedBy === 'string' && record.updatedBy.trim().length > 0
      ? record.updatedBy.trim()
      : undefined;
  return {
    agentId,
    systemPromptAppend,
    updatedAt,
    ...(updatedBy ? { updatedBy } : {}),
  };
};

const sortOverrides = (overrides: ReferenceAgentOverrideRecord[]): ReferenceAgentOverrideRecord[] =>
  [...overrides].sort((left, right) => {
    const leftScore = Number.isFinite(Date.parse(left.updatedAt)) ? Date.parse(left.updatedAt) : 0;
    const rightScore = Number.isFinite(Date.parse(right.updatedAt))
      ? Date.parse(right.updatedAt)
      : 0;
    if (leftScore !== rightScore) {
      return rightScore - leftScore;
    }
    return left.agentId.localeCompare(right.agentId);
  });

async function readStoredOverrides(
  storageManager: FileStorageManager,
  referenceId: string
): Promise<StoredReferenceAgentOverridesRecord> {
  const normalizedReferenceId = referenceId.trim();
  if (!normalizedReferenceId) {
    return {
      referenceId: '',
      overrides: [],
      updatedAt: new Date(0).toISOString(),
    };
  }

  const key = buildOverridesStorageKey(normalizedReferenceId);
  const raw = await storageManager.get<StoredReferenceAgentOverridesRecord>(
    PACKAGE_TRACKING_DATABASE,
    key
  );
  const fallbackTimestamp = new Date().toISOString();
  const overrides = Array.isArray(raw?.overrides)
    ? raw.overrides
        .map(entry => normalizeOverrideRecord(entry, fallbackTimestamp))
        .filter((entry): entry is ReferenceAgentOverrideRecord => entry !== null)
    : [];

  return {
    referenceId: normalizedReferenceId,
    overrides: sortOverrides(overrides),
    updatedAt:
      typeof raw?.updatedAt === 'string' && raw.updatedAt.trim().length > 0
        ? raw.updatedAt.trim()
        : fallbackTimestamp,
  };
}

async function writeStoredOverrides(
  storageManager: FileStorageManager,
  referenceId: string,
  overrides: ReferenceAgentOverrideRecord[]
): Promise<ReferenceAgentOverrideRecord[]> {
  const normalizedReferenceId = referenceId.trim();
  if (!normalizedReferenceId) {
    return [];
  }
  const key = buildOverridesStorageKey(normalizedReferenceId);
  const normalizedOverrides = sortOverrides(overrides);
  if (normalizedOverrides.length === 0) {
    await storageManager.delete(PACKAGE_TRACKING_DATABASE, key);
    return [];
  }

  const timestamp = new Date().toISOString();
  const payload: StoredReferenceAgentOverridesRecord = {
    referenceId: normalizedReferenceId,
    overrides: normalizedOverrides,
    updatedAt: timestamp,
  };
  await storageManager.put(PACKAGE_TRACKING_DATABASE, key, payload);
  return normalizedOverrides;
}

export async function listReferenceAgentOverrides(
  storageManager: FileStorageManager,
  referenceId: string
): Promise<ReferenceAgentOverrideRecord[]> {
  const stored = await readStoredOverrides(storageManager, referenceId);
  return stored.overrides;
}

export async function getReferenceAgentOverrideForAgent(
  storageManager: FileStorageManager,
  referenceId: string,
  agentId: string
): Promise<ReferenceAgentOverrideRecord | null> {
  const normalizedAgentId = normalizeAgentId(agentId);
  if (!referenceId.trim() || !normalizedAgentId) {
    return null;
  }
  const overrides = await listReferenceAgentOverrides(storageManager, referenceId);
  return overrides.find(entry => entry.agentId === normalizedAgentId) ?? null;
}

export async function upsertReferenceAgentOverride(
  storageManager: FileStorageManager,
  params: {
    referenceId: string;
    agentId: string;
    systemPromptAppend: string;
    updatedBy?: string;
  }
): Promise<ReferenceAgentOverrideRecord[]> {
  const normalizedReferenceId = params.referenceId.trim();
  const normalizedAgentId = normalizeAgentId(params.agentId);
  const normalizedPromptAppend = normalizePromptAppend(params.systemPromptAppend);
  if (!normalizedReferenceId || !normalizedAgentId) {
    throw new Error('referenceId and agentId are required.');
  }
  if (!normalizedPromptAppend) {
    throw new Error('systemPromptAppend is required.');
  }

  const now = new Date().toISOString();
  const updatedBy =
    typeof params.updatedBy === 'string' && params.updatedBy.trim().length > 0
      ? params.updatedBy.trim()
      : undefined;

  const current = await readStoredOverrides(storageManager, normalizedReferenceId);
  const next = current.overrides.filter(entry => entry.agentId !== normalizedAgentId);
  next.push({
    agentId: normalizedAgentId,
    systemPromptAppend: normalizedPromptAppend,
    updatedAt: now,
    ...(updatedBy ? { updatedBy } : {}),
  });
  return writeStoredOverrides(storageManager, normalizedReferenceId, next);
}

export async function deleteReferenceAgentOverride(
  storageManager: FileStorageManager,
  referenceId: string,
  agentId: string
): Promise<{ removed: boolean; overrides: ReferenceAgentOverrideRecord[] }> {
  const normalizedReferenceId = referenceId.trim();
  const normalizedAgentId = normalizeAgentId(agentId);
  if (!normalizedReferenceId || !normalizedAgentId) {
    return { removed: false, overrides: [] };
  }

  const current = await readStoredOverrides(storageManager, normalizedReferenceId);
  const remaining = current.overrides.filter(entry => entry.agentId !== normalizedAgentId);
  const removed = remaining.length !== current.overrides.length;
  const overrides = await writeStoredOverrides(storageManager, normalizedReferenceId, remaining);
  return { removed, overrides };
}

export function applyReferenceAgentOverride(
  agentConfig: AgentConfig,
  override: ReferenceAgentOverrideRecord
): AgentConfig {
  const appendText = normalizePromptAppend(override.systemPromptAppend);
  if (!appendText) {
    return agentConfig;
  }
  const currentPrompt =
    typeof agentConfig.systemPrompt === 'string' ? agentConfig.systemPrompt.trimEnd() : '';
  const nextPrompt = currentPrompt.length > 0 ? `${currentPrompt}\n\n${appendText}` : appendText;

  return {
    ...agentConfig,
    systemPrompt: nextPrompt,
  };
}
