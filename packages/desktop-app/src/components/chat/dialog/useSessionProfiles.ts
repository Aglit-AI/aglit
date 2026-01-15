import { useEffect, useMemo, useState } from 'react';

import type { AgentSecurityConfig, SessionConversation } from '@aglit-ai/types';

import { p1_profileTools } from '../../../generated/tool-client';

type ToolMap = Map<string, { id?: string; name: string }>;

interface SessionProfileIds {
  browserProfileId?: string;
  terminalProfileId?: string;
  desktopAppProfileId?: string;
}

interface FetchedProfiles {
  browserProfile?: {
    id: string;
    name?: string;
    description?: string;
    allowedOrigins?: string[];
  };
  terminalProfile?: {
    id: string;
    name?: string;
    description?: string;
    allowedCommands?: string[];
    allowedReadDirectories?: string[];
    allowedWriteDirectories?: string[];
  };
  desktopAppProfile?: {
    id: string;
    name?: string;
    description?: string;
    allowedAppIds?: string[];
  };
}

interface UseSessionProfilesParams {
  currentSession: SessionConversation | null;
  agentSecurityConfig?: AgentSecurityConfig;
  availableToolsById: ToolMap;
  isPublicLayout: boolean;
}

export function useSessionProfiles({
  currentSession,
  agentSecurityConfig,
  availableToolsById,
  isPublicLayout,
}: UseSessionProfilesParams) {
  const sessionSecuritySnapshot = currentSession?.sessionContext?.securitySnapshot;

  const sessionProfileIds = useMemo<SessionProfileIds>(() => {
    const profiles = currentSession?.sessionContext?.profiles;
    const browserProfileId =
      profiles?.browserProfileId ??
      sessionSecuritySnapshot?.browserProfile?.id ??
      (currentSession as any)?.profiles?.browserProfileId ??
      agentSecurityConfig?.browserProfileId ??
      undefined;
    const terminalProfileId =
      profiles?.terminalProfileId ??
      sessionSecuritySnapshot?.terminalProfile?.id ??
      (currentSession as any)?.profiles?.terminalProfileId ??
      agentSecurityConfig?.terminalProfileId ??
      undefined;
    const desktopAppProfileId =
      profiles?.desktopAppProfileId ??
      sessionSecuritySnapshot?.desktopAppProfile?.id ??
      (currentSession as any)?.profiles?.desktopAppProfileId ??
      agentSecurityConfig?.desktopAppProfileId ??
      undefined;
    return {
      browserProfileId,
      terminalProfileId,
      desktopAppProfileId,
    };
  }, [agentSecurityConfig, currentSession, sessionSecuritySnapshot]);

  const [fetchedProfiles, setFetchedProfiles] = useState<FetchedProfiles>({});

  useEffect(() => {
    if (isPublicLayout) {
      setFetchedProfiles({});
      return;
    }

    if (sessionSecuritySnapshot) {
      const browserSnap = sessionSecuritySnapshot.browserProfile;
      const terminalSnap = sessionSecuritySnapshot.terminalProfile;
      const desktopSnap = sessionSecuritySnapshot.desktopAppProfile;

      setFetchedProfiles({
        browserProfile: browserSnap?.id
          ? {
              id: browserSnap.id,
              name: browserSnap.name,
              description: browserSnap.description,
              allowedOrigins: browserSnap.allowedOrigins,
            }
          : undefined,
        terminalProfile: terminalSnap?.id
          ? {
              id: terminalSnap.id,
              name: terminalSnap.name,
              description: terminalSnap.description,
              allowedCommands: (terminalSnap as any)?.allowedCommands,
              allowedReadDirectories: (terminalSnap as any)?.allowedReadDirectories,
              allowedWriteDirectories: (terminalSnap as any)?.allowedWriteDirectories,
            }
          : undefined,
        desktopAppProfile: desktopSnap?.id
          ? {
              id: desktopSnap.id,
              name: desktopSnap.name,
              description: desktopSnap.description,
              allowedAppIds: desktopSnap.allowedAppIds,
            }
          : undefined,
      });
      return;
    }

    const canFetchBrowserProfile = availableToolsById.has('p1_profile');
    const canFetchTerminalProfile = availableToolsById.has('p1_profile');
    const canFetchDesktopProfile = availableToolsById.has('p1_profile');

    if (!canFetchBrowserProfile && !canFetchTerminalProfile && !canFetchDesktopProfile) {
      return;
    }

    const fetchProfiles = async () => {
      const newProfiles: FetchedProfiles = {};

      if (canFetchBrowserProfile && sessionProfileIds.browserProfileId) {
        try {
          const result = await p1_profileTools.profile(
            {
              profile: 'browser',
              action: 'get' as const,
              args: { profileId: sessionProfileIds.browserProfileId },
            },
            'Fetching browser profile for session'
          );
          const profile = (result.data as { profile?: unknown } | undefined)?.profile as any;
          if (result.success && profile) {
            newProfiles.browserProfile = {
              id: profile.id,
              name: profile.name,
              description: profile.description,
              allowedOrigins: profile.settings?.securitySettings?.allowedOrigins,
            };
          }
        } catch {
          // Ignore fetch errors - will fall back to managed profile lookup
        }
      }

      if (canFetchTerminalProfile && sessionProfileIds.terminalProfileId) {
        try {
          const result = await p1_profileTools.profile(
            {
              profile: 'terminal',
              action: 'get' as const,
              args: { profileId: sessionProfileIds.terminalProfileId },
            },
            'Fetching terminal profile for session'
          );
          const profile = (result.data as { profile?: unknown } | undefined)?.profile as any;
          if (result.success && profile) {
            newProfiles.terminalProfile = {
              id: profile.id,
              name: profile.name,
              description: profile.description,
              allowedCommands: profile.settings?.securitySettings?.allowedCommands,
              allowedReadDirectories: profile.settings?.securitySettings?.allowedReadDirectories,
              allowedWriteDirectories: profile.settings?.securitySettings?.allowedWriteDirectories,
            };
          }
        } catch {
          // Ignore fetch errors - will fall back to managed profile lookup
        }
      }

      if (canFetchDesktopProfile && sessionProfileIds.desktopAppProfileId) {
        try {
          const result = await p1_profileTools.profile(
            {
              profile: 'desktop',
              action: 'get' as const,
              args: { profileId: sessionProfileIds.desktopAppProfileId },
            },
            'Fetching desktop app profile for session'
          );
          const profile = (result.data as { profile?: unknown } | undefined)?.profile as any;
          if (result.success && profile) {
            newProfiles.desktopAppProfile = {
              id: profile.id,
              name: profile.name,
              description: profile.description,
              allowedAppIds: profile.settings?.securitySettings?.allowedAppIds,
            };
          }
        } catch {
          // Ignore fetch errors - will fall back to managed profile lookup
        }
      }

      setFetchedProfiles(newProfiles);
    };

    fetchProfiles();
  }, [
    availableToolsById,
    isPublicLayout,
    sessionProfileIds.browserProfileId,
    sessionProfileIds.terminalProfileId,
    sessionProfileIds.desktopAppProfileId,
    sessionSecuritySnapshot,
  ]);

  return { sessionProfileIds, fetchedProfiles };
}
