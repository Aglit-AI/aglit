import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import { promises as fsPromises } from 'fs';
import * as path from 'path';

import type { GlobalMemoryOperation, GlobalMemoryRecord } from '@aglit-ai/types';

import { PathManager } from '../../utils/path-manager';

const MEMORY_FILE_NAME = 'memories.json';
export const MEMORY_BYTE_LIMIT = 5 * 1024;
const LEGACY_GLOBAL_MEMORY_ID = 'global-memory';

export interface AgentMemoriesData {
  text: string | null;
  updatedAt: string | null;
  sizeBytes: number;
  entries: GlobalMemoryRecord[];
}

interface AgentMemoryFilePayload {
  text: string | null;
  updatedAt: string | null;
  entries: GlobalMemoryRecord[];
}

function getAgentMemoryDir(employeeId: string): string {
  const agentDir = employeeStoragePath(PathManager.getUserDataPath(), employeeId);
  try {
    if (!fs.existsSync(agentDir)) {
      fs.mkdirSync(agentDir, { recursive: true });
    }
  } catch (error) {
    console.warn(`⚠️ [AgentMemoryStorage] Failed to ensure directory for ${employeeId}:`, error);
  }
  return agentDir;
}

function getMemoryFilePath(employeeId: string): string {
  return path.join(getAgentMemoryDir(employeeId), MEMORY_FILE_NAME);
}

function toTrimmedString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseEntries(raw: unknown): GlobalMemoryRecord[] {
  if (!Array.isArray(raw)) {
    return [];
  }

  const normalized: GlobalMemoryRecord[] = [];
  const seen = new Set<string>();

  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    const record = entry as Record<string, unknown>;
    const id = toTrimmedString(record.id);
    const content = toTrimmedString(record.content);
    if (!id || !content) {
      continue;
    }
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const createdAt =
      toTrimmedString(record.createdAt) ||
      toTrimmedString(record.updatedAt) ||
      new Date().toISOString();
    const updatedAt =
      toTrimmedString(record.updatedAt) || toTrimmedString(record.createdAt) || createdAt;
    normalized.push({
      id,
      content,
      createdAt,
      updatedAt,
    });
  }

  return normalized;
}

function deriveTextFromEntries(entries: GlobalMemoryRecord[]): string | null {
  if (!Array.isArray(entries) || entries.length === 0) {
    return null;
  }
  const text = entries
    .map(entry => entry.content.trim())
    .filter(Boolean)
    .join('\n')
    .trim();
  return text.length > 0 ? text : null;
}

function toMemoryData(payload: AgentMemoryFilePayload): AgentMemoriesData {
  const text = deriveTextFromEntries(payload.entries) ?? payload.text;
  return {
    text,
    updatedAt: payload.updatedAt,
    sizeBytes: Buffer.byteLength(text ?? '', 'utf8'),
    entries: payload.entries,
  };
}

async function loadMemoryPayload(employeeId: string): Promise<AgentMemoryFilePayload | null> {
  const filePath = getMemoryFilePath(employeeId);
  if (!fs.existsSync(filePath)) {
    return null;
  }

  const raw = await fsPromises.readFile(filePath, 'utf-8');
  const data = JSON.parse(raw) as Record<string, unknown>;
  const text = toTrimmedString(data?.text) || null;
  const updatedAt = toTrimmedString(data?.updatedAt) || null;

  const entries = parseEntries(data?.entries);
  if (entries.length > 0) {
    return {
      text,
      updatedAt,
      entries,
    };
  }

  if (text) {
    const timestamp = updatedAt || new Date().toISOString();
    return {
      text,
      updatedAt: timestamp,
      entries: [
        {
          id: LEGACY_GLOBAL_MEMORY_ID,
          content: text,
          createdAt: timestamp,
          updatedAt: timestamp,
        },
      ],
    };
  }

  return {
    text: null,
    updatedAt,
    entries: [],
  };
}

async function persistMemoryPayload(
  employeeId: string,
  payload: AgentMemoryFilePayload
): Promise<void> {
  const filePath = getMemoryFilePath(employeeId);
  if (!payload.entries.length) {
    if (fs.existsSync(filePath)) {
      await fsPromises.rm(filePath, { force: true });
    }
    return;
  }

  const text = deriveTextFromEntries(payload.entries);
  const bytes = Buffer.byteLength(text ?? '', 'utf8');
  if (bytes > MEMORY_BYTE_LIMIT) {
    throw new Error(`Memories must be no more than ${MEMORY_BYTE_LIMIT} bytes`);
  }

  await fsPromises.writeFile(
    filePath,
    JSON.stringify(
      {
        text,
        updatedAt: payload.updatedAt || new Date().toISOString(),
        entries: payload.entries,
      },
      null,
      2
    ),
    'utf-8'
  );
}

export async function readAgentMemories(employeeId: string): Promise<string | null> {
  try {
    const data = await readAgentMemoriesWithMetadata(employeeId);
    return data?.text ?? null;
  } catch (error) {
    console.warn(`⚠️ [AgentMemoryStorage] Failed to read memories for ${employeeId}:`, error);
    return null;
  }
}

export async function readAgentMemoriesWithMetadata(
  employeeId: string
): Promise<AgentMemoriesData | null> {
  try {
    const payload = await loadMemoryPayload(employeeId);
    if (!payload) {
      return null;
    }
    return toMemoryData(payload);
  } catch (error) {
    console.warn(`⚠️ [AgentMemoryStorage] Failed to read memories metadata for ${employeeId}:`, error);
    return null;
  }
}

export async function readAgentMemoryEntries(employeeId: string): Promise<GlobalMemoryRecord[]> {
  const data = await readAgentMemoriesWithMetadata(employeeId);
  return data?.entries ?? [];
}

export async function writeAgentMemories(employeeId: string, text: string): Promise<void> {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > MEMORY_BYTE_LIMIT) {
    throw new Error(`Memories must be no more than ${MEMORY_BYTE_LIMIT} bytes`);
  }

  const now = new Date().toISOString();
  await persistMemoryPayload(employeeId, {
    text,
    updatedAt: now,
    entries: text.trim()
      ? [
          {
            id: LEGACY_GLOBAL_MEMORY_ID,
            content: text.trim(),
            createdAt: now,
            updatedAt: now,
          },
        ]
      : [],
  });
}

export async function applyAgentGlobalMemoryUpdates(
  employeeId: string,
  operations: GlobalMemoryOperation[]
): Promise<AgentMemoriesData> {
  const existingPayload = await loadMemoryPayload(employeeId);
  const now = new Date().toISOString();
  const entries = [...(existingPayload?.entries ?? [])];
  let changed = false;

  for (const operation of operations) {
    const id = toTrimmedString(operation.id);
    const content = toTrimmedString(operation.content) || '';
    const shouldDelete = operation.delete === true;

    if (shouldDelete) {
      if (!id) {
        continue;
      }
      const before = entries.length;
      const filtered = entries.filter(entry => entry.id !== id);
      if (filtered.length !== before) {
        entries.length = 0;
        entries.push(...filtered);
        changed = true;
      }
      continue;
    }

    if (!content) {
      continue;
    }

    if (id) {
      const index = entries.findIndex(entry => entry.id === id);
      if (index >= 0) {
        const existing = entries[index];
        if (existing.content !== content) {
          entries[index] = {
            ...existing,
            content,
            updatedAt: now,
          };
          changed = true;
        }
      } else {
        entries.push({
          id,
          content,
          createdAt: now,
          updatedAt: now,
        });
        changed = true;
      }
      continue;
    }

    entries.push({
      id: randomUUID(),
      content,
      createdAt: now,
      updatedAt: now,
    });
    changed = true;
  }

  if (!changed) {
    if (existingPayload) {
      return toMemoryData(existingPayload);
    }
    return {
      text: null,
      updatedAt: null,
      sizeBytes: 0,
      entries: [],
    };
  }

  const nextPayload: AgentMemoryFilePayload = {
    text: deriveTextFromEntries(entries),
    updatedAt: now,
    entries,
  };
  await persistMemoryPayload(employeeId, nextPayload);
  return toMemoryData(nextPayload);
}

export async function clearAgentMemories(employeeId: string): Promise<void> {
  try {
    const filePath = getMemoryFilePath(employeeId);
    if (fs.existsSync(filePath)) {
      await fsPromises.rm(filePath, { force: true });
    }
  } catch (error) {
    console.warn(`⚠️ [AgentMemoryStorage] Failed to clear memories for ${employeeId}:`, error);
  }
}
