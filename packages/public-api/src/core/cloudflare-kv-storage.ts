import { StorageInterface, CloudflareKVConfig } from '@aglit-ai/types';
import type { KVNamespace } from '@cloudflare/workers-types';

/**
 * Cloudflare KV Storage Implementation for Workers
 *
 * This is a worker-compatible version that uses the KV namespace directly
 * instead of making HTTP API calls
 */
export class CloudflareKVStorage implements StorageInterface {
  private kv: KVNamespace;
  private namespace: string;

  constructor(config: CloudflareKVConfig & { kv: KVNamespace }) {
    this.kv = config.kv;
    this.namespace = config.namespace;
  }

  private makeKey(database: string, key: string): string {
    // For Cloudflare KV, we don't need to prefix with database name
    // The database concept is handled by using different KV namespaces
    return key;
  }

  async get<T>(database: string, key: string): Promise<T | null> {
    try {
      const kvKey = this.makeKey(database, key);
      const value = await this.kv.get(kvKey, 'json');
      return value as T | null;
    } catch (error) {
      console.error(`🗄️ [CloudflareKVStorage] Failed to get ${database}.${key}:`, error);
      return null;
    }
  }

  async put<T>(database: string, key: string, value: T, ttl?: number): Promise<void> {
    try {
      const kvKey = this.makeKey(database, key);
      const options: { expirationTtl?: number } = {};
      if (ttl) {
        options.expirationTtl = ttl;
      }

      await this.kv.put(kvKey, JSON.stringify(value), options);
      console.log(`🗄️ [CloudflareKVStorage] Saved ${kvKey}${ttl ? ` (TTL: ${ttl}s)` : ''}`);
    } catch (error) {
      console.error(`🗄️ [CloudflareKVStorage] Failed to put ${database}.${key}:`, error);
      throw error;
    }
  }

  async delete(database: string, key: string): Promise<void> {
    try {
      const kvKey = this.makeKey(database, key);
      await this.kv.delete(kvKey);
      console.log(`🗄️ [CloudflareKVStorage] Deleted ${kvKey}`);
    } catch (error) {
      console.error(`🗄️ [CloudflareKVStorage] Failed to delete ${database}.${key}:`, error);
      throw error;
    }
  }

  async list(database: string, prefix?: string): Promise<string[]> {
    try {
      // Since we don't prefix with database name, just use the prefix directly
      const searchPrefix = prefix || '';
      const { keys } = await this.kv.list({ prefix: searchPrefix });

      return keys.map(key => key.name);
    } catch (error) {
      console.error(
        `🗄️ [CloudflareKVStorage] Failed to list keys for ${database} with prefix: ${prefix}`,
        error
      );
      return [];
    }
  }

  async health(): Promise<boolean> {
    try {
      // Simple health check by attempting to list keys
      await this.kv.list({ limit: 1 });
      return true;
    } catch (error) {
      console.error(`🗄️ [CloudflareKVStorage] Health check failed:`, error);
      return false;
    }
  }
}
