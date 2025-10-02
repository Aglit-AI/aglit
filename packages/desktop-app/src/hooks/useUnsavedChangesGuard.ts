import { useEffect } from 'react';

import { useUnsavedChangesStore } from '../stores/unsavedChangesStore';

export function useUnsavedChangesGuard(
  id: string,
  hasUnsavedChanges: boolean,
  message?: string
) {
  const registerGuard = useUnsavedChangesStore(state => state.registerGuard);
  const updateGuard = useUnsavedChangesStore(state => state.updateGuard);
  const unregisterGuard = useUnsavedChangesStore(state => state.unregisterGuard);

  useEffect(() => {
    registerGuard(id, { hasUnsavedChanges, message });
    return () => unregisterGuard(id);
    // We only want to register/unregister once per id
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, registerGuard, unregisterGuard]);

  useEffect(() => {
    updateGuard(id, { hasUnsavedChanges, message });
  }, [id, hasUnsavedChanges, message, updateGuard]);
}
