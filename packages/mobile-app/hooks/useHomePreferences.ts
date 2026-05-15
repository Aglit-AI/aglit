import { useEffect } from 'react';
import type { MutableRefObject } from 'react';

import * as SecureStore from 'expo-secure-store';

const HOME_RESOURCE_SCOPE_STORAGE_KEY = 'aglit_home_resource_scope';
const CHAT_LANDING_WORKSPACE_STORAGE_KEY = 'aglit_chat_landing_workspace_id';

type UseHomePreferencesProps = {
  selectedHomeScopeValue: string;
  setSelectedHomeScopeValue: (value: string) => void;
  hasLoadedHomeScopePreferenceRef: MutableRefObject<boolean>;
  hasLoadedChatLandingWorkspacePreferenceRef: MutableRefObject<boolean>;
};

export function useHomePreferences(props: UseHomePreferencesProps): void {
  const {
    selectedHomeScopeValue,
    setSelectedHomeScopeValue,
    hasLoadedHomeScopePreferenceRef,
    hasLoadedChatLandingWorkspacePreferenceRef,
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
    const clearStoredWorkspace = async () => {
      await SecureStore.deleteItemAsync(CHAT_LANDING_WORKSPACE_STORAGE_KEY).catch(() => {});
      if (!cancelled) {
        hasLoadedChatLandingWorkspacePreferenceRef.current = true;
      }
    };
    void clearStoredWorkspace();
    return () => {
      cancelled = true;
    };
  }, [hasLoadedChatLandingWorkspacePreferenceRef]);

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
}
