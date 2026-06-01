import { useEffect } from 'react';
import type { MutableRefObject } from 'react';

import * as SecureStore from 'expo-secure-store';

const HOME_RESOURCE_SCOPE_STORAGE_KEY = 'aglit_home_resource_scope';
const CHAT_LANDING_WORKSPACE_STORAGE_KEY = 'aglit_chat_landing_workspace_id';

type UseHomePreferencesProps = {
  selectedHomeScopeValue: string;
  selectedWorkspaceId: string;
  setSelectedHomeScopeValue: (value: string) => void;
  setSelectedWorkspaceId: (value: string) => void;
  hasLoadedHomeScopePreferenceRef: MutableRefObject<boolean>;
  hasLoadedChatLandingWorkspacePreferenceRef: MutableRefObject<boolean>;
  hasUserSelectedWorkspaceRef: MutableRefObject<boolean>;
  selectedWorkspaceIdRef: MutableRefObject<string | null>;
};

export function useHomePreferences(props: UseHomePreferencesProps): void {
  const {
    selectedHomeScopeValue,
    selectedWorkspaceId,
    setSelectedHomeScopeValue,
    setSelectedWorkspaceId,
    hasLoadedHomeScopePreferenceRef,
    hasLoadedChatLandingWorkspacePreferenceRef,
    hasUserSelectedWorkspaceRef,
    selectedWorkspaceIdRef,
  } = props;

  useEffect(() => {
    let cancelled = false;
    const loadStoredScope = async () => {
      try {
        const stored = await SecureStore.getItemAsync(HOME_RESOURCE_SCOPE_STORAGE_KEY);
        if (!cancelled && typeof stored === 'string' && stored.trim().length > 0) {
          setSelectedHomeScopeValue(stored.trim());
        }
      } catch {
        // Ignore preference read failures.
      } finally {
        if (!cancelled) {
          hasLoadedHomeScopePreferenceRef.current = true;
        }
      }
    };
    void loadStoredScope();
    return () => {
      cancelled = true;
    };
  }, [hasLoadedHomeScopePreferenceRef, setSelectedHomeScopeValue]);

  useEffect(() => {
    let cancelled = false;
    const loadStoredWorkspace = async () => {
      try {
        const stored = await SecureStore.getItemAsync(CHAT_LANDING_WORKSPACE_STORAGE_KEY);
        const workspaceId = typeof stored === 'string' ? stored.trim() : '';
        if (!cancelled && workspaceId.length > 0) {
          hasUserSelectedWorkspaceRef.current = true;
          selectedWorkspaceIdRef.current = workspaceId;
          setSelectedWorkspaceId(workspaceId);
        }
      } catch {
        // Ignore preference read failures.
      }
      if (!cancelled) {
        hasLoadedChatLandingWorkspacePreferenceRef.current = true;
      }
    };
    void loadStoredWorkspace();
    return () => {
      cancelled = true;
    };
  }, [
    hasLoadedChatLandingWorkspacePreferenceRef,
    hasUserSelectedWorkspaceRef,
    selectedWorkspaceIdRef,
    setSelectedWorkspaceId,
  ]);

  useEffect(() => {
    if (!hasLoadedHomeScopePreferenceRef.current) {
      return;
    }
    void SecureStore.setItemAsync(HOME_RESOURCE_SCOPE_STORAGE_KEY, selectedHomeScopeValue).catch(
      () => {
        // Ignore preference write failures.
      }
    );
  }, [hasLoadedHomeScopePreferenceRef, selectedHomeScopeValue]);

  useEffect(() => {
    if (!hasLoadedChatLandingWorkspacePreferenceRef.current) {
      return;
    }
    const workspaceId = typeof selectedWorkspaceId === 'string' ? selectedWorkspaceId.trim() : '';
    if (workspaceId.length === 0) {
      return;
    }
    void SecureStore.setItemAsync(CHAT_LANDING_WORKSPACE_STORAGE_KEY, workspaceId).catch(() => {
      // Ignore preference write failures.
    });
  }, [hasLoadedChatLandingWorkspacePreferenceRef, selectedWorkspaceId]);
}
