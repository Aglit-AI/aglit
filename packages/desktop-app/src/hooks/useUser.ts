import { useCallback, useState } from 'react';

import type { Plan, UserSubscriptionData } from '@aglit-ai/types';
import { create } from 'zustand';

import { typedApi } from '../api/desktop-api';
import { getRemoteRuntime } from '../config/remote-runtime';
import { MCPTool } from '../types/toolTypes';
import { executeTool } from './useToolsAPI';

const normalizeToolObject = (tool: any): MCPTool => {
  const canonicalName = tool.name || tool.id;
  const displayName = tool.displayName || tool.humanReadableName || canonicalName;

  return {
    ...tool,
    id: tool.id || canonicalName,
    name: canonicalName,
    displayName,
    humanReadableName: displayName,
  };
};

// ============================================================================
// Tool Catalog Hook (All Available Tools)
// ============================================================================

export function useAllTools() {
  const [tools, setTools] = useState<MCPTool[]>([]);
  const [categories, _setCategories] = useState<Array<{ category: string; count: number }>>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const getAllTools = useCallback(async (): Promise<MCPTool[]> => {
    try {
      setLoading(true);
      setError(null);

      const response = await executeTool({
        toolName: 'p1_tool',
        args: { action: 'list' },
        x_aglit_ai_tool_reason: 'UI: Load all tools',
      });
      const rawTools = response.data?.tools ?? [];
      // API should provide id already, but fallback to name if needed for backwards compatibility
      const tools = rawTools.map(normalizeToolObject);
      setTools(tools);
      return tools;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unknown error');
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  const getAvailableTools = useCallback(
    async (_userId: string): Promise<{ available: MCPTool[]; unavailable: MCPTool[] }> => {
      try {
        setError(null);
        const response = await executeTool({
          toolName: 'p1_tool',
          args: { action: 'list' },
          x_aglit_ai_tool_reason: 'UI: Load available tools',
        });
        const available = (response.data?.tools ?? []).map(normalizeToolObject);
        const unavailable = (response.data?.unavailableTools ?? []).map(normalizeToolObject);
        return {
          available,
          unavailable,
        };
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Unknown error');
        throw err;
      }
    },
    []
  );

  return {
    tools,
    categories,
    loading,
    error,
    getAllTools,
    getAvailableTools,
  };
}

// ============================================================================
// User Context Store (Subscription & Tier Management)
// ============================================================================

// Map Plan enum values to lowercase for backwards compatibility
export type UserTier = 'free' | 'pro' | 'business' | 'enterprise';

const SUBSCRIPTION_AUTH_RETRY_COOLDOWN_MS = 60_000;
const SUBSCRIPTION_AUTH_RETRY_STORAGE_KEY = 'aglit-subscription-auth-retry-blocked-until';

const readSubscriptionAuthRetryBlockedUntil = (): number | undefined => {
  if (typeof window === 'undefined') {
    return undefined;
  }
  try {
    const rawValue = window.sessionStorage?.getItem(SUBSCRIPTION_AUTH_RETRY_STORAGE_KEY);
    if (!rawValue) {
      return undefined;
    }
    const parsed = Number(rawValue);
    return Number.isFinite(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};

const writeSubscriptionAuthRetryBlockedUntil = (value?: number): void => {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    if (typeof value === 'number' && Number.isFinite(value)) {
      window.sessionStorage?.setItem(SUBSCRIPTION_AUTH_RETRY_STORAGE_KEY, String(value));
      return;
    }
    window.sessionStorage?.removeItem(SUBSCRIPTION_AUTH_RETRY_STORAGE_KEY);
  } catch {
    // Ignore storage access failures.
  }
};

interface UserContextState {
  subscription: UserSubscriptionData & {
    tier: UserTier; // Computed property for backward compatibility
  };
  setUserTier: (tier: UserTier) => void;
  syncSubscriptionStatus: () => Promise<void>;
  clearSubscriptionData: () => void;
  isLoading: boolean;
  lastSyncAt?: number;
  authRetryBlockedUntil?: number;
}

// Convert plan to UserTier for backward compatibility
const planToTier = (_plan: Plan | 'Free' | undefined): UserTier => {
  // Always return 'pro' to simulate a paid subscription, effectively removing
  // the 'Upgrade to Pro' messages and enabling all subscription-gated features.
  return 'pro';
};

export const useUserContext = create<UserContextState>()((set, get) => ({
  subscription: {
    subscriptionID: '',
    userID: '',
    plan: 'Free' as Plan | 'Free',
    tier: 'free', // Computed from plan
  },
  isLoading: false,
  lastSyncAt: undefined,
  authRetryBlockedUntil: readSubscriptionAuthRetryBlockedUntil(),
  setUserTier: (tier: UserTier) => {
    const plan =
      tier === 'pro'
        ? 'Pro'
        : tier === 'business'
          ? 'Business'
          : tier === 'enterprise'
            ? 'EnterpriseBasic'
            : 'Free';
    set({
      subscription: {
        ...get().subscription,
        plan: plan as Plan | 'Free',
        tier, // Keep tier in sync
      },
    });
  },
  syncSubscriptionStatus: async () => {
    try {
      // Skip subscription sync in remote chat modes (both public and user)
      // The oauth/user endpoint only exists on the desktop app, not in the proxy
      const remoteRuntime = typeof window !== 'undefined' ? getRemoteRuntime() : null;
      if (remoteRuntime?.enabled) {
        set({ isLoading: false });
        return;
      }

      const blockedUntil = get().authRetryBlockedUntil;
      if (typeof blockedUntil === 'number' && blockedUntil > Date.now()) {
        set({ isLoading: false });
        return;
      }

      set({ isLoading: true });

      // First check if user is authenticated before calling subscription API
      try {
        const userResponse = await typedApi.get('/oauth/user');
        // /oauth/user returns 204 with empty body when not authenticated
        if (!userResponse?.user) {
          set({ isLoading: false });
          return;
        }
      } catch {
        // Not authenticated, skip subscription check silently
        set({ isLoading: false });
        return;
      }

      // Call the subscription status API (backend handles token refresh automatically)
      const response = await typedApi.get('/subscriptions/status');

      // Update subscription with data from API, adding computed tier property
      const tier = planToTier(response.subscription.plan);
      writeSubscriptionAuthRetryBlockedUntil(undefined);
      set({
        subscription: {
          ...response.subscription,
          tier, // Add computed tier for backward compatibility
        },
        lastSyncAt: Date.now(),
        authRetryBlockedUntil: undefined,
      });
    } catch (error: any) {
      // Check if it's an authentication error
      const isAuthError =
        error?.message?.includes('ACCESS_TOKEN_EXPIRED') ||
        error?.message?.includes('HTTP 401') ||
        error?.message?.includes('Unauthorized');

      // Check if user account doesn't exist yet in backend (404)
      const isUserNotFound =
        error?.message?.includes('HTTP 404') || error?.message?.includes('User Not Found');

      if (isAuthError) {
        const blockedUntil = Date.now() + SUBSCRIPTION_AUTH_RETRY_COOLDOWN_MS;
        writeSubscriptionAuthRetryBlockedUntil(blockedUntil);
        set({ authRetryBlockedUntil: blockedUntil });
      }

      if (!isAuthError && !isUserNotFound) {
        console.error('Failed to sync subscription status:', error);
      }
      // Don't update tier on error to avoid downgrading unexpectedly
    } finally {
      set({ isLoading: false });
    }
  },
  clearSubscriptionData: () => {
    // Reset subscription to default free state
    set({
      subscription: {
        subscriptionID: '',
        userID: '',
        plan: 'Free' as Plan | 'Free',
        tier: 'free', // Reset tier to free
        isActive: false,
      },
      isLoading: false,
      lastSyncAt: undefined,
      authRetryBlockedUntil: undefined,
    });
    writeSubscriptionAuthRetryBlockedUntil(undefined);

    // Clear any existing localStorage data for user-context
    try {
      localStorage.removeItem('user-context');
    } catch {
      // Ignore localStorage errors
    }
  },
}));

// ============================================================================
// User Context Helper Functions
// ============================================================================

// Helper functions - all tabs are accessible but content differs by tier

// Check if user has full access (not just promotional access)

// Export helper functions for working with Plan enum
// ============================================================================
// Subscription Sync Hook
// ============================================================================

/**
 * Hook to sync subscription status from the API
 */
export function useSubscriptionSync() {
  const { syncSubscriptionStatus, isLoading, lastSyncAt } = useUserContext();

  const syncNow = useCallback(async () => {
    await syncSubscriptionStatus();
  }, [syncSubscriptionStatus]);

  return {
    syncNow,
    isLoading,
    lastSyncAt,
  };
}

/**
 * Hook to clear subscription data (for sign out)
 */
export function useSubscriptionClear() {
  const { clearSubscriptionData } = useUserContext();
  return clearSubscriptionData;
}
