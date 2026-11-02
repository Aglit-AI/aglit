import { useEffect } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { useDocumentVisibility } from '../useDocumentVisibility';
import { subscribeTaskQueryChanges, type LiveTaskQueryScope } from './taskQueryChangesSubscription';

export function useLiveTaskChanges(
  enabled: boolean,
  identity: string,
  scopes: LiveTaskQueryScope[],
  queryClient: QueryClient
) {
  const isVisible = useDocumentVisibility();
  const scopesKey = JSON.stringify(scopes);
  useEffect(() => {
    if (!enabled || !isVisible) return;
    const currentScopes = JSON.parse(scopesKey) as LiveTaskQueryScope[];
    const releases = currentScopes.map(scope =>
      subscribeTaskQueryChanges(identity, scope, queryClient)
    );
    return () => {
      releases.forEach(release => release());
    };
  }, [enabled, isVisible, identity, scopesKey, queryClient]);
}
