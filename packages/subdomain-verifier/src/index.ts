/**
 * Subdomain Verifier Package
 *
 * Exports all core components for use in different environments
 */

// Core interfaces
export { StorageInterface, StorageConfig, StorageFactory } from './core/interfaces/storage.interface';

// Models
export * from './core/models/subdomain.model';
export * from './core/models/challenge.model';

// Services
export { VerificationService, VerificationServiceConfig } from './core/services/verification.service';

// Storage implementations
export { MemoryStorage } from './storage/memory.storage';
export { CloudflareKVStorage, CloudflareKVConfig, createCloudflareKVStorage } from './storage/cloudflare-kv.storage';

// Platform implementations
export { default as CloudflareWorker } from './platforms/cloudflare-worker/index';