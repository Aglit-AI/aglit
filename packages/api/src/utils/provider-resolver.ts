import { LLMProvider } from '../services/profile/terminal-profile-service';
import { UserInformationService } from '../services/user/user-information-service';
import { User } from '@aglit-ai/types';

/**
 * Resolve an LLM provider to a concrete implementation
 *
 * Handles:
 * - 'default' -> User's preferred provider (from settings)
 * - 'claude', 'codex' -> Pass through
 * - Falls back to 'claude' if user settings not available
 *
 * @param requestedProvider - The provider requested by the tool/profile
 * @param userInformationService - Service to fetch user information
 * @param userId - Optional user ID (defaults to 'default-user')
 * @returns Resolved provider ('claude' | 'codex')
 */
export async function resolveProvider(
  requestedProvider: LLMProvider,
  userInformationService: UserInformationService,
  userId: string = 'default-user'
): Promise<'claude' | 'codex'> {
  // If not 'default', pass through the explicit provider
  if (requestedProvider !== 'default') {
    console.log(`✅ [ProviderResolver] Using explicit provider: ${requestedProvider}`);
    return requestedProvider as 'claude' | 'codex';
  }

  // Resolve 'default' using user settings
  try {
    const defaultProvider = await userInformationService.getDefaultProvider(userId);
    console.log(`✅ [ProviderResolver] Resolved 'default' to: ${defaultProvider}`);
    return defaultProvider;
  } catch (error) {
    console.error('❌ [ProviderResolver] Failed to resolve default provider:', error);
    console.log('ℹ️ [ProviderResolver] Falling back to claude');
    return 'claude';
  }
}

/**
 * Synchronous version that uses pre-fetched user information
 * Useful when you already have the user object
 *
 * @param requestedProvider - The provider requested
 * @param user - Pre-fetched user object (or null)
 * @returns Resolved provider
 */
export function resolveProviderSync(
  requestedProvider: LLMProvider,
  user: User | null
): 'claude' | 'codex' {
  // If not 'default', pass through
  if (requestedProvider !== 'default') {
    return requestedProvider as 'claude' | 'codex';
  }

  // Resolve 'default' using user settings
  if (!user || !user.llmProvider) {
    console.log('ℹ️ [ProviderResolver] No user LLM provider set, defaulting to claude');
    return 'claude';
  }

  const providerMap: Record<'anthropic' | 'openai', 'claude' | 'codex'> = {
    'anthropic': 'claude',
    'openai': 'codex'
  };

  const resolved = providerMap[user.llmProvider];
  console.log(`✅ [ProviderResolver] Resolved 'default' to: ${resolved} (from ${user.llmProvider})`);
  return resolved;
}