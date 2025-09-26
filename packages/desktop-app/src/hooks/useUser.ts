import { useCallback, useState } from 'react';

import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import {
  AllToolsResponse,
  AvailableToolsResponse,
  ToolCategoriesResponse,
  UserToolsResponse,
} from '../../shared/types/agent-types';
import type { Plan, SubscriptionStatusResponse } from '@aglit-ai/types';
import { MCPTool } from '../types/toolTypes';
import api from './api';

const normalizeToolObject = (tool: any): MCPTool => {
  return {
    ...tool,
    id: tool.id || tool.name,
    name: tool.name || tool.id,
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

export interface UserSubscription {
  tier: UserTier;
  features: {
    localAgents: boolean;
    personalAgents: boolean;
    teamAgents: boolean;
    organizationAgents: boolean;
  };
}

interface UserContextState {
  subscription: UserSubscription;
  setUserTier: (tier: UserTier) => void;
  syncSubscriptionStatus: () => Promise<void>;
  isLoading: boolean;
  lastSyncAt?: number;
}

// Define features by tier - all tabs are accessible, but show different content based on tier
const tierFeatures: Record<UserTier, UserSubscription['features']> = {
  free: {
    localAgents: true,
    personalAgents: true, // Clickable but shows upgrade content
    teamAgents: true, // Clickable but shows upgrade content
    organizationAgents: true, // Clickable but shows upgrade content
  },
  pro: {
    localAgents: true,
    personalAgents: true,
    teamAgents: true, // Clickable but shows upgrade content
    organizationAgents: true, // Clickable but shows upgrade content
  },
  business: {
    localAgents: true,
    personalAgents: true,
    teamAgents: true,
    organizationAgents: true, // Clickable but shows upgrade content
  },
  enterprise: {
    localAgents: true,
    personalAgents: true,
    teamAgents: true,
    organizationAgents: true,
  },
};

export const useUserContext = create<UserContextState>()(
  persist(
    (set, get) => ({
      subscription: {
        tier: 'free',
        features: tierFeatures.free,
      },
      isLoading: false,
      lastSyncAt: undefined,
      setUserTier: (tier: UserTier) => {
        set({
          subscription: {
            tier,
            features: tierFeatures[tier],
          },
        });
      },
      syncSubscriptionStatus: async () => {
        try {
          set({ isLoading: true });

          // Call the subscription status API (backend handles token refresh automatically)
          const response = await api.call<SubscriptionStatusResponse>({
            method: 'GET',
            path: '/subscriptions/status',
          });

          // Convert Plan enum to UserTier
          const plan = response.subscription.membershipPlan;
          const tier = planToUserTier(plan === 'Free' ? undefined : plan as Plan);

          // Update the user tier based on subscription status
          set({
            subscription: {
              tier,
              features: tierFeatures[tier],
            },
            lastSyncAt: Date.now(),
          });

          console.log('✅ [Subscription Sync] Updated user tier to:', tier, 'from plan:', plan);
        } catch (error: any) {
          // Check if it's an authentication error
          const isAuthError =
            error?.message?.includes('ACCESS_TOKEN_EXPIRED') ||
            error?.message?.includes('HTTP 401') ||
            error?.message?.includes('Unauthorized');

          if (isAuthError) {
            console.log('ℹ️ [Subscription Sync] Authentication required for subscription sync');
          } else {
            console.error('❌ [Subscription Sync] Failed to sync subscription status:', error);
          }
          // Don't update tier on error to avoid downgrading unexpectedly
        } finally {
          set({ isLoading: false });
        }
      },
    }),
    {
      name: 'user-context',
    }
  )
);

// ============================================================================
// User Context Helper Functions
// ============================================================================

// Helper functions - all tabs are accessible but content differs by tier
export const canAccessPersonalAgents = (subscription: UserSubscription): boolean => {
  return subscription.features.personalAgents;
};

export const canAccessTeamAgents = (subscription: UserSubscription): boolean => {
  return subscription.features.teamAgents;
};

export const canAccessOrgAgents = (subscription: UserSubscription): boolean => {
  return subscription.features.organizationAgents;
};

// Check if user has full access (not just promotional access)
export const hasFullPersonalAccess = (subscription: UserSubscription): boolean => {
  return subscription.tier === 'pro' || subscription.tier === 'business' || subscription.tier === 'enterprise';
};

export const hasFullTeamAccess = (subscription: UserSubscription): boolean => {
  return subscription.tier === 'business' || subscription.tier === 'enterprise';
};

export const hasFullOrgAccess = (subscription: UserSubscription): boolean => {
  return subscription.tier === 'enterprise';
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
