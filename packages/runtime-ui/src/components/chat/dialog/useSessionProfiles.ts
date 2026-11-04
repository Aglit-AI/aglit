import { useEffect, useMemo, useRef, useState } from 'react';

import type { AgentSecurityConfig, SessionConversation } from '@aglit-ai/types';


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
  }, [
    isPublicLayout,
    currentSession?.id,
    sessionProfileIds.browserProfileId,
    sessionProfileIds.desktopAppProfileId,
    sessionSecuritySnapshotFingerprint,
  ]);

  return { sessionProfileIds, fetchedProfiles };
}
