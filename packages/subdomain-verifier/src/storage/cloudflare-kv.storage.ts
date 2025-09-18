/**
 * Cloudflare KV Storage Implementation
 *
 * Uses Cloudflare Workers KV for persistent storage
 * Requires KV namespace binding in wrangler.toml
 */

import { StorageInterface } from '../core/interfaces/storage.interface';

export interface CloudflareKVConfig {
  /** KV namespace binding name (set in wrangler.toml) */
  namespace: string;
  /** Optional environment context for Workers */
  env?: any;
}

export class CloudflareKVStorage implements StorageInterface {
  private kv: KVNamespace;

  constructor(config: CloudflareKVConfig) {
    // In Cloudflare Workers, KV namespaces are available as globals
    // The namespace name should match the binding in wrangler.toml
    if (config.env && config.env[config.namespace]) {
      this.kv = config.env[config.namespace];
    } else if (typeof globalThis !== 'undefined' && (globalThis as any)[config.namespace]) {
      this.kv = (globalThis as any)[config.namespace];
    } else {
      throw new Error(`KV namespace '${config.namespace}' not found. Check wrangler.toml bindings.`);
    }
  }

  async get<T>(key: string): Promise<T | null> {
    try {
      const value = await this.kv.get(key, 'json');
      return value as T | null;
    } catch (error) {
      console.error(`[CloudflareKV] Get error for key '${key}':`, error);
      return null;
    }
  }

  async put<T>(key: string, value: T, ttl?: number): Promise<void> {
    try {
      const options: { expirationTtl?: number } = {};

      if (ttl) {
        options.expirationTtl = ttl;
      }

      await this.kv.put(key, JSON.stringify(value), options);
    } catch (error) {
      console.error(`[CloudflareKV] Put error for key '${key}':`, error);
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    try {
      await this.kv.delete(key);
    } catch (error) {
      console.error(`[CloudflareKV] Delete error for key '${key}':`, error);
      throw error;
    }
  }

  async list(prefix: string): Promise<string[]> {
    try {
      const result = await this.kv.list({ prefix });
      return result.keys.map((key: any) => key.name);
    } catch (error) {
      console.error(`[CloudflareKV] List error for prefix '${prefix}':`, error);
      return [];
    }
  }

  async health(): Promise<boolean> {
    try {
      // Try to perform a simple operation to check if KV is accessible
      await this.kv.get('__health_check__');
      return true;
    } catch (error) {
      console.error('[CloudflareKV] Health check failed:', error);
      return false;
    }
  }

  /**
   * Get KV namespace metadata
   */
  async getNamespaceInfo() {
    try {
      const result = await this.kv.list({ limit: 1 });
      return {
        available: true,
        sampleKeyCount: result.keys.length,
        cursor: result.cursor
      };
    } catch (error) {
      return {
        available: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }

  /**
   * Bulk delete keys with prefix (useful for cleanup)
   */
  async deleteByPrefix(prefix: string): Promise<number> {
    try {
      let deletedCount = 0;
      let cursor: string | undefined;

      do {
        const result = await this.kv.list({
          prefix,
          cursor,
          limit: 1000 // KV list limit
        });

        if (result.keys.length === 0) {
          break;
        }

        // Delete in batches
        const deletePromises = result.keys.map((key: any) => this.kv.delete(key.name));
        await Promise.all(deletePromises);

        deletedCount += result.keys.length;
        cursor = result.cursor;

      } while (cursor);

      console.log(`[CloudflareKV] Deleted ${deletedCount} keys with prefix '${prefix}'`);
      return deletedCount;

    } catch (error) {
      console.error(`[CloudflareKV] Bulk delete error for prefix '${prefix}':`, error);
      return 0;
    }
  }
}

/**
 * Factory function for creating CloudflareKV storage in Workers
 */
export function createCloudflareKVStorage(env: any, namespaceName: string = 'SUBDOMAIN_VERIFIER_KV'): CloudflareKVStorage {
  return new CloudflareKVStorage({
    namespace: namespaceName,
    env
  });
}