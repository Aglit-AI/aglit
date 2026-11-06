import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
/**
 * Website Memory Service
 *
 * CRUD operations for website-specific memories. These memories are stored per-agent
 * and are associated with URL keys (domain + path, e.g., "github.com/user/repo").
 *
 * Storage path: ~/.aglit-ai/agents/{employeeId}/memories/website-memories.json
 */

import * as fs from 'fs';
import { promises as fsPromises } from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';

import { PathManager } from '../../utils/path-manager';
import type { EntityMemory, WebsiteMemoryUpdate, WebsiteMemoriesStorage } from '@aglit-ai/types';

const MEMORY_DIR_NAME = 'memories';
const MEMORY_FILE_NAME = 'website-memories.json';

/**
 * Extract the domain from a URL (without path).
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
 * Extract a URL key (domain + path) from a URL.
 * This is used to key memories by the full URL path, not just domain.
 * Examples:
 *   "https://github.com/user/repo" -> "github.com/user/repo"
 *   "http://www.example.com:8080/path/to/page" -> "example.com/path/to/page"
 *   "github.com" -> "github.com"
 *   "github.com/org/repo/issues/123" -> "github.com/org/repo/issues/123"
 */
export function extractUrlKey(url: string): string {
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

    // Combine hostname with pathname (remove trailing slash)
    let pathname = parsed.pathname;
    if (pathname === '/') {
      pathname = '';
    } else if (pathname.endsWith('/')) {
      pathname = pathname.slice(0, -1);
    }

    return `${hostname.toLowerCase()}${pathname}`;
  } catch {
    // If URL parsing fails, try to extract manually
    const match = url.match(/(?:https?:\/\/)?(?:www\.)?(.+)/i);
    if (match && match[1]) {
      let key = match[1].toLowerCase();
      // Remove trailing slash
      if (key.endsWith('/')) {
        key = key.slice(0, -1);
      }
      return key;
    }
    return url.toLowerCase();
  }
}

/**
 * Get the directory where memory files are stored for an agent.
 */
function getMemoryDir(employeeId: string): string {
  const memoryDir = employeeStoragePath(PathManager.getUserDataPath(), employeeId, MEMORY_DIR_NAME);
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
 * Get the full path to the website memories file for an agent.
 */
function getMemoryFilePath(employeeId: string): string {
  return path.join(getMemoryDir(employeeId), MEMORY_FILE_NAME);
}

/**
 * Load all website memories from storage for an agent.
 */
async function loadStorage(employeeId: string): Promise<WebsiteMemoriesStorage> {
  try {
    const filePath = getMemoryFilePath(employeeId);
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
 * Save all website memories to storage for an agent.
 */
async function saveStorage(employeeId: string, storage: WebsiteMemoriesStorage): Promise<void> {
  const filePath = getMemoryFilePath(employeeId);
  await fsPromises.writeFile(filePath, JSON.stringify(storage, null, 2), 'utf-8');
}

/**
 * Get all memories for a specific domain within an agent.
 */
export async function getWebsiteMemories(employeeId: string, domain: string): Promise<EntityMemory[]> {
  const normalizedDomain = domain.toLowerCase();
  const storage = await loadStorage(employeeId);
  return storage[normalizedDomain] || [];
}

/**
 * Get all website memories organized by domain for an agent.
 */
export async function getAllWebsiteMemories(employeeId: string): Promise<WebsiteMemoriesStorage> {
  return loadStorage(employeeId);
}

/**
 * Create a new memory for a website domain within an agent.
 */
export async function createWebsiteMemory(
  employeeId: string,
  domain: string,
  content: string
): Promise<EntityMemory> {
  const normalizedDomain = domain.toLowerCase();
  const storage = await loadStorage(employeeId);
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

  await saveStorage(employeeId, storage);
  return memory;
}

/**
 * Update an existing memory for a website domain within an agent.
 * Returns null if the memory was not found.
 */
export async function updateWebsiteMemory(
  employeeId: string,
  domain: string,
  memoryId: string,
  content: string
): Promise<EntityMemory | null> {
  const normalizedDomain = domain.toLowerCase();
  const storage = await loadStorage(employeeId);

  if (!storage[normalizedDomain]) {
    return null;
  }

  const memoryIndex = storage[normalizedDomain].findIndex(m => m.id === memoryId);
  if (memoryIndex === -1) {
    return null;
  }

  const memory = storage[normalizedDomain][memoryIndex];
  memory.content = content;
  memory.updatedAt = new Date().toISOString();

  await saveStorage(employeeId, storage);
  return memory;
}

/**
 * Delete a memory for a website domain within an agent.
 * Returns true if deleted, false if not found.
 */
export async function deleteWebsiteMemory(
  employeeId: string,
  domain: string,
  memoryId: string
): Promise<boolean> {
  const normalizedDomain = domain.toLowerCase();
  const storage = await loadStorage(employeeId);

  if (!storage[normalizedDomain]) {
    return false;
  }

  const initialLength = storage[normalizedDomain].length;
  storage[normalizedDomain] = storage[normalizedDomain].filter(m => m.id !== memoryId);

  if (storage[normalizedDomain].length === initialLength) {
    return false;
  }

  // Clean up empty arrays
  if (storage[normalizedDomain].length === 0) {
    delete storage[normalizedDomain];
  }

  await saveStorage(employeeId, storage);
  return true;
}

/**
 * Apply a batch of memory updates for multiple URL keys within an agent.
 * Used by the respond_to_user tool to create/update/delete memories in one operation.
 */
export async function applyWebsiteMemoryUpdates(
  employeeId: string,
  updates: WebsiteMemoryUpdate[]
): Promise<void> {
  if (!updates || updates.length === 0) {
    return;
  }

  const storage = await loadStorage(employeeId);
  const now = new Date().toISOString();

  for (const update of updates) {
    // Normalize the URL key (domain + path)
    const urlKey = extractUrlKey(update.urlKey);
    const { memories } = update;

    if (!storage[urlKey]) {
      storage[urlKey] = [];
    }

    for (const memoryOp of memories) {
      if (memoryOp.delete && memoryOp.id) {
        // Delete operation
        storage[urlKey] = storage[urlKey].filter(m => m.id !== memoryOp.id);
      } else if (memoryOp.id) {
        // Update operation
        const existingIndex = storage[urlKey].findIndex(m => m.id === memoryOp.id);
        if (existingIndex !== -1) {
          storage[urlKey][existingIndex].content = memoryOp.content;
          storage[urlKey][existingIndex].updatedAt = now;
        }
        // If not found, treat as create with specified ID
        else {
          storage[urlKey].push({
            id: memoryOp.id,
            content: memoryOp.content,
            createdAt: now,
            updatedAt: now,
          });
        }
      } else {
        // Create operation
        storage[urlKey].push({
          id: randomUUID(),
          content: memoryOp.content,
          createdAt: now,
          updatedAt: now,
        });
      }
    }

    // Clean up empty arrays
    if (storage[urlKey].length === 0) {
      delete storage[urlKey];
    }
  }

  await saveStorage(employeeId, storage);
}

/**
 * Clear all memories for a specific domain within an agent.
 */
export async function clearWebsiteMemories(employeeId: string, domain: string): Promise<void> {
  const normalizedDomain = domain.toLowerCase();
  const storage = await loadStorage(employeeId);
  delete storage[normalizedDomain];
  await saveStorage(employeeId, storage);
}

/**
 * Clear all website memories for an agent (use with caution).
 */
export async function clearAllWebsiteMemories(employeeId: string): Promise<void> {
  await saveStorage(employeeId, {});
}
