import * as crypto from 'crypto';
import { inject, singleton } from 'tsyringe';
import { ApiKey } from '@aglit-ai/types';
import { FileStorageManager } from '../core/file-storage-manager';

/**
 * Independent API Key Management Service
 *
 * Provides API key CRUD operations separate from agent management
 * to prevent unnecessary agent versioning when keys are created/deleted.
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
   * Create a new API key for a specific agent
   */
  async createApiKey(employeeId: string, name: string): Promise<ApiKey> {
    try {
      console.log(`🔑 [ApiKeyService] Creating API key for agent: ${employeeId}, name: ${name}`);

      if (!name || typeof name !== 'string' || !name.trim()) {
        throw new Error('API key name is required');
      }

      // Generate cryptographically secure API key
      const { keyId, keyValue } = this.generateSecureApiKey();

      const newApiKey: ApiKey = {
        id: keyId,
        name: name.trim(),
        key: keyValue,
        createdAt: new Date().toISOString(),
        lastUsed: undefined,
      };

      // Get existing keys for this agent
      const currentKeys = await this.getApiKeys(employeeId);

      // Check for duplicate names
      const trimmedName = name.trim();
      const existingNames = currentKeys.map(key => key.name.toLowerCase());

      if (existingNames.includes(trimmedName.toLowerCase())) {
        throw new Error(
          `API key name "${trimmedName}" already exists. Please choose a different name.`
        );
      }

      // Add new key to the list
      const updatedKeys = [...currentKeys, newApiKey];

      // Save updated keys list using atomic operation
      await this.storageManager.put(`${this.API_KEYS_FOLDER}/${employeeId}`, 'keys', updatedKeys);

      console.log(`✅ [ApiKeyService] Created API key ${keyId} for agent ${employeeId}`);
      return newApiKey;
    } catch (error) {
      console.error(`❌ [ApiKeyService] Failed to create API key for agent ${employeeId}:`, error);
      throw error;
    }
  }

  /**
   * Delete an API key for a specific agent
   */
  async deleteApiKey(employeeId: string, keyId: string): Promise<boolean> {
    try {
      console.log(`🔑 [ApiKeyService] Deleting API key ${keyId} for agent: ${employeeId}`);

      // Get current keys for this agent
      const currentKeys = await this.getApiKeys(employeeId);

      // Check if key exists
      const keyExists = currentKeys.find(key => key.id === keyId);
      if (!keyExists) {
        console.log(`❌ [ApiKeyService] API key ${keyId} not found for agent ${employeeId}`);
        return false;
      }

      // Remove the key
      const updatedKeys = currentKeys.filter(key => key.id !== keyId);

      // Save updated keys list using atomic operation
      await this.storageManager.put(`${this.API_KEYS_FOLDER}/${employeeId}`, 'keys', updatedKeys);

      console.log(`✅ [ApiKeyService] Deleted API key ${keyId} for agent ${employeeId}`);
      return true;
    } catch (error) {
      console.error(
        `❌ [ApiKeyService] Failed to delete API key ${keyId} for agent ${employeeId}:`,
        error
      );
      throw error;
    }
  }

  async renameApiKey(employeeId: string, keyId: string, name: string): Promise<ApiKey> {
    if (!name || typeof name !== 'string' || !name.trim()) {
      throw new Error('API key name is required');
    }

    try {
      console.log(`🔑 [ApiKeyService] Renaming API key ${keyId} for agent: ${employeeId}`);

      const currentKeys = await this.getApiKeys(employeeId);
      const targetIndex = currentKeys.findIndex(key => key.id === keyId);

      if (targetIndex === -1) {
        throw new Error(`API key ${keyId} not found for agent ${employeeId}`);
      }

      const trimmedName = name.trim();
      const duplicateName = currentKeys.some(
        (key, index) =>
          index !== targetIndex && key.name.toLowerCase() === trimmedName.toLowerCase()
      );

      if (duplicateName) {
        throw new Error(
          `API key name "${trimmedName}" already exists. Please choose a different name.`
        );
      }

      currentKeys[targetIndex] = {
        ...currentKeys[targetIndex],
        name: trimmedName,
      };

      await this.storageManager.put(`${this.API_KEYS_FOLDER}/${employeeId}`, 'keys', currentKeys);

      console.log(
        `✅ [ApiKeyService] Renamed API key ${keyId} to "${trimmedName}" for agent ${employeeId}`
      );
      return currentKeys[targetIndex];
    } catch (error) {
      console.error(
        `❌ [ApiKeyService] Failed to rename API key ${keyId} for agent ${employeeId}:`,
        error
      );
      throw error;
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

  /**
   * Get total count of API keys across all agents
   */
  async getTotalApiKeyCount(): Promise<number> {
    try {
      // List all agent ID keys in the api-keys database
      const employeeIds = await this.storageManager.list(this.API_KEYS_FOLDER);

      let total = 0;

      // Count keys for each agent
      for (const employeeId of employeeIds) {
        try {
          const agentKeys = await this.storageManager.get<ApiKey[]>(
            `${this.API_KEYS_FOLDER}/${employeeId}`,
            'keys'
          );
          if (agentKeys && Array.isArray(agentKeys)) {
            total += agentKeys.length;
          }
        } catch (error) {
          console.warn(`Failed to count API keys for agent ${employeeId}:`, error);
        }
      }

      return total;
    } catch (error) {
      console.error('Failed to get total API key count:', error);
      return 0;
    }
  }

  /**
   * Helper function to truncate API keys for security
   */
  truncateApiKey(key: string): string {
    if (key.length <= 8) return '••••••••';
    return key.substring(0, 3) + '••••••••' + key.substring(key.length - 3);
  }

  /**
   * Cryptographically secure API key generation
   */
  private generateSecureApiKey(): { keyId: string; keyValue: string } {
    // Generate cryptographically secure random bytes
    const randomBytes = crypto.randomBytes(32);
    const timestamp = Date.now();

    // Create a secure key ID with timestamp and random component
    const keyIdRandom = crypto.randomBytes(8).toString('hex');
    const keyId = `ak_${timestamp}_${keyIdRandom}`;

    // Create a secure API key value (64 characters of base64url-safe characters)
    const keyValue = `sk_${randomBytes.toString('base64url')}`;

    return { keyId, keyValue };
  }
}
