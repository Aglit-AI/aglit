import { useCallback, useState } from 'react';

import type {
  AllToolsResponse,
  AvailableToolsResponse,
  Plan,
  SubscriptionStatusResponse,
  ToolCategoriesResponse,
  UserSubscriptionData,
  UserToolsResponse,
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
// User Tools Hook
// ============================================================================

export function useGetUserTools() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const getUserTools = useCallback(async (userId: string): Promise<UserToolsResponse> => {
    try {
      setLoading(true);
      setError(null);
      const response = await api.call<UserToolsResponse>({
        method: 'GET',
        path: `/user/tools`,
      });
      return response;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unknown error');
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  return {
    getUserTools,
    loading,
    error,
  };
}

// ============================================================================
// Tool Catalog Hook (All Available Tools)
// ============================================================================

export function useAllTools() {
  const [tools, setTools] = useState<MCPTool[]>([]);
  const [categories, setCategories] = useState<Array<{ category: string; count: number }>>([]);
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
    async (userId: string): Promise<{ available: MCPTool[]; unavailable: MCPTool[] }> => {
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

// Helper function to convert Plan enum to UserTier
function planToUserTier(plan?: Plan): UserTier {
  if (!plan) return 'free';

  switch (plan) {
    case 'Pro':
      return 'pro';
    case 'Business':
      return 'business';
    case 'Enterprise':
      return 'enterprise';
    default:
      return 'free';
  }
}

// Helper function to convert UserTier to Plan enum
function userTierToPlan(tier: UserTier): Plan | undefined {
  switch (tier) {
    case 'pro':
      return 'Pro';
    case 'business':
      return 'Business';
    case 'enterprise':
      return 'Enterprise';
    default:
      return undefined;
  }
}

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
    isActive: false,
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
      if (typeof window !== 'undefined' && (window as any).__PUBLIC_CHAT_MODE__) {
        set({ isLoading: false });
        return;
      }

      set({ isLoading: true });

      // First check if user is authenticated before calling subscription API
      try {
        await api.call({
          method: 'GET',
          path: '/oauth/user',
        });
      } catch (authError: any) {
        // Not authenticated, skip subscription check silently
        console.log('ℹ️ [Subscription Sync] Skipping - user not authenticated');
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

      if (isAuthError) {
        console.log('ℹ️ [Subscription Sync] Skipping - authentication required');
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
export const canAccessPersonalAgents = (subscription: UserSubscriptionData): boolean => {
  return true; // All users can access personal agents tab (shows upgrade content for free users)
};

export const canAccessTeamAgents = (subscription: UserSubscriptionData): boolean => {
  return true; // All users can access team agents tab (shows upgrade content for non-business users)
};

export const canAccessOrgAgents = (subscription: UserSubscriptionData): boolean => {
  return true; // All users can access org agents tab (shows upgrade content for non-enterprise users)
};

// Check if user has full access (not just promotional access)
export const hasFullPersonalAccess = (subscription: UserSubscriptionData): boolean => {
  const tier = planToTier(subscription.plan);
  return tier === 'pro' || tier === 'business' || tier === 'enterprise';
};

export const hasFullTeamAccess = (subscription: UserSubscriptionData): boolean => {
  const tier = planToTier(subscription.plan);
  return tier === 'business' || tier === 'enterprise';
};

export const hasFullOrgAccess = (subscription: UserSubscriptionData): boolean => {
  const tier = planToTier(subscription.plan);
  return tier === 'enterprise';
};

export const getUpgradeMessage = (
  currentTier: UserTier,
  targetFeature: 'personal' | 'team' | 'organization'
): string => {
  if (targetFeature === 'personal') {
    return 'Create public agents that can be controlled by external LLMs and accessed across devices. Perfect for sharing your AI workflows.';
  } else if (targetFeature === 'team') {
    return 'Collaborate with your team and share agents across your organization. Unlock team productivity with shared AI workflows.';
  } else {
    return 'Enterprise-wide agent management with governance, compliance, and centralized control. Scale AI across your entire organization.';
  }
};

// Export helper functions for working with Plan enum
export { planToUserTier, userTierToPlan };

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
