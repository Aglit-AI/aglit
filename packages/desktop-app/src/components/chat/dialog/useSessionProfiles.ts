import { useEffect, useMemo, useRef, useState } from 'react';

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
  availableToolsById: _availableToolsById,
  isPublicLayout,
}: UseSessionProfilesParams) {
  const sessionSecuritySnapshot = currentSession?.sessionContext?.securitySnapshot;
  const sessionSecuritySnapshotFingerprint = JSON.stringify(sessionSecuritySnapshot ?? null);
  const stableSessionSecuritySnapshotRef = useRef<
    SessionConversation['sessionContext']['securitySnapshot'] | undefined
  >(sessionSecuritySnapshot);
  const stableSessionSecuritySnapshotFingerprintRef = useRef(sessionSecuritySnapshotFingerprint);
  if (stableSessionSecuritySnapshotFingerprintRef.current !== sessionSecuritySnapshotFingerprint) {
    stableSessionSecuritySnapshotFingerprintRef.current = sessionSecuritySnapshotFingerprint;
    stableSessionSecuritySnapshotRef.current = sessionSecuritySnapshot;
  }
  const stableSessionSecuritySnapshot = stableSessionSecuritySnapshotRef.current;

  const sessionProfileIds = useMemo<SessionProfileIds>(() => {
    const profiles = currentSession?.sessionContext?.profiles;
    const browserProfileId =
      profiles?.browserProfileId ??
      stableSessionSecuritySnapshot?.browserProfile?.id ??
      (currentSession as any)?.profiles?.browserProfileId ??
      agentSecurityConfig?.browserProfileId ??
      undefined;
    const terminalProfileId =
      profiles?.terminalProfileId ??
      stableSessionSecuritySnapshot?.terminalProfile?.id ??
      (currentSession as any)?.profiles?.terminalProfileId ??
      agentSecurityConfig?.terminalProfileId ??
      undefined;
    const desktopAppProfileId =
      profiles?.desktopAppProfileId ??
      stableSessionSecuritySnapshot?.desktopAppProfile?.id ??
      (currentSession as any)?.profiles?.desktopAppProfileId ??
      agentSecurityConfig?.desktopAppProfileId ??
      undefined;
    return {
      browserProfileId,
      terminalProfileId,
      desktopAppProfileId,
    };
  }, [agentSecurityConfig, currentSession, stableSessionSecuritySnapshot]);

  const [fetchedProfiles, setFetchedProfiles] = useState<FetchedProfiles>({});

  useEffect(() => {
    if (isPublicLayout) {
      setFetchedProfiles({});
      return;
    }

    const browserSnap = stableSessionSecuritySnapshot?.browserProfile;
    const terminalSnap = stableSessionSecuritySnapshot?.terminalProfile;
    const desktopSnap = stableSessionSecuritySnapshot?.desktopAppProfile;
    const snapshotSeedProfiles: FetchedProfiles = {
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
    };

    if (stableSessionSecuritySnapshot) {
      // Show snapshot data immediately, then upgrade with fetched profile details if needed.
      setFetchedProfiles(snapshotSeedProfiles);
    }

    if (
      !sessionProfileIds.browserProfileId &&
      !sessionProfileIds.terminalProfileId &&
      !sessionProfileIds.desktopAppProfileId
    ) {
      if (!stableSessionSecuritySnapshot) {
        setFetchedProfiles({});
      }
      return;
    }

    const fetchProfiles = async () => {
      const newProfiles: FetchedProfiles = { ...snapshotSeedProfiles };

      if (sessionProfileIds.browserProfileId) {
        try {
          const result = await p1_profileTools.profile(
            {
              profile: 'browser',
              action: 'get' as const,
              args: { profileId: sessionProfileIds.browserProfileId },
            },
            'Fetching browser profile for session',
            { persistExecution: false }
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

      if (sessionProfileIds.terminalProfileId) {
        try {
          const result = await p1_profileTools.profile(
            {
              profile: 'terminal',
              action: 'get' as const,
              args: { profileId: sessionProfileIds.terminalProfileId },
            },
            'Fetching terminal profile for session',
            { persistExecution: false }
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

      if (sessionProfileIds.desktopAppProfileId) {
        try {
          const result = await p1_profileTools.profile(
            {
              profile: 'desktop',
              action: 'get' as const,
              args: { profileId: sessionProfileIds.desktopAppProfileId },
            },
            'Fetching desktop app profile for session',
            { persistExecution: false }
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
    isPublicLayout,
    sessionProfileIds.browserProfileId,
    sessionProfileIds.terminalProfileId,
    sessionProfileIds.desktopAppProfileId,
    sessionSecuritySnapshotFingerprint,
  ]);

  return { sessionProfileIds, fetchedProfiles };
}
