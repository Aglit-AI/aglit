import { useCallback, useEffect, useState } from 'react';
import {
  persistRecentChatFilters,
  readRecentChatFilters,
  recentChatFilterScopeKey,
  type RecentChatFilters,
} from '../components/recentChatFilters';

export function useRecentChatFilters(account: string | null | undefined) {
  const scope = recentChatFilterScopeKey(account);
  const [state, setState] = useState(() => ({
    scope,
    value: readRecentChatFilters(scope),
  }));
  const filters = state.scope === scope ? state.value : readRecentChatFilters(scope);
  useEffect(() => {
    const refresh = () => setState({ scope, value: readRecentChatFilters(scope) });
    refresh();
    window.addEventListener('storage', refresh);
    window.addEventListener('aglit:recent-chat-filters', refresh);
    return () => {
      window.removeEventListener('storage', refresh);
      window.removeEventListener('aglit:recent-chat-filters', refresh);
    };
  }, [scope]);
  const updateFilters = useCallback(
    (update: Partial<RecentChatFilters>) => {
      const value = { ...readRecentChatFilters(scope), ...update };
      setState({ scope, value });
      persistRecentChatFilters(scope, value);
    },
    [scope]
  );
  return { filters, updateFilters };
}
