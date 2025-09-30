import { LLMProvider } from '../services/profile/terminal-profile-service';
import { UserSettingsService, UserSettings } from '../services/user/user-settings-service';

/**
 * Resolve an LLM provider to a concrete implementation
 *
 * Handles:
 * - 'default' -> User's preferred provider (from settings)
 * - 'claude', 'codex' -> Pass through
 * - Falls back to 'claude' if user settings not available
 *
 * @param requestedProvider - The provider requested by the tool/profile
 * @param userSettingsService - Service to fetch user settings
 * @param userId - Optional user ID (defaults to 'default-user')
 * @returns Resolved provider ('claude' | 'codex')
 */
export async function resolveProvider(
  requestedProvider: LLMProvider,
  userSettingsService: UserSettingsService,
  userId: string = 'default-user'
): Promise<'claude' | 'codex'> {
  // If not 'default', pass through the explicit provider
  if (requestedProvider !== 'default') {
    console.log(`✅ [ProviderResolver] Using explicit provider: ${requestedProvider}`);
    return requestedProvider as 'claude' | 'codex';
  }

  // Resolve 'default' using user settings
  try {
    const defaultProvider = await userSettingsService.getDefaultProvider(userId);
    console.log(`✅ [ProviderResolver] Resolved 'default' to: ${defaultProvider}`);
    return defaultProvider;
  } catch (error) {
    console.error('❌ [ProviderResolver] Failed to resolve default provider:', error);
    console.log('ℹ️ [ProviderResolver] Falling back to claude');
    return 'claude';
  }
}

/**
 * Synchronous version that uses pre-fetched user settings
 * Useful when you already have the settings object
 *
 * @param requestedProvider - The provider requested
 * @param userSettings - Pre-fetched user settings (or null)
 * @returns Resolved provider
 */
export function resolveProviderSync(
  requestedProvider: LLMProvider,
  userSettings: UserSettings | null
): 'claude' | 'codex' {
  // If not 'default', pass through
  if (requestedProvider !== 'default') {
    return requestedProvider as 'claude' | 'codex';
  }

  // Resolve 'default' using user settings
  if (!userSettings || !userSettings.llmProvider) {
    console.log('ℹ️ [ProviderResolver] No user settings, defaulting to claude');
    return 'claude';
  }

  const providerMap: Record<'anthropic' | 'openai', 'claude' | 'codex'> = {
    'anthropic': 'claude',
    'openai': 'codex'
  };

  const resolved = providerMap[userSettings.llmProvider];
  console.log(`✅ [ProviderResolver] Resolved 'default' to: ${resolved} (from ${userSettings.llmProvider})`);
  return resolved;
}