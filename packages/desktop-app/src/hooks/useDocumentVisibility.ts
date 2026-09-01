import { useSyncExternalStore } from 'react';

const readDocumentVisibility = (): boolean =>
  typeof document === 'undefined' || document.visibilityState !== 'hidden';

const visibilitySubscribers = new Set<() => void>();
let removeVisibilityListeners: (() => void) | null = null;

const notifyVisibilitySubscribers = () => {
  visibilitySubscribers.forEach(subscriber => subscriber());
};

const subscribeToDocumentVisibility = (subscriber: () => void): (() => void) => {
  visibilitySubscribers.add(subscriber);
  if (typeof document !== 'undefined' && removeVisibilityListeners === null) {
    document.addEventListener('visibilitychange', notifyVisibilitySubscribers);
    window.addEventListener('pageshow', notifyVisibilitySubscribers);
    removeVisibilityListeners = () => {
      document.removeEventListener('visibilitychange', notifyVisibilitySubscribers);
      window.removeEventListener('pageshow', notifyVisibilitySubscribers);
    };
  }

  return () => {
    visibilitySubscribers.delete(subscriber);
    if (visibilitySubscribers.size === 0 && removeVisibilityListeners) {
      removeVisibilityListeners();
      removeVisibilityListeners = null;
    }
  };
};

/** Hidden web tabs retain their snapshot but do not own foreground remote work. */
export function useDocumentVisibility(): boolean {
  return useSyncExternalStore(
    subscribeToDocumentVisibility,
    readDocumentVisibility,
    () => true
  );
}
