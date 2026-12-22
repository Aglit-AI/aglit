// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
import { scopedMobileStorageKey } from '../../../../packages/mobile-app/config/mobileStorageKeys';
import { Platform } from 'react-native';
import { getInitialMobileLaunchURL, mobileBrowserLinkURL } from '../../../../packages/mobile-app/on-device-computer/browserLinks';
import { useCallback, useEffect, useRef, useState } from 'react';
import * as Linking from 'expo-linking';
import * as SecureStore from 'expo-secure-store';
import { isTeamInvitationId, parseTeamInvitationUrl } from '@aglit-ai/types';
import type { PendingTeamInvitation } from '../../../../packages/mobile-app/edition';
import { parseDeepLink } from '../../../../packages/mobile-app/links/mobileDeepLinks';

const STORAGE_KEY = scopedMobileStorageKey('aglit.pendingTeamInvitation');
const nativeInvitationTarget = (address: string): string | null => {
  try { return Platform.OS !== 'ios' || ['aglit-ai:', 'aglit-ai-dev:'].includes(new URL(address).protocol) ? parseTeamInvitationUrl(address) : null; }
  catch { return null; }
};

/** Persist routing intent across native sign-in; server auth still selects the recipient. */
export function usePendingTeamInvitation(): PendingTeamInvitation {
  const [teamId, setTeamId] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const revision = useRef(0);
  const storageWrites = useRef(Promise.resolve());
  const select = useCallback((value: string | null) => {
    revision.current += 1;
    setTeamId(value);
    storageWrites.current = storageWrites.current.catch(() => {}).then(() => value
      ? SecureStore.setItemAsync(STORAGE_KEY, value)
      : SecureStore.deleteItemAsync(STORAGE_KEY));
    void storageWrites.current.catch(() => {});
  }, []);
  useEffect(() => {
    let cancelled = false;
    const initialRevision = revision.current;
    const subscription = Linking.addEventListener('url', event => {
      const value = nativeInvitationTarget(event.url);
      if (value) select(value);
    });
    void Promise.all([getInitialMobileLaunchURL().catch(() => null), SecureStore.getItemAsync(STORAGE_KEY).catch(() => null)])
      .then(([url, saved]) => {
        if (cancelled || revision.current !== initialRevision) return;
        const explicitTarget = url ? parseDeepLink(url) : null;
        const value = url ? nativeInvitationTarget(url) : null;
        const pending = value || ((explicitTarget || mobileBrowserLinkURL(url)) ? null
          : saved && isTeamInvitationId(saved) ? saved : null);
        if (pending) select(pending);
      })
      .finally(() => { if (!cancelled) setReady(true); })
      .catch(() => {});
    return () => { cancelled = true; subscription.remove(); };
  }, [select]);
  return { teamId, ready, clear: useCallback(() => select(null), [select]) };
}
