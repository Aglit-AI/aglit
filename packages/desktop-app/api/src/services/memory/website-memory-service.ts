/**
 * Website Memory Service
 *
 * CRUD operations for website-specific memories. These memories are stored globally
 * and are associated with domain names (e.g., "github.com").
 *
 * Storage path: ~/.aglit-ai/memories/website-memories.json
 */

import * as fs from 'fs';
import { promises as fsPromises } from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';

import { PathManager } from '../../utils/path-manager';
import type {
  EntityMemory,
  WebsiteMemoryUpdate,
  WebsiteMemoriesStorage,
} from '@aglit-ai/types';

const MEMORY_DIR_NAME = 'memories';
const MEMORY_FILE_NAME = 'website-memories.json';

/**
 * Extract the domain from a URL.
 * Examples:
 *   "https://github.com/user/repo" -> "github.com"
 *   "http://www.example.com:8080/path" -> "example.com"
 *   "github.com" -> "github.com"
 */
export function extractDomain(url: string): string {
  try {
    // Handle URLs without protocol
    let urlToParse = url;
    if (!url.includes('://')) {
      urlToParse = `https://${url}`;
    }

    const parsed = new URL(urlToParse);
    let hostname = parsed.hostname;

    // Remove www. prefix if present
    if (hostname.startsWith('www.')) {
      hostname = hostname.slice(4);
    }

    return hostname.toLowerCase();
  } catch {
    // If URL parsing fails, try to extract domain manually
    const match = url.match(/(?:https?:\/\/)?(?:www\.)?([^/:]+)/i);
    if (match && match[1]) {
      return match[1].toLowerCase();
    }
    return url.toLowerCase();
  }
}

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
    console.warn(`[WebsiteMemoryService] Failed to ensure directory:`, error);
  }
  return memoryDir;
}

/**
 * Get the full path to the website memories file.
 */
function getMemoryFilePath(): string {
  return path.join(getMemoryDir(), MEMORY_FILE_NAME);
}

/**
 * Load all website memories from storage.
 */
async function loadStorage(): Promise<WebsiteMemoriesStorage> {
  try {
    const filePath = getMemoryFilePath();
    if (!fs.existsSync(filePath)) {
      return {};
    }
    const raw = await fsPromises.readFile(filePath, 'utf-8');
    const data = JSON.parse(raw);
    if (typeof data === 'object' && data !== null) {
      return data as WebsiteMemoriesStorage;
    }
    return {};
  } catch (error) {
    console.warn(`[WebsiteMemoryService] Failed to load memories:`, error);
    return {};
  }
}

/**
 * Save all website memories to storage.
 */
async function saveStorage(storage: WebsiteMemoriesStorage): Promise<void> {
  const filePath = getMemoryFilePath();
  await fsPromises.writeFile(filePath, JSON.stringify(storage, null, 2), 'utf-8');
}

/**
 * Get all memories for a specific domain.
 */
export async function getWebsiteMemories(domain: string): Promise<EntityMemory[]> {
  const normalizedDomain = domain.toLowerCase();
  const storage = await loadStorage();
  return storage[normalizedDomain] || [];
}

/**
 * Get all website memories organized by domain.
 */
export async function getAllWebsiteMemories(): Promise<WebsiteMemoriesStorage> {
  return loadStorage();
}

/**
 * Create a new memory for a website domain.
 */
export async function createWebsiteMemory(
  domain: string,
  content: string
): Promise<EntityMemory> {
  const normalizedDomain = domain.toLowerCase();
  const storage = await loadStorage();
  const now = new Date().toISOString();

  const memory: EntityMemory = {
    id: randomUUID(),
    content,
    createdAt: now,
    updatedAt: now,
  };

  if (!storage[normalizedDomain]) {
    storage[normalizedDomain] = [];
  }
  storage[normalizedDomain].push(memory);

  await saveStorage(storage);
  return memory;
}

/**
 * Update an existing memory for a website domain.
 * Returns null if the memory was not found.
 */
export async function updateWebsiteMemory(
  domain: string,
  memoryId: string,
  content: string
): Promise<EntityMemory | null> {
  const normalizedDomain = domain.toLowerCase();
  const storage = await loadStorage();

  if (!storage[normalizedDomain]) {
    return null;
  }

  const memoryIndex = storage[normalizedDomain].findIndex((m) => m.id === memoryId);
  if (memoryIndex === -1) {
    return null;
  }

  const memory = storage[normalizedDomain][memoryIndex];
  memory.content = content;
  memory.updatedAt = new Date().toISOString();

  await saveStorage(storage);
  return memory;
}

/**
 * Delete a memory for a website domain.
 * Returns true if deleted, false if not found.
 */
export async function deleteWebsiteMemory(
  domain: string,
  memoryId: string
): Promise<boolean> {
  const normalizedDomain = domain.toLowerCase();
  const storage = await loadStorage();

  if (!storage[normalizedDomain]) {
    return false;
  }

  const initialLength = storage[normalizedDomain].length;
  storage[normalizedDomain] = storage[normalizedDomain].filter((m) => m.id !== memoryId);

  if (storage[normalizedDomain].length === initialLength) {
    return false;
  }

  // Clean up empty arrays
  if (storage[normalizedDomain].length === 0) {
    delete storage[normalizedDomain];
  }

  await saveStorage(storage);
  return true;
}

/**
 * Apply a batch of memory updates for multiple domains.
 * Used by the finalize tool to create/update/delete memories in one operation.
 */
export async function applyWebsiteMemoryUpdates(
  updates: WebsiteMemoryUpdate[]
): Promise<void> {
  if (!updates || updates.length === 0) {
    return;
  }

  const storage = await loadStorage();
  const now = new Date().toISOString();

  for (const update of updates) {
    const domain = update.domain.toLowerCase();
    const { memories } = update;

    if (!storage[domain]) {
      storage[domain] = [];
    }

    for (const memoryOp of memories) {
      if (memoryOp.delete && memoryOp.id) {
        // Delete operation
        storage[domain] = storage[domain].filter((m) => m.id !== memoryOp.id);
      } else if (memoryOp.id) {
        // Update operation
        const existingIndex = storage[domain].findIndex(
          (m) => m.id === memoryOp.id
        );
        if (existingIndex !== -1) {
          storage[domain][existingIndex].content = memoryOp.content;
          storage[domain][existingIndex].updatedAt = now;
        }
        // If not found, treat as create with specified ID
        else {
          storage[domain].push({
            id: memoryOp.id,
            content: memoryOp.content,
            createdAt: now,
            updatedAt: now,
          });
        }
      } else {
        // Create operation
        storage[domain].push({
          id: randomUUID(),
          content: memoryOp.content,
          createdAt: now,
          updatedAt: now,
        });
      }
    }

    // Clean up empty arrays
    if (storage[domain].length === 0) {
      delete storage[domain];
    }
  }

  await saveStorage(storage);
}

/**
 * Clear all memories for a specific domain.
 */
export async function clearWebsiteMemories(domain: string): Promise<void> {
  const normalizedDomain = domain.toLowerCase();
  const storage = await loadStorage();
  delete storage[normalizedDomain];
  await saveStorage(storage);
}

/**
 * Clear all website memories (use with caution).
 */
export async function clearAllWebsiteMemories(): Promise<void> {
  await saveStorage({});
}
