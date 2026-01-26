/**
 * App Memory Service
 *
 * CRUD operations for app-specific memories. These memories are stored per-agent
 * and are associated with app bundle IDs (e.g., "com.apple.reminders").
 *
 * Storage path: ~/.aglit-ai/agents/{agentId}/memories/app-memories.json
 */

import * as fs from 'fs';
import { promises as fsPromises } from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';

import { PathManager } from '../../utils/path-manager';
import type { EntityMemory, AppMemoryUpdate, AppMemoriesStorage } from '@aglit-ai/types';

const MEMORY_DIR_NAME = 'memories';
const MEMORY_FILE_NAME = 'app-memories.json';

/**
 * Get the directory where memory files are stored for an agent.
 */
function getMemoryDir(agentId: string): string {
  const memoryDir = path.join(PathManager.getUserDataPath(), 'agents', agentId, MEMORY_DIR_NAME);
  try {
    if (!fs.existsSync(memoryDir)) {
      fs.mkdirSync(memoryDir, { recursive: true });
    }
  } catch (error) {
    console.warn(`[AppMemoryService] Failed to ensure directory:`, error);
  }
  return memoryDir;
}

/**
 * Get the full path to the app memories file for an agent.
 */
function getMemoryFilePath(agentId: string): string {
  return path.join(getMemoryDir(agentId), MEMORY_FILE_NAME);
}

/**
 * Load all app memories from storage for an agent.
 */
async function loadStorage(agentId: string): Promise<AppMemoriesStorage> {
  try {
    const filePath = getMemoryFilePath(agentId);
    if (!fs.existsSync(filePath)) {
      return {};
    }
    const raw = await fsPromises.readFile(filePath, 'utf-8');
    const data = JSON.parse(raw);
    if (typeof data === 'object' && data !== null) {
      return data as AppMemoriesStorage;
    }
    return {};
  } catch (error) {
    console.warn(`[AppMemoryService] Failed to load memories:`, error);
    return {};
  }
}

/**
 * Save all app memories to storage for an agent.
 */
async function saveStorage(agentId: string, storage: AppMemoriesStorage): Promise<void> {
  const filePath = getMemoryFilePath(agentId);
  await fsPromises.writeFile(filePath, JSON.stringify(storage, null, 2), 'utf-8');
}

/**
 * Get all memories for a specific app within an agent.
 */
export async function getAppMemories(agentId: string, appId: string): Promise<EntityMemory[]> {
  const storage = await loadStorage(agentId);
  return storage[appId] || [];
}

/**
 * Get all app memories organized by app ID for an agent.
 */
export async function getAllAppMemories(agentId: string): Promise<AppMemoriesStorage> {
  return loadStorage(agentId);
}

/**
 * Create a new memory for an app within an agent.
 */
export async function createAppMemory(
  agentId: string,
  appId: string,
  content: string
): Promise<EntityMemory> {
  const storage = await loadStorage(agentId);
  const now = new Date().toISOString();

  const memory: EntityMemory = {
    id: randomUUID(),
    content,
    createdAt: now,
    updatedAt: now,
  };

  if (!storage[appId]) {
    storage[appId] = [];
  }
  storage[appId].push(memory);

  await saveStorage(agentId, storage);
  return memory;
}

/**
 * Update an existing memory for an app within an agent.
 * Returns null if the memory was not found.
 */
export async function updateAppMemory(
  agentId: string,
  appId: string,
  memoryId: string,
  content: string
): Promise<EntityMemory | null> {
  const storage = await loadStorage(agentId);

  if (!storage[appId]) {
    return null;
  }

  const memoryIndex = storage[appId].findIndex(m => m.id === memoryId);
  if (memoryIndex === -1) {
    return null;
  }

  const memory = storage[appId][memoryIndex];
  memory.content = content;
  memory.updatedAt = new Date().toISOString();

  await saveStorage(agentId, storage);
  return memory;
}

/**
 * Delete a memory for an app within an agent.
 * Returns true if deleted, false if not found.
 */
export async function deleteAppMemory(
  agentId: string,
  appId: string,
  memoryId: string
): Promise<boolean> {
  const storage = await loadStorage(agentId);

  if (!storage[appId]) {
    return false;
  }

  const initialLength = storage[appId].length;
  storage[appId] = storage[appId].filter(m => m.id !== memoryId);

  if (storage[appId].length === initialLength) {
    return false;
  }

  // Clean up empty arrays
  if (storage[appId].length === 0) {
    delete storage[appId];
  }

  await saveStorage(agentId, storage);
  return true;
}

/**
 * Apply a batch of memory updates for multiple apps within an agent.
 * Used by the respond_to_user tool to create/update/delete memories in one operation.
 */
export async function applyAppMemoryUpdates(
  agentId: string,
  updates: AppMemoryUpdate[]
): Promise<void> {
  if (!updates || updates.length === 0) {
    return;
  }

  const storage = await loadStorage(agentId);
  const now = new Date().toISOString();

  for (const update of updates) {
    const { appId, memories } = update;

    if (!storage[appId]) {
      storage[appId] = [];
    }

    for (const memoryOp of memories) {
      if (memoryOp.delete && memoryOp.id) {
        // Delete operation
        storage[appId] = storage[appId].filter(m => m.id !== memoryOp.id);
      } else if (memoryOp.id) {
        // Update operation
        const existingIndex = storage[appId].findIndex(m => m.id === memoryOp.id);
        if (existingIndex !== -1) {
          storage[appId][existingIndex].content = memoryOp.content;
          storage[appId][existingIndex].updatedAt = now;
        }
        // If not found, treat as create with specified ID
        else {
          storage[appId].push({
            id: memoryOp.id,
            content: memoryOp.content,
            createdAt: now,
            updatedAt: now,
          });
        }
      } else {
        // Create operation
        storage[appId].push({
          id: randomUUID(),
          content: memoryOp.content,
          createdAt: now,
          updatedAt: now,
        });
      }
    }

    // Clean up empty arrays
    if (storage[appId].length === 0) {
      delete storage[appId];
    }
  }

  await saveStorage(agentId, storage);
}

/**
 * Clear all memories for a specific app within an agent.
 */
export async function clearAppMemories(agentId: string, appId: string): Promise<void> {
  const storage = await loadStorage(agentId);
  delete storage[appId];
  await saveStorage(agentId, storage);
}

/**
 * Clear all app memories for an agent (use with caution).
 */
export async function clearAllAppMemories(agentId: string): Promise<void> {
  await saveStorage(agentId, {});
}
