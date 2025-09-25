import { getFetch } from '../../utils/fetch';
import { StorageInterface, CloudflareKVConfig } from './storage-interface';

/**
 * Cloudflare KV Storage Implementation
 *
 * Provides storage using Cloudflare KV for production subdomain verification
 * Database parameter is used as a key prefix for logical separation
 */
export class CloudflareKVStorage implements StorageInterface {
  private fetchPromise = getFetch();

  constructor(private config: CloudflareKVConfig) {}

  private makeKey(database: string, key: string): string {
    return `${database}:${key}`;
  }

  async get<T>(database: string, key: string): Promise<T | null> {
    try {
      const fetch = await this.fetchPromise;
      const kvKey = this.makeKey(database, key);
      const url = `https://api.cloudflare.com/client/v4/accounts/${this.config.accountId}/storage/kv/namespaces/${this.config.namespace}/values/${encodeURIComponent(kvKey)}`;

      const response = await fetch(url, {
        headers: {
          'Authorization': `Bearer ${this.config.apiToken}`,
          'Content-Type': 'application/json'
        }
      });

      if (response.status === 404) {
        return null;
      }

      if (!response.ok) {
        throw new Error(`Cloudflare KV GET failed: ${response.status} ${response.statusText}`);
      }

      const text = await response.text();
      try {
        return JSON.parse(text) as T;
      } catch {
        // Return as string if not JSON
        return text as T;
      }
    } catch (error) {
      console.error(`🗄️ [CloudflareKVStorage] Failed to get ${database}.${key}:`, error);
      return null;
    }
  }

  async put<T>(database: string, key: string, value: T, ttl?: number): Promise<void> {
    try {
      const fetch = await this.fetchPromise;
      const kvKey = this.makeKey(database, key);
      const url = `https://api.cloudflare.com/client/v4/accounts/${this.config.accountId}/storage/kv/namespaces/${this.config.namespace}/values/${encodeURIComponent(kvKey)}`;

      const body = typeof value === 'string' ? value : JSON.stringify(value);
      const params = new URLSearchParams();
      if (ttl) {
        params.set('expiration_ttl', ttl.toString());
      }

      const finalUrl = params.toString() ? `${url}?${params}` : url;

      const response = await fetch(finalUrl, {
        method: 'PUT',
        headers: {
          'Authorization': `Bearer ${this.config.apiToken}`,
          'Content-Type': 'text/plain'
        },
        body
      });

      if (!response.ok) {
        throw new Error(`Cloudflare KV PUT failed: ${response.status} ${response.statusText}`);
      }

      console.log(`🗄️ [CloudflareKVStorage] Saved ${database}.${key}${ttl ? ` (TTL: ${ttl}s)` : ''}`);
    } catch (error) {
      console.error(`🗄️ [CloudflareKVStorage] Failed to put ${database}.${key}:`, error);
      throw error;
    }
  }

  async delete(database: string, key: string): Promise<void> {
    try {
      const fetch = await this.fetchPromise;
      const kvKey = this.makeKey(database, key);
      const url = `https://api.cloudflare.com/client/v4/accounts/${this.config.accountId}/storage/kv/namespaces/${this.config.namespace}/values/${encodeURIComponent(kvKey)}`;

      const response = await fetch(url, {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${this.config.apiToken}`
        }
      });

      if (!response.ok && response.status !== 404) {
        throw new Error(`Cloudflare KV DELETE failed: ${response.status} ${response.statusText}`);
      }

      console.log(`🗄️ [CloudflareKVStorage] Deleted ${database}.${key}`);
    } catch (error) {
      console.error(`🗄️ [CloudflareKVStorage] Failed to delete ${database}.${key}:`, error);
      throw error;
    }
  }

  async list(database: string, prefix?: string): Promise<string[]> {
    try {
      const fetch = await this.fetchPromise;
      const params = new URLSearchParams();
      const searchPrefix = prefix ? `${database}:${prefix}` : `${database}:`;
      params.set('prefix', searchPrefix);

      const url = `https://api.cloudflare.com/client/v4/accounts/${this.config.accountId}/storage/kv/namespaces/${this.config.namespace}/keys?${params}`;

      const response = await fetch(url, {
        headers: {
          'Authorization': `Bearer ${this.config.apiToken}`
        }
      });

      if (!response.ok) {
        throw new Error(`Cloudflare KV LIST failed: ${response.status} ${response.statusText}`);
      }

      const data = await response.json();
      const keys = data.result?.map((item: any) => item.name) || [];

      // Remove the database prefix from returned keys
      return keys
        .filter((key: string) => key.startsWith(`${database}:`))
        .map((key: string) => key.substring(`${database}:`.length));
    } catch (error) {
      console.error(`🗄️ [CloudflareKVStorage] Failed to list keys for ${database} with prefix: ${prefix}`, error);
      return [];
    }
  }

  async health(): Promise<boolean> {
    try {
      const fetch = await this.fetchPromise;
      const url = `https://api.cloudflare.com/client/v4/accounts/${this.config.accountId}/storage/kv/namespaces/${this.config.namespace}`;

      const response = await fetch(url, {
        headers: {
          'Authorization': `Bearer ${this.config.apiToken}`
        }
      });

      return response.ok;
    } catch (error) {
      console.error(`🗄️ [CloudflareKVStorage] Health check failed:`, error);
      return false;
    }
  }
}