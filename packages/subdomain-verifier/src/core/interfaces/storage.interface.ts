/**
 * Simple Storage Interface for Subdomain Verification Service
 *
 * Provides abstraction for different storage backends:
 * - Cloudflare KV (primary target)
 * - Memory (development/testing)
 * - Redis (enterprise)
 * - File system (simple deployments)
 */

export interface StorageInterface {
  /**
   * Get a value by key
   */
  get<T>(key: string): Promise<T | null>;

  /**
   * Store a value with optional TTL
   * @param key Storage key
   * @param value Value to store
   * @param ttl Time to live in seconds (optional)
   */
  put<T>(key: string, value: T, ttl?: number): Promise<void>;

  /**
   * Delete a value by key
   */
  delete(key: string): Promise<void>;

  /**
   * List keys with optional prefix (not all storage backends support this)
   */
  list?(prefix: string): Promise<string[]>;

  /**
   * Check if storage backend is available/connected
   */
  health(): Promise<boolean>;
}

/**
 * Storage configuration options
 */
export interface StorageConfig {
  type: 'memory' | 'cloudflare-kv' | 'redis' | 'file';
  options?: Record<string, any>;
}

/**
 * Factory for creating storage instances
 */
export interface StorageFactory {
  create(config: StorageConfig): StorageInterface;
}