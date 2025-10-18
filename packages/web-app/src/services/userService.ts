/**
 * User Service for Web App
 *
 * Provides methods to interact with user-related backend endpoints
 */

export interface UserSettings {
  llmProvider: 'anthropic' | 'openai';
  enableFullRemoteAccess: boolean;
  runInVirtualMachine: boolean;
  plan: string;
}

export interface PublicAPIAccessCheck {
  success: boolean;
  canAccessPublicAPIs: boolean;
  hasPaidPlan: boolean;
  hasRemoteAccessEnabled: boolean;
  currentPlan: string;
}

/**
 * Get user settings
 */
export async function getUserSettings(): Promise<UserSettings | null> {
  try {
    const response = await fetch('/user/settings', {
      method: 'GET',
      credentials: 'include',
    });

    if (response.ok) {
      const data = await response.json();
      return data.settings;
    }
    return null;
  } catch (error) {
    console.error('Failed to get user settings:', error);
    return null;
  }
}

/**
 * Check if user can access public APIs
 */
export async function canAccessPublicAPIs(): Promise<PublicAPIAccessCheck | null> {
  try {
    const response = await fetch('/user/settings/can-access-public-apis', {
      method: 'GET',
      credentials: 'include',
    });

    if (response.ok) {
      return await response.json();
    }
    return null;
  } catch (error) {
    console.error('Failed to check public API access:', error);
    return null;
  }
}

