import { useCallback, useEffect, useRef, useState } from 'react';

import type { components } from '@aglit-ai/types/generated/public-api-types';

import { createDesktopPublicApiClient } from '../lib/publicApiClient';
import { useAuth } from './useAuth';

export type TaskNotificationPreferences =
  components['schemas']['PublicApiPushNotificationPreferences'];

const client = createDesktopPublicApiClient();
const route = '/users/me/push/preferences';

export function useTaskNotificationPreferences() {
  const { user, isAuthenticated } = useAuth();
  const account = isAuthenticated ? user?.email?.trim().toLowerCase() || null : null;
  const currentAccount = useRef(account);
  const accountGeneration = useRef(0);
  if (currentAccount.current !== account) {
    accountGeneration.current += 1;
    currentAccount.current = account;
  }
  const mounted = useRef(true);
  const busy = useRef(false);
  const [state, setState] = useState<{
    account: string | null;
    preferences: TaskNotificationPreferences | null;
    loading: boolean;
    saving: boolean;
    error: string | null;
  }>({ account, preferences: null, loading: false, saving: false, error: null });
  const failedChange = useRef<{
    account: string;
    key: keyof TaskNotificationPreferences;
    enabled: boolean;
  } | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    busy.current = false;
    failedChange.current = null;
    setState({ account, preferences: null, loading: false, saving: false, error: null });
  }, [account]);

  const read = useCallback(async () => {
    if (!account || busy.current) return;
    const origin = account;
    const generation = accountGeneration.current;
    busy.current = true;
    setState(old => ({ ...old, loading: true, error: null }));
    try {
      const response = await client.invoke(route, {});
      if (!response.success || !response.preferences) throw new Error('Settings unavailable');
      if (
        mounted.current &&
        currentAccount.current === origin &&
        accountGeneration.current === generation
      ) {
        failedChange.current = null;
        setState({
          account: origin,
          preferences: response.preferences,
          loading: false,
          saving: false,
          error: null,
        });
      }
    } catch {
      if (
        mounted.current &&
        currentAccount.current === origin &&
        accountGeneration.current === generation
      ) {
        setState(old => ({
          ...old,
          loading: false,
          error: 'Could not load notification settings.',
        }));
      }
    } finally {
      if (currentAccount.current === origin && accountGeneration.current === generation)
        busy.current = false;
    }
  }, [account]);

  const change = useCallback(
    async (key: keyof TaskNotificationPreferences, enabled: boolean) => {
      if (!account || busy.current || state.account !== account || !state.preferences) return;
      const origin = account;
      const generation = accountGeneration.current;
      // Preserve other notification categories while updating the one selected control.
      const preferences = { ...state.preferences, [key]: enabled };
      busy.current = true;
      setState(old => ({ ...old, saving: true, error: null }));
      try {
        const response = await client.invoke(route, { preferences });
        if (!response.success || !response.preferences || response.preferences[key] !== enabled) {
          throw new Error('Preference was not persisted');
        }
        if (
          mounted.current &&
          currentAccount.current === origin &&
          accountGeneration.current === generation
        ) {
          failedChange.current = null;
          setState({
            account: origin,
            preferences: response.preferences,
            loading: false,
            saving: false,
            error: null,
          });
        }
      } catch {
        if (
          mounted.current &&
          currentAccount.current === origin &&
          accountGeneration.current === generation
        ) {
          failedChange.current = { account: origin, key, enabled };
          setState(old => ({
            ...old,
            saving: false,
            error: 'Could not save notification settings.',
          }));
        }
      } finally {
        if (currentAccount.current === origin && accountGeneration.current === generation)
          busy.current = false;
      }
    },
    [account, state.account, state.preferences]
  );

  const retry = useCallback(() => {
    const failed = failedChange.current;
    return failed?.account === account ? change(failed.key, failed.enabled) : read();
  }, [account, change, read]);

  const visible =
    state.account === account
      ? state
      : { preferences: null, loading: false, saving: false, error: null };
  return {
    ...visible,
    error: account ? visible.error : 'Sign in to manage notification settings.',
    read,
    change,
    retry,
  };
}
