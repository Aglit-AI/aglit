import * as crypto from 'crypto';
import { inject, singleton } from 'tsyringe';
import { ApiKey } from '@aglit-ai/types';
import { FileStorageManager } from '../core/file-storage-manager';

/**
 * Validates existing agent API keys. New keys can no longer be issued.
 *
 * Storage: Uses folder-based structure for better concurrency and isolation
 * Location: ~/.aglit-ai/api-keys/{employeeId}.json
 * Structure: Each agent has its own file containing [ApiKey[], ...]
 */
@singleton()
export class ApiKeyService {
  private readonly API_KEYS_FOLDER = 'api-keys';
  private readonly VALIDATION_CACHE_TTL_MS = 15_000;
  private readonly LAST_USED_UPDATE_MIN_INTERVAL_MS = 60_000;
  private readonly validationCache = new Map<
    string,
    { valid: boolean; keyId?: string; expiresAt: number }
  >();
  private readonly lastUsedWriteThrottle = new Map<string, number>();

  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {
    console.log(
      '🔑 [ApiKeyService] Initialized independent API key service with folder-based storage'
    );
  }

  /**
   * Get all API keys for a specific agent
   */
  async getApiKeys(employeeId: string): Promise<ApiKey[]> {
    try {
      console.log(`🔑 [ApiKeyService] Getting API keys for agent: ${employeeId}`);

      const agentApiKeys = await this.storageManager.get<ApiKey[]>(
        `${this.API_KEYS_FOLDER}/${employeeId}`,
        'keys'
      );
      const keys = agentApiKeys || [];

      console.log(`🔑 [ApiKeyService] Storage result for agent ${employeeId}:`, {
        rawResult: agentApiKeys ? 'found' : 'null/undefined',
        resultType: typeof agentApiKeys,
        isArray: Array.isArray(agentApiKeys),
        keysCount: keys.length,
      });

      if (keys.length > 0) {
        console.log(
          `🔑 [ApiKeyService] Keys summary for agent ${employeeId}:`,
          keys.map(key => ({
            id: key.id,
            name: key.name,
            hasKey: !!key.key,
            keyLength: key.key?.length,
            keyPrefix: key.key ? key.key.substring(0, 10) + '...' : 'none',
          }))
        );
      } else {
        console.log(`🔑 [ApiKeyService] No API keys found in storage for agent ${employeeId}`);
      }

      return keys;
    } catch (error) {
      console.error(`❌ [ApiKeyService] Failed to get API keys for agent ${employeeId}:`, error);
      return [];
    }
  }

  /**
   * Update last used timestamp for an API key
   */
  async updateLastUsed(employeeId: string, keyId: string): Promise<void> {
    try {
      const currentKeys = await this.getApiKeys(employeeId);
      const keyIndex = currentKeys.findIndex(key => key.id === keyId);

      if (keyIndex === -1) {
        console.warn(`🔑 [ApiKeyService] API key ${keyId} not found for last used update`);
        return;
      }

      // Update the lastUsed timestamp
      currentKeys[keyIndex].lastUsed = new Date().toISOString();

      // Save updated keys list
      await this.storageManager.put(`${this.API_KEYS_FOLDER}/${employeeId}`, 'keys', currentKeys);

      console.log(`🔑 [ApiKeyService] Updated last used for key ${keyId}`);
    } catch (error) {
      console.error(`❌ [ApiKeyService] Failed to update last used for key ${keyId}:`, error);
    }
  }

  private buildValidationCacheKey(employeeId: string, apiKey: string): string {
    return crypto.createHash('sha256').update(`${employeeId}\u0000${apiKey}`).digest('hex');
  }

  private shouldWriteLastUsed(employeeId: string, keyId: string): boolean {
    const throttleKey = `${employeeId}:${keyId}`;
    const now = Date.now();
    const lastWriteAt = this.lastUsedWriteThrottle.get(throttleKey) ?? 0;
    if (now - lastWriteAt < this.LAST_USED_UPDATE_MIN_INTERVAL_MS) {
      return false;
    }
    this.lastUsedWriteThrottle.set(throttleKey, now);
    return true;
  }

  /**
   * Validate if an API key exists and is valid for an agent
   */
  async validateApiKey(employeeId: string, apiKey: string): Promise<boolean> {
    try {
      console.log(`🔍 [ApiKeyService] Validating API key for agent: ${employeeId}`, {
        apiKeyPrefix: apiKey ? apiKey.substring(0, 10) + '...' : 'none',
        apiKeyLength: apiKey?.length,
      });

      const cacheKey = this.buildValidationCacheKey(employeeId, apiKey);
      const cached = this.validationCache.get(cacheKey);
      const now = Date.now();
      if (cached && cached.expiresAt > now) {
        if (cached.valid && cached.keyId && this.shouldWriteLastUsed(employeeId, cached.keyId)) {
          console.log(`🔍 [ApiKeyService] Updating last used for key ${cached.keyId}`);
          this.updateLastUsed(employeeId, cached.keyId).catch(error =>
            console.warn(`Failed to update last used for key ${cached.keyId}:`, error)
          );
        }
        return cached.valid;
      }
      if (cached) {
        this.validationCache.delete(cacheKey);
      }

      const keys = await this.getApiKeys(employeeId);
      console.log(`🔍 [ApiKeyService] Found ${keys.length} stored API keys for agent ${employeeId}`);

      if (keys.length > 0) {
        console.log(
          `🔍 [ApiKeyService] Stored keys info:`,
          keys.map(key => ({
            id: key.id,
            name: key.name,
            keyPrefix: key.key ? key.key.substring(0, 10) + '...' : 'none',
            keyLength: key.key?.length,
            createdAt: key.createdAt,
          }))
        );
      }

      let matchedKeyId: string | undefined;
      const keyExists = keys.some(key => {
        const matches = key.key === apiKey;
        console.log(`🔍 [ApiKeyService] Comparing stored key ${key.id}:`, {
          storedKeyPrefix: key.key ? key.key.substring(0, 10) + '...' : 'none',
          providedKeyPrefix: apiKey ? apiKey.substring(0, 10) + '...' : 'none',
          matches,
        });
        if (matches) {
          matchedKeyId = key.id;
        }
        return matches;
      });

      console.log(`🔍 [ApiKeyService] Validation result for agent ${employeeId}:`, {
        keyExists,
        totalKeysChecked: keys.length,
      });

      this.validationCache.set(cacheKey, {
        valid: keyExists,
        ...(matchedKeyId ? { keyId: matchedKeyId } : {}),
        expiresAt: now + this.VALIDATION_CACHE_TTL_MS,
      });

      if (keyExists) {
        // Update last used timestamp asynchronously
        if (matchedKeyId && this.shouldWriteLastUsed(employeeId, matchedKeyId)) {
          console.log(`🔍 [ApiKeyService] Updating last used for key ${matchedKeyId}`);
          this.updateLastUsed(employeeId, matchedKeyId).catch(error =>
            console.warn(`Failed to update last used for key ${matchedKeyId}:`, error)
          );
        }
      }

      return keyExists;
    } catch (error) {
      console.error(`❌ [ApiKeyService] Failed to validate API key for agent ${employeeId}:`, error);
      return false;
    }
  }
}
