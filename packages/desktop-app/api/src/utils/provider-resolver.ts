import { LLMProvider } from '../services/profile/terminal-profile-service';
import { UserInformationService } from '../services/user/user-information-service';
import { Provider, User } from '@aglit-ai/types';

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
): Promise<Provider | null> {
  // If not 'default', pass through the explicit provider
  if (requestedProvider !== 'default') {
    console.log(`✅ [ProviderResolver] Using explicit provider: ${requestedProvider}`);
    return requestedProvider as Provider;
  }

  // Resolve 'default' using user settings
  try {
    const defaultProvider = await userInformationService.getDefaultProvider(userId);
    console.log(`✅ [ProviderResolver] Resolved 'default' to: ${defaultProvider ?? 'unset'}`);
    return defaultProvider ?? null;
  } catch (error) {
    console.error('❌ [ProviderResolver] Failed to resolve default provider:', error);
    return null;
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
export function resolveProviderSync(requestedProvider: LLMProvider, user: User | null): Provider | null {
  // If not 'default', pass through
  if (requestedProvider !== 'default') {
    return requestedProvider as Provider;
  }

  // No default without explicit chat provider
  console.log('ℹ️ [ProviderResolver] No default provider set');
  return null;
}
