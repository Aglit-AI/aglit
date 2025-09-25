import { StorageInterface, StorageConfig } from './storage-interface';
import { FileStorageManager } from './file-storage-manager';
import { CloudflareKVStorage } from './cloudflare-kv-storage';
import { injectable } from 'tsyringe';

/**
 * Storage Factory
 *
 * Creates storage instances based on configuration
 * Can be configured via environment variables or direct configuration
 */
@injectable()
export class StorageFactory {
  private static defaultConfig: StorageConfig | null = null;

  /**
   * Set default storage configuration for the application
   */
  static setDefaultConfig(config: StorageConfig): void {
    StorageFactory.defaultConfig = config;
  }

  /**
   * Get default storage configuration from environment or fallback to file storage
   */
  static getDefaultConfig(): StorageConfig {
    if (StorageFactory.defaultConfig) {
      return StorageFactory.defaultConfig;
    }

    // Check environment variables for Cloudflare KV configuration
    const kvNamespace = process.env.CLOUDFLARE_KV_NAMESPACE;
    const kvAccountId = process.env.CLOUDFLARE_ACCOUNT_ID;
    const kvApiToken = process.env.CLOUDFLARE_API_TOKEN;

    if (kvNamespace && kvAccountId && kvApiToken) {
      console.log('🗄️ [StorageFactory] Using Cloudflare KV storage from environment');
      return {
        type: 'cloudflare-kv',
        config: {
          namespace: kvNamespace,
          accountId: kvAccountId,
          apiToken: kvApiToken
        }
      };
    }

    // Default to file storage
    console.log('🗄️ [StorageFactory] Using file storage (default)');
    return {
      type: 'file',
      config: {
        basePath: '' // FileStorageManager handles path detection internally
      }
    };
  }

  /**
   * Create storage instance based on configuration
   */
  static create(config?: StorageConfig): StorageInterface {
    const finalConfig = config || StorageFactory.getDefaultConfig();

    switch (finalConfig.type) {
      case 'file':
        return new FileStorageManager();
      case 'cloudflare-kv':
        return new CloudflareKVStorage(finalConfig.config);
      case 'memory':
        // Could implement MemoryStorage if needed for testing
        throw new Error('Memory storage not yet implemented. Use file storage for development.');
      default:
        throw new Error(`Unsupported storage type: ${(finalConfig as any).type}`);
    }
  }

  /**
   * Create default storage instance (used by DI container)
   */
  createDefault(): StorageInterface {
    return StorageFactory.create();
  }
}