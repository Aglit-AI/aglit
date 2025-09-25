import * as crypto from 'crypto';
import { inject, injectable } from 'tsyringe';
import { ApiKey } from '@aglit-ai/types';
import { FileStorageManager } from '../core/file-storage-manager';

/**
 * Independent API Key Management Service
 *
 * Provides API key CRUD operations separate from agent management
 * to prevent unnecessary agent versioning when keys are created/deleted.
 *
 * Storage: Uses StorageManager database-style methods for atomic operations
 * Location: /Users/allen/.aglit-ai/api-keys.json
 * Structure: { "agentId": [ApiKey[], ...] }
 */
@injectable()
export class ApiKeyService {
  private readonly DATABASE_NAME = 'api-keys';

  constructor(
    @inject('StorageManager') private storageManager: FileStorageManager
  ) {
    console.log('🔑 [ApiKeyService] Initialized independent API key service');
  }

  /**
   * Get all API keys for a specific agent
   */
  async getApiKeys(agentId: string): Promise<ApiKey[]> {
    try {
      console.log(`🔑 [ApiKeyService] Getting API keys for agent: ${agentId}`);

      const agentApiKeys = await this.storageManager.get<ApiKey[]>(this.DATABASE_NAME, agentId);
      const keys = agentApiKeys || [];

      console.log(`🔑 [ApiKeyService] Storage result for agent ${agentId}:`, {
        rawResult: agentApiKeys ? 'found' : 'null/undefined',
        resultType: typeof agentApiKeys,
        isArray: Array.isArray(agentApiKeys),
        keysCount: keys.length
      });

      if (keys.length > 0) {
        console.log(`🔑 [ApiKeyService] Keys summary for agent ${agentId}:`, keys.map(key => ({
          id: key.id,
          name: key.name,
          hasKey: !!key.key,
          keyLength: key.key?.length,
          keyPrefix: key.key ? key.key.substring(0, 10) + '...' : 'none'
        })));
      } else {
        console.log(`🔑 [ApiKeyService] No API keys found in storage for agent ${agentId}`);
      }

      return keys;
    } catch (error) {
      console.error(`❌ [ApiKeyService] Failed to get API keys for agent ${agentId}:`, error);
      return [];
    }
  }

  /**
   * Create a new API key for a specific agent
   */
  async createApiKey(agentId: string, name: string): Promise<ApiKey> {
    try {
      console.log(`🔑 [ApiKeyService] Creating API key for agent: ${agentId}, name: ${name}`);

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
        lastUsed: undefined
      };

      // Get existing keys for this agent
      const currentKeys = await this.getApiKeys(agentId);

      // Check for duplicate names
      const trimmedName = name.trim();
      const existingNames = currentKeys.map(key => key.name.toLowerCase());

      if (existingNames.includes(trimmedName.toLowerCase())) {
        throw new Error(`API key name "${trimmedName}" already exists. Please choose a different name.`);
      }

      // Add new key to the list
      const updatedKeys = [...currentKeys, newApiKey];

      // Save updated keys list using atomic operation
      await this.storageManager.put(this.DATABASE_NAME, agentId, updatedKeys);

      console.log(`✅ [ApiKeyService] Created API key ${keyId} for agent ${agentId}`);
      return newApiKey;
    } catch (error) {
      console.error(`❌ [ApiKeyService] Failed to create API key for agent ${agentId}:`, error);
      throw error;
    }
  }

  /**
   * Delete an API key for a specific agent
   */
  async deleteApiKey(agentId: string, keyId: string): Promise<boolean> {
    try {
      console.log(`🔑 [ApiKeyService] Deleting API key ${keyId} for agent: ${agentId}`);

      // Get current keys for this agent
      const currentKeys = await this.getApiKeys(agentId);

      // Check if key exists
      const keyExists = currentKeys.find(key => key.id === keyId);
      if (!keyExists) {
        console.log(`❌ [ApiKeyService] API key ${keyId} not found for agent ${agentId}`);
        return false;
      }

      // Remove the key
      const updatedKeys = currentKeys.filter(key => key.id !== keyId);

      // Save updated keys list using atomic operation
      await this.storageManager.put(this.DATABASE_NAME, agentId, updatedKeys);

      console.log(`✅ [ApiKeyService] Deleted API key ${keyId} for agent ${agentId}`);
      return true;
    } catch (error) {
      console.error(`❌ [ApiKeyService] Failed to delete API key ${keyId} for agent ${agentId}:`, error);
      throw error;
    }
  }

  /**
   * Update last used timestamp for an API key
   */
  async updateLastUsed(agentId: string, keyId: string): Promise<void> {
    try {
      const currentKeys = await this.getApiKeys(agentId);
      const keyIndex = currentKeys.findIndex(key => key.id === keyId);

      if (keyIndex === -1) {
        console.warn(`🔑 [ApiKeyService] API key ${keyId} not found for last used update`);
        return;
      }

      // Update the lastUsed timestamp
      currentKeys[keyIndex].lastUsed = new Date().toISOString();

      // Save updated keys list
      await this.storageManager.put(this.DATABASE_NAME, agentId, currentKeys);

      console.log(`🔑 [ApiKeyService] Updated last used for key ${keyId}`);
    } catch (error) {
      console.error(`❌ [ApiKeyService] Failed to update last used for key ${keyId}:`, error);
    }
  }

  /**
   * Validate if an API key exists and is valid for an agent
   */
  async validateApiKey(agentId: string, apiKey: string): Promise<boolean> {
    try {
      console.log(`🔍 [ApiKeyService] Validating API key for agent: ${agentId}`, {
        apiKeyPrefix: apiKey ? apiKey.substring(0, 10) + '...' : 'none',
        apiKeyLength: apiKey?.length
      });

      const keys = await this.getApiKeys(agentId);
      console.log(`🔍 [ApiKeyService] Found ${keys.length} stored API keys for agent ${agentId}`);

      if (keys.length > 0) {
        console.log(`🔍 [ApiKeyService] Stored keys info:`, keys.map(key => ({
          id: key.id,
          name: key.name,
          keyPrefix: key.key ? key.key.substring(0, 10) + '...' : 'none',
          keyLength: key.key?.length,
          createdAt: key.createdAt
        })));
      }

      const keyExists = keys.some(key => {
        const matches = key.key === apiKey;
        console.log(`🔍 [ApiKeyService] Comparing stored key ${key.id}:`, {
          storedKeyPrefix: key.key ? key.key.substring(0, 10) + '...' : 'none',
          providedKeyPrefix: apiKey ? apiKey.substring(0, 10) + '...' : 'none',
          matches
        });
        return matches;
      });

      console.log(`🔍 [ApiKeyService] Validation result for agent ${agentId}:`, {
        keyExists,
        totalKeysChecked: keys.length
      });

      if (keyExists) {
        // Update last used timestamp asynchronously
        const keyId = keys.find(key => key.key === apiKey)?.id;
        if (keyId) {
          console.log(`🔍 [ApiKeyService] Updating last used for key ${keyId}`);
          this.updateLastUsed(agentId, keyId).catch(error =>
            console.warn(`Failed to update last used for key ${keyId}:`, error)
          );
        }
      }

      return keyExists;
    } catch (error) {
      console.error(`❌ [ApiKeyService] Failed to validate API key for agent ${agentId}:`, error);
      return false;
    }
  }

  /**
   * Get total count of API keys across all agents
   */
  async getTotalApiKeyCount(): Promise<number> {
    try {
      // This would require reading the entire database file
      // For now, return a simple implementation
      // In a real database, this would be more efficient
      const dbPath = this.storageManager.userDataPath;
      const apiKeysPath = `${dbPath}/${this.DATABASE_NAME}.json`;

      try {
        const fs = require('fs');
        if (!fs.existsSync(apiKeysPath)) {
          return 0;
        }

        const data = fs.readFileSync(apiKeysPath, 'utf8');
        const allKeys = JSON.parse(data);

        let total = 0;
        for (const agentKeys of Object.values(allKeys)) {
          if (Array.isArray(agentKeys)) {
            total += agentKeys.length;
          }
        }

        return total;
      } catch (error) {
        console.warn('Failed to read total API key count:', error);
        return 0;
      }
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

  /**
   * Migrate existing API keys from agent objects to separate storage
   * This will be called automatically when the service is first used
   */
  async migrateExistingApiKeys(agentManagementService: any): Promise<{
    migrated: number;
    errors: string[]
  }> {
    try {
      console.log('🔄 [ApiKeyService] Starting migration of existing API keys from agent objects...');

      let migrated = 0;
      const errors: string[] = [];

      // Get all agents to check for embedded API keys
      const agents = await agentManagementService.getAllAgents();

      for (const agent of agents) {
        try {
          if (agent.apiKeys && Array.isArray(agent.apiKeys) && agent.apiKeys.length > 0) {
            console.log(`🔄 [ApiKeyService] Migrating ${agent.apiKeys.length} API keys for agent ${agent.id}`);

            // Check if keys already exist in new storage
            const existingKeys = await this.getApiKeys(agent.id);
            if (existingKeys.length === 0) {
              // Migrate the keys
              await this.storageManager.put(this.DATABASE_NAME, agent.id, agent.apiKeys);
              migrated += agent.apiKeys.length;
              console.log(`✅ [ApiKeyService] Migrated ${agent.apiKeys.length} API keys for agent ${agent.id}`);
            } else {
              console.log(`⚠️ [ApiKeyService] API keys already exist for agent ${agent.id}, skipping migration`);
            }
          }
        } catch (error) {
          const errorMsg = `Failed to migrate API keys for agent ${agent.id}: ${error}`;
          console.error(`❌ [ApiKeyService] ${errorMsg}`);
          errors.push(errorMsg);
        }
      }

      console.log(`🔄 [ApiKeyService] Migration completed. Migrated ${migrated} API keys with ${errors.length} errors`);
      return { migrated, errors };
    } catch (error) {
      console.error('❌ [ApiKeyService] Migration failed:', error);
      return { migrated: 0, errors: [String(error)] };
    }
  }
}