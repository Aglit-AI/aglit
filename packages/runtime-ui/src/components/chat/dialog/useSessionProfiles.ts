import { useEffect, useMemo, useRef, useState } from 'react';

import type { AgentSecurityConfig, SessionConversation } from '@aglit-ai/types';

import { p1_profileTools } from '../../../generated/tool-client';

type ToolMap = Map<string, { id?: string; name: string }>;

interface SessionProfileIds {
  browserProfileId?: string;
  desktopAppProfileId?: string;
}

interface FetchedProfiles {
  browserProfile?: {
    id: string;
    name?: string;
    description?: string;
    allowedOrigins?: string[];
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
  // Capability metadata avoids unsupported reads; the backend still authorizes every call.
  const canFetchProfiles =
    availableToolsById.has('p1_profile') ||
    Array.from(availableToolsById.values()).some(
      tool => tool.id === 'p1_profile' || tool.name === 'p1_profile'
    );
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
    const desktopAppProfileId =
      profiles?.desktopAppProfileId ??
      stableSessionSecuritySnapshot?.desktopAppProfile?.id ??
      (currentSession as any)?.profiles?.desktopAppProfileId ??
      agentSecurityConfig?.desktopAppProfileId ??
      undefined;
    return {
      browserProfileId,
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
      desktopAppProfile: desktopSnap?.id
        ? {
            id: desktopSnap.id,
            name: desktopSnap.name,
            description: desktopSnap.description,
            allowedAppIds: desktopSnap.allowedAppIds,
          }
        : undefined,
    };

    // These details came from the authorized chat read. Keep them when the native
    // agent does not expose the legacy profile tool, rather than probing a denied tool.
    // Reset before fetching so a new session cannot display the previous profile.
    setFetchedProfiles(snapshotSeedProfiles);
    if (!canFetchProfiles) return;

    if (
      !sessionProfileIds.browserProfileId &&
      !sessionProfileIds.desktopAppProfileId
    ) {
      if (!stableSessionSecuritySnapshot) {
        setFetchedProfiles({});
      }
      return;
    }

    let cancelled = false;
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

      if (cancelled) return;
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

      if (!cancelled) setFetchedProfiles(newProfiles);
    };

    void fetchProfiles();
    return () => {
      cancelled = true;
    };
  }, [
    isPublicLayout,
    canFetchProfiles,
    currentSession?.id,
    sessionProfileIds.browserProfileId,
    sessionProfileIds.desktopAppProfileId,
    sessionSecuritySnapshotFingerprint,
  ]);

  return { sessionProfileIds, fetchedProfiles };
}
