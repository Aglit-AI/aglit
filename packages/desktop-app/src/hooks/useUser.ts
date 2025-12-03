import { useCallback, useState } from 'react';

import type {
  AllToolsResponse,
  AvailableToolsResponse,
  Plan,
  SubscriptionStatusResponse,
  UserSubscriptionData,
} from '@aglit-ai/types';
import { create } from 'zustand';

import { MCPTool } from '../types/toolTypes';
import api from './api';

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

      // Always get all available tools from the system
      console.log('🔧 [useAllTools] Getting all available tools from system');
      const path = '/user/tools';
      const response = await api.call<AllToolsResponse>({
        method: 'GET',
        path,
      });
      // Handle both old and new response formats
      const rawTools = response.tools || response.availableTools || [];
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
        const response = await api.call<AvailableToolsResponse>({
          method: 'GET',
          path: '/user/tools',
        });
        const available = (response.tools || response.availableTools || []).map(
          normalizeToolObject
        );
        const unavailable = (response.unavailableTools || []).map(normalizeToolObject);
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

interface UserContextState {
  subscription: UserSubscriptionData & {
    tier: UserTier; // Computed property for backward compatibility
  };
  setUserTier: (tier: UserTier) => void;
  syncSubscriptionStatus: () => Promise<void>;
  clearSubscriptionData: () => void;
  isLoading: boolean;
  lastSyncAt?: number;
}

// Convert plan to UserTier for backward compatibility
const planToTier = (plan: Plan | 'Free' | undefined): UserTier => {
  switch (plan) {
    case 'Pro':
      return 'pro';
    case 'Business':
      return 'business';
    case 'Enterprise':
      return 'enterprise';
    case 'Free':
    case undefined:
    default:
      return 'free';
  }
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
  setUserTier: (tier: UserTier) => {
    const plan =
      tier === 'pro'
        ? 'Pro'
        : tier === 'business'
          ? 'Business'
          : tier === 'enterprise'
            ? 'Enterprise'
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
      const chatMode = typeof window !== 'undefined' ? (window as any).__CHAT_MODE__ : null;
      if (chatMode === 'public' || chatMode === 'user') {
        set({ isLoading: false });
        return;
      }

      set({ isLoading: true });

      // First check if user is authenticated before calling subscription API
      try {
        const userResponse = await api.call<{ user?: { email?: string } }>({
          method: 'GET',
          path: '/oauth/user',
        });
        // /oauth/user returns 204 with empty body when not authenticated
        if (!userResponse?.user) {
          console.log('ℹ️ [Subscription Sync] Skipping - no user session');
          set({ isLoading: false });
          return;
        }
      } catch (authError: any) {
        // Not authenticated, skip subscription check silently
        console.log('ℹ️ [Subscription Sync] Skipping - user not authenticated');
        set({ isLoading: false });
        return;
      }

      // Call the subscription status API (backend handles token refresh automatically)
      const response = await api.call<SubscriptionStatusResponse>({
        method: 'GET',
        path: '/subscriptions/status',
      });

      // Update subscription with data from API, adding computed tier property
      const tier = planToTier(response.subscription.plan);
      set({
        subscription: {
          ...response.subscription,
          tier, // Add computed tier for backward compatibility
        },
        lastSyncAt: Date.now(),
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
        console.log('ℹ️ [Subscription Sync] Skipping - authentication required');
      } else if (isUserNotFound) {
        // User account not synced to backend yet - treat as free tier
        console.log('ℹ️ [Subscription Sync] User account not synced to backend yet');
      } else {
        console.error('❌ [Subscription Sync] Failed to sync subscription status:', error);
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
    });

    // Clear any existing localStorage data for user-context
    try {
      localStorage.removeItem('user-context');
      console.log('🧹 [Subscription] Cleared localStorage user-context data');
    } catch (error) {
      console.warn('⚠️ [Subscription] Failed to clear localStorage:', error);
    }

    console.log('🧹 [Subscription] Cleared subscription data');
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
