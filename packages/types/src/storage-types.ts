/**
 * Storage Interface for Enterprise Desktop
 *
 * Provides abstraction for different storage backends:
 * - File system (current default)
 * - Memory (development/testing)
 * - Cloudflare KV (production subdomain verification)
 */

export interface StorageInterface {
  /**
   * Get a value by database and key
   */
  get<T>(database: string, key: string): Promise<T | null>;

  /**
   * Store a value with optional TTL
   * @param database Database name
   * @param key Storage key
   * @param value Value to store
   * @param ttl Time to live in seconds (optional)
   */
  put<T>(database: string, key: string, value: T, ttl?: number): Promise<void>;

  /**
   * Delete a value by database and key
   */
  delete(database: string, key: string): Promise<void>;

  /**
   * List keys with optional prefix (not all storage backends support this)
   */
  list?(database: string, prefix?: string): Promise<string[]>;

  /** Read a namespace/prefix snapshot in one backend round trip. */
  entries?<T>(database: string, prefix?: string): Promise<Array<[string, T]>>;

  /**
   * Check if storage backend is available/connected
   */
  health(): Promise<boolean>;
}

/**
 * Configuration for different storage types
 */
export interface CloudflareKVConfig {
  namespace: string;
  accountId: string;
  apiToken: string;
}

export interface FileStorageConfig {
  basePath: string;
}

export interface MemoryStorageConfig {
  // No specific config needed for memory storage
}

export type StorageConfig =
  | { type: 'file'; config: FileStorageConfig }
  | { type: 'memory'; config?: MemoryStorageConfig }
  | { type: 'cloudflare-kv'; config: CloudflareKVConfig };
