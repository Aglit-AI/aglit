import { useEffect } from 'react';
import type { MutableRefObject } from 'react';

import * as SecureStore from 'expo-secure-store';
import { DEFAULT_CHAT_LANDING_AGLIT_ID } from '../config/mobileAppConstants';

const HOME_RESOURCE_SCOPE_STORAGE_KEY = 'aglit_home_resource_scope';
const CHAT_LANDING_WORKSPACE_STORAGE_KEY = 'aglit_chat_landing_workspace_id';

type UseHomePreferencesProps = {
  selectedHomeScopeValue: string;
  setSelectedHomeScopeValue: (value: string) => void;
  hasLoadedHomeScopePreferenceRef: MutableRefObject<boolean>;
  selectedChatLandingAglitId: string;
  setSelectedChatLandingAglitId: (value: string) => void;
  hasLoadedChatLandingWorkspacePreferenceRef: MutableRefObject<boolean>;
  hasUserSelectedChatLandingAglitRef: MutableRefObject<boolean>;
};

export function useHomePreferences(props: UseHomePreferencesProps): void {
  const {
    selectedHomeScopeValue,
    setSelectedHomeScopeValue,
    hasLoadedHomeScopePreferenceRef,
    selectedChatLandingAglitId,
    setSelectedChatLandingAglitId,
    hasLoadedChatLandingWorkspacePreferenceRef,
    hasUserSelectedChatLandingAglitRef,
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
        if (!cancelled && typeof stored === 'string' && stored.trim().length > 0) {
          const normalizedStoredWorkspaceId = stored.trim();
          setSelectedChatLandingAglitId(normalizedStoredWorkspaceId);
          hasUserSelectedChatLandingAglitRef.current =
            normalizedStoredWorkspaceId !== DEFAULT_CHAT_LANDING_AGLIT_ID;
        }
      } catch {
        // Ignore preference read failures.
      } finally {
        if (!cancelled) {
          hasLoadedChatLandingWorkspacePreferenceRef.current = true;
        }
      }
    };
    void loadStoredWorkspace();
    return () => {
      cancelled = true;
    };
  }, [
    hasLoadedChatLandingWorkspacePreferenceRef,
    hasUserSelectedChatLandingAglitRef,
    setSelectedChatLandingAglitId,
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
    void SecureStore.setItemAsync(
      CHAT_LANDING_WORKSPACE_STORAGE_KEY,
      selectedChatLandingAglitId
    ).catch(() => {
      // Ignore preference write failures.
    });
  }, [hasLoadedChatLandingWorkspacePreferenceRef, selectedChatLandingAglitId]);
}
