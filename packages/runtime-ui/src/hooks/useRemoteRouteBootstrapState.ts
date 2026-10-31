import { useCallback, useRef, useState, type SetStateAction } from 'react';

/** A route may render before its auth effect starts. Never reuse another target's result. */
export function useRemoteRouteBootstrapState(routeKey: string) {
  const currentRouteKey = useRef(routeKey);
  currentRouteKey.current = routeKey;
  const [state, setState] = useState({
    routeKey,
    pending: false,
    initializing: true,
    error: null as string | null,
  });
  const routePending = state.routeKey !== routeKey || state.pending;
  // Adjust this component's state before commit, including rapid A → B → A
  // navigation. Returning to A must not resurrect its previous failure.
  if (state.routeKey !== routeKey) {
    setState({ routeKey, pending: true, initializing: true, error: null });
  }
  const setIsInitializing = useCallback((initializing: boolean) => {
    const routeKey = currentRouteKey.current;
    setState(current => ({
      routeKey,
      pending: false,
      initializing,
      error: current.routeKey === routeKey ? current.error : null,
    }));
  }, []);
  const setError = useCallback((action: SetStateAction<string | null>) => {
    const routeKey = currentRouteKey.current;
    setState(current => {
      const error = current.routeKey === routeKey ? current.error : null;
      return {
        routeKey,
        pending: false,
        initializing: current.routeKey === routeKey ? current.initializing : true,
        error: typeof action === 'function' ? action(error) : action,
      };
    });
  }, []);
  return {
    routePending,
    isInitializing: routePending || state.initializing,
    error: routePending ? null : state.error,
    setIsInitializing,
    setError,
  };
}
