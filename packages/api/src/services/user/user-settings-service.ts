import { injectable, inject } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';
import { LLMProvider } from '../profile/terminal-profile-service';

export interface UserSettings {
  userId: string;
  llmProvider?: 'anthropic' | 'openai';
  createdAt: string;
  updatedAt: string;
}

@injectable()
export class UserSettingsService {
  private readonly DATABASE = 'user-settings';
  private readonly DEFAULT_USER_KEY = 'default-user';

  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {
    console.log('✅ [UserSettingsService] Initialized');
  }

  /**
   * Get user settings from storage
   * Returns null if no settings exist yet
   */
  async getUserSettings(userId: string = this.DEFAULT_USER_KEY): Promise<UserSettings | null> {
    try {
      const settings = await this.storageManager.get<UserSettings>(this.DATABASE, userId);

      if (settings) {
        console.log(`✅ [UserSettingsService] Retrieved settings for user ${userId}:`, {
          llmProvider: settings.llmProvider
        });
      } else {
        console.log(`ℹ️ [UserSettingsService] No settings found for user ${userId}`);
      }

      return settings;
    } catch (error) {
      console.error(`❌ [UserSettingsService] Failed to get settings for ${userId}:`, error);
      return null;
    }
  }

  /**
   * Update user settings in storage
   */
  async updateUserSettings(
    updates: Partial<UserSettings>,
    userId: string = this.DEFAULT_USER_KEY
  ): Promise<UserSettings> {
    try {
      // Get existing settings or create new
      let existingSettings = await this.getUserSettings(userId);

      const now = new Date().toISOString();
      const settings: UserSettings = {
        userId,
        llmProvider: updates.llmProvider ?? existingSettings?.llmProvider,
        createdAt: existingSettings?.createdAt ?? now,
        updatedAt: now
      };

      await this.storageManager.put(this.DATABASE, userId, settings);

      console.log(`✅ [UserSettingsService] Updated settings for user ${userId}:`, {
        llmProvider: settings.llmProvider
      });

      return settings;
    } catch (error) {
      console.error(`❌ [UserSettingsService] Failed to update settings for ${userId}:`, error);
      throw error;
    }
  }

  /**
   * Get the default LLM provider based on user settings
   * Falls back to 'claude' if not set for backward compatibility
   */
  async getDefaultProvider(userId: string = this.DEFAULT_USER_KEY): Promise<'claude' | 'codex'> {
    try {
      const settings = await this.getUserSettings(userId);

      if (!settings || !settings.llmProvider) {
        console.log('ℹ️ [UserSettingsService] No LLM provider set, defaulting to claude');
        return 'claude';
      }

      // Map user preference to actual provider
      const providerMap: Record<'anthropic' | 'openai', 'claude' | 'codex'> = {
        'anthropic': 'claude',
        'openai': 'codex'
      };

      const resolvedProvider = providerMap[settings.llmProvider];
      console.log(`✅ [UserSettingsService] Resolved provider: ${settings.llmProvider} → ${resolvedProvider}`);

      return resolvedProvider;
    } catch (error) {
      console.error('❌ [UserSettingsService] Failed to get default provider:', error);
      return 'claude'; // Safe fallback
    }
  }

  /**
   * Check if user has completed initial LLM provider setup
   */
  async hasCompletedSetup(userId: string = this.DEFAULT_USER_KEY): Promise<boolean> {
    const settings = await this.getUserSettings(userId);
    return settings !== null && settings.llmProvider !== undefined;
  }

  /**
   * Clear user settings (for testing or reset purposes)
   */
  async clearUserSettings(userId: string = this.DEFAULT_USER_KEY): Promise<void> {
    try {
      await this.storageManager.delete(this.DATABASE, userId);
      console.log(`✅ [UserSettingsService] Cleared settings for user ${userId}`);
    } catch (error) {
      console.error(`❌ [UserSettingsService] Failed to clear settings for ${userId}:`, error);
      throw error;
    }
  }
}
