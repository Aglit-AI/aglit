import { useCallback, useEffect, useRef, useState } from 'react';
import * as Linking from 'expo-linking';
import * as SecureStore from 'expo-secure-store';
import { parseTeamInvitationUrl } from '@aglit-ai/types';
import { parseDeepLink } from '../links/mobileDeepLinks';

const STORAGE_KEY = 'aglit.pendingTeamInvitation';
/** Persist routing intent across native sign-in; server auth still selects the recipient. */
export function usePendingTeamInvitation() {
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
      const value = parseTeamInvitationUrl(event.url);
      if (value) select(value);
    });
    void Promise.all([Linking.getInitialURL().catch(() => null), SecureStore.getItemAsync(STORAGE_KEY).catch(() => null)])
      .then(([url, saved]) => {
        if (cancelled || revision.current !== initialRevision) return;
        const explicitTarget = url ? parseDeepLink(url) : null;
        const value = explicitTarget?.type === 'invitation' ? explicitTarget.teamId
          : explicitTarget ? null
          : saved && /^[a-z0-9-]{1,80}$/.test(saved) ? saved : null;
        if (value) select(value);
      })
      .finally(() => { if (!cancelled) setReady(true); })
      .catch(() => {});
    return () => { cancelled = true; subscription.remove(); };
  }, [select]);
  return { teamId, ready, clear: useCallback(() => select(null), [select]) };
}
