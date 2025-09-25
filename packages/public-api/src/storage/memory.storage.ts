/**
 * Memory Storage Implementation
 *
 * In-memory storage for development and testing
 * Data is lost when process restarts
 */

import { StorageInterface } from '../core/interfaces/storage.interface';

interface MemoryItem<T> {
  value: T;
  expiresAt?: number;
}

export class MemoryStorage implements StorageInterface {
  private data: Map<string, MemoryItem<any>> = new Map();
  private cleanupInterval: NodeJS.Timeout;

  constructor() {
    // Cleanup expired items every minute
    this.cleanupInterval = setInterval(() => {
      this.cleanup();
    }, 60 * 1000);
  }

  async get<T>(key: string): Promise<T | null> {
    const item = this.data.get(key);

    if (!item) {
      return null;
    }

    // Check if expired
    if (item.expiresAt && Date.now() > item.expiresAt) {
      this.data.delete(key);
      return null;
    }

    return item.value as T;
  }

  async put<T>(key: string, value: T, ttl?: number): Promise<void> {
    const item: MemoryItem<T> = {
      value,
      expiresAt: ttl ? Date.now() + (ttl * 1000) : undefined
    };

    this.data.set(key, item);
  }

  async delete(key: string): Promise<void> {
    this.data.delete(key);
  }

  async list(prefix: string): Promise<string[]> {
    const keys: string[] = [];

    for (const [key, item] of this.data.entries()) {
      // Check if expired
      if (item.expiresAt && Date.now() > item.expiresAt) {
        this.data.delete(key);
        continue;
      }

      if (key.startsWith(prefix)) {
        keys.push(key);
      }
    }

    return keys;
  }

  async health(): Promise<boolean> {
    return true; // Memory storage is always available
  }

  /**
   * Get storage statistics
   */
  getStats() {
    return {
      totalItems: this.data.size,
      memoryUsage: process.memoryUsage()
    };
  }

  /**
   * Clear all data (useful for testing)
   */
  clear(): void {
    this.data.clear();
  }

  /**
   * Clean up expired items
   */
  private cleanup(): void {
    const now = Date.now();
    const expiredKeys: string[] = [];

    for (const [key, item] of this.data.entries()) {
      if (item.expiresAt && now > item.expiresAt) {
        expiredKeys.push(key);
      }
    }

    for (const key of expiredKeys) {
      this.data.delete(key);
    }

    if (expiredKeys.length > 0) {
      console.log(`[MemoryStorage] Cleaned up ${expiredKeys.length} expired items`);
    }
  }

  /**
   * Cleanup resources
   */
  destroy(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
    }
    this.data.clear();
  }
}