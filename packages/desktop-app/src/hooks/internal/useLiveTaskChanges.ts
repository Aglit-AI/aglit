import { useEffect } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { subscribeTaskChanges } from './taskChangesSubscription';

type LiveScope = { deviceId: string; workspaceId: string; queryKey: readonly unknown[] };

export function useLiveTaskChanges(
  enabled: boolean,
  identity: string,
  scopes: LiveScope[],
  queryClient: QueryClient
) {
  const scopesKey = JSON.stringify(scopes);
  useEffect(() => {
    if (!enabled) return;
    const currentScopes = JSON.parse(scopesKey) as LiveScope[];
    let active = true;
    const releases = currentScopes.map(scope => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let running = false;
      let dirty = false;
      const refresh = async () => {
        timer = undefined;
        if (!active || running) return;
        running = true;
        // Joining an initial or independent fetch cannot make its snapshot
        // include this event. Preserve one refresh after that fetch settles.
        dirty = queryClient.isFetching({ queryKey: scope.queryKey, exact: true }) > 0;
        try {
          await queryClient.invalidateQueries(
            { queryKey: scope.queryKey, exact: true },
            { cancelRefetch: false }
          );
        } finally {
          running = false;
          if (active && dirty) timer = setTimeout(() => void refresh(), 250);
        }
      };
      const release = subscribeTaskChanges(
        identity,
        scope.deviceId && scope.workspaceId ? scope : undefined,
        () => {
          dirty = true;
          if (!running && !timer) timer = setTimeout(() => void refresh(), 250);
        }
      );
      return () => {
        clearTimeout(timer);
        release();
      };
    });
    return () => {
      active = false;
      releases.forEach(release => release());
    };
  }, [enabled, identity, scopesKey, queryClient]);
}
