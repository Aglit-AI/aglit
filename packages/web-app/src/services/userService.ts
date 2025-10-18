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

/**
 * Get user's stable URL for accessing public pages
 *
 * In production, this should return the user's cloudflared tunnel URL
 * In development, returns localhost:49118
 */
export async function getUserStableURL(): Promise<string | null> {
  try {
    // Check if user has remote access enabled
    const accessCheck = await canAccessPublicAPIs();

    if (!accessCheck?.canAccessPublicAPIs) {
      return null;
    }

    // Check environment
    const isDevelopment = window.location.hostname === 'localhost';

    if (isDevelopment) {
      return 'http://localhost:49118';
    }

    // Production: fetch user's stable URL from backend
    // This endpoint should return the user's cloudflared tunnel URL
    // For now, we'll use the remote access service to get it
    const response = await fetch('/user/remote-access-url', {
      method: 'GET',
      credentials: 'include',
    });

    if (response.ok) {
      const data = await response.json();
      return data.stableURL || null;
    }

    // Fallback: try to construct from user ID or email
    // This is a placeholder - you'll need to implement the actual endpoint
    console.warn('No remote access URL endpoint available, using fallback');
    return null;
  } catch (error) {
    console.error('Failed to get user stable URL:', error);
    return null;
  }
}
