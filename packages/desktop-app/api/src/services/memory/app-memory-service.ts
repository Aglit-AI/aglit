/**
 * App Memory Service
 *
 * CRUD operations for app-specific memories. These memories are stored globally
 * and are associated with app bundle IDs (e.g., "com.apple.reminders").
 *
 * Storage path: ~/.aglit-ai/memories/app-memories.json
 */

import * as fs from 'fs';
import { promises as fsPromises } from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';

import { PathManager } from '../../utils/path-manager';
import type {
  EntityMemory,
  AppMemoryUpdate,
  AppMemoriesStorage,
} from '@aglit-ai/types';

const MEMORY_DIR_NAME = 'memories';
const MEMORY_FILE_NAME = 'app-memories.json';

/**
 * Get the directory where memory files are stored.
 */
function getMemoryDir(): string {
  const memoryDir = path.join(PathManager.getUserDataPath(), MEMORY_DIR_NAME);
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
 * Get the full path to the app memories file.
 */
function getMemoryFilePath(): string {
  return path.join(getMemoryDir(), MEMORY_FILE_NAME);
}

/**
 * Load all app memories from storage.
 */
async function loadStorage(): Promise<AppMemoriesStorage> {
  try {
    const filePath = getMemoryFilePath();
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
 * Save all app memories to storage.
 */
async function saveStorage(storage: AppMemoriesStorage): Promise<void> {
  const filePath = getMemoryFilePath();
  await fsPromises.writeFile(filePath, JSON.stringify(storage, null, 2), 'utf-8');
}

/**
 * Get all memories for a specific app.
 */
export async function getAppMemories(appId: string): Promise<EntityMemory[]> {
  const storage = await loadStorage();
  return storage[appId] || [];
}

/**
 * Get all app memories organized by app ID.
 */
export async function getAllAppMemories(): Promise<AppMemoriesStorage> {
  return loadStorage();
}

/**
 * Create a new memory for an app.
 */
export async function createAppMemory(
  appId: string,
  content: string
): Promise<EntityMemory> {
  const storage = await loadStorage();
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

  await saveStorage(storage);
  return memory;
}

/**
 * Update an existing memory for an app.
 * Returns null if the memory was not found.
 */
export async function updateAppMemory(
  appId: string,
  memoryId: string,
  content: string
): Promise<EntityMemory | null> {
  const storage = await loadStorage();

  if (!storage[appId]) {
    return null;
  }

  const memoryIndex = storage[appId].findIndex((m) => m.id === memoryId);
  if (memoryIndex === -1) {
    return null;
  }

  const memory = storage[appId][memoryIndex];
  memory.content = content;
  memory.updatedAt = new Date().toISOString();

  await saveStorage(storage);
  return memory;
}

/**
 * Delete a memory for an app.
 * Returns true if deleted, false if not found.
 */
export async function deleteAppMemory(
  appId: string,
  memoryId: string
): Promise<boolean> {
  const storage = await loadStorage();

  if (!storage[appId]) {
    return false;
  }

  const initialLength = storage[appId].length;
  storage[appId] = storage[appId].filter((m) => m.id !== memoryId);

  if (storage[appId].length === initialLength) {
    return false;
  }

  // Clean up empty arrays
  if (storage[appId].length === 0) {
    delete storage[appId];
  }

  await saveStorage(storage);
  return true;
}

/**
 * Apply a batch of memory updates for multiple apps.
 * Used by the finalize tool to create/update/delete memories in one operation.
 */
export async function applyAppMemoryUpdates(
  updates: AppMemoryUpdate[]
): Promise<void> {
  if (!updates || updates.length === 0) {
    return;
  }

  const storage = await loadStorage();
  const now = new Date().toISOString();

  for (const update of updates) {
    const { appId, memories } = update;

    if (!storage[appId]) {
      storage[appId] = [];
    }

    for (const memoryOp of memories) {
      if (memoryOp.delete && memoryOp.id) {
        // Delete operation
        storage[appId] = storage[appId].filter((m) => m.id !== memoryOp.id);
      } else if (memoryOp.id) {
        // Update operation
        const existingIndex = storage[appId].findIndex(
          (m) => m.id === memoryOp.id
        );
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

  await saveStorage(storage);
}

/**
 * Clear all memories for a specific app.
 */
export async function clearAppMemories(appId: string): Promise<void> {
  const storage = await loadStorage();
  delete storage[appId];
  await saveStorage(storage);
}

/**
 * Clear all app memories (use with caution).
 */
export async function clearAllAppMemories(): Promise<void> {
  await saveStorage({});
}
