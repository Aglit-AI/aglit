import { useSyncExternalStore } from 'react';

export const BROWSER_AUTOMATION_ACTIVITY_EVENT = 'aglitBrowserAutomationActivity';
export const BROWSER_AUTOMATION_ACTIVITY_LEASE_MS = 30_000;

const BROWSER_AUTOMATION_INDICATOR_ID = '__aglit_action_indicator_root__';
const BROWSER_AUTOMATION_INDICATOR_VISIBLE_CLASS = 'aglit-action-indicator-visible';

let automationActivityLeaseExpiresAt = 0;
let automationActivityLeaseTimer: number | null = null;

const hasActiveBrowserAutomationIndicator = (): boolean => {
  if (typeof document === 'undefined') {
    return false;
  }
  return Boolean(
    document
      .getElementById(BROWSER_AUTOMATION_INDICATOR_ID)
      ?.classList.contains(BROWSER_AUTOMATION_INDICATOR_VISIBLE_CLASS)
  );
};

const readDocumentVisibility = (): boolean =>
  typeof document === 'undefined' ||
  document.visibilityState !== 'hidden' ||
  hasActiveBrowserAutomationIndicator() ||
  Date.now() < automationActivityLeaseExpiresAt;

const visibilitySubscribers = new Set<() => void>();
let removeVisibilityListeners: (() => void) | null = null;

const notifyVisibilitySubscribers = () => {
  visibilitySubscribers.forEach(subscriber => subscriber());
};

const renewAutomationActivityLease = () => {
  automationActivityLeaseExpiresAt = Date.now() + BROWSER_AUTOMATION_ACTIVITY_LEASE_MS;
  if (automationActivityLeaseTimer !== null) {
    window.clearTimeout(automationActivityLeaseTimer);
  }
  automationActivityLeaseTimer = window.setTimeout(() => {
    automationActivityLeaseTimer = null;
    notifyVisibilitySubscribers();
  }, BROWSER_AUTOMATION_ACTIVITY_LEASE_MS);
  notifyVisibilitySubscribers();
};

const subscribeToDocumentVisibility = (subscriber: () => void): (() => void) => {
  visibilitySubscribers.add(subscriber);
  if (typeof document !== 'undefined' && removeVisibilityListeners === null) {
    document.addEventListener('visibilitychange', notifyVisibilitySubscribers);
    window.addEventListener('pageshow', notifyVisibilitySubscribers);
    window.addEventListener(BROWSER_AUTOMATION_ACTIVITY_EVENT, renewAutomationActivityLease);
    const automationIndicatorObserver = new MutationObserver(() => {
      if (hasActiveBrowserAutomationIndicator()) {
        renewAutomationActivityLease();
      }
    });
    automationIndicatorObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
      childList: true,
      subtree: true,
    });
    removeVisibilityListeners = () => {
      document.removeEventListener('visibilitychange', notifyVisibilitySubscribers);
      window.removeEventListener('pageshow', notifyVisibilitySubscribers);
      window.removeEventListener(BROWSER_AUTOMATION_ACTIVITY_EVENT, renewAutomationActivityLease);
      automationIndicatorObserver.disconnect();
      if (automationActivityLeaseTimer !== null) {
        window.clearTimeout(automationActivityLeaseTimer);
        automationActivityLeaseTimer = null;
      }
      automationActivityLeaseExpiresAt = 0;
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

/** Hidden web tabs retain their snapshot unless an explicit browser-automation lease is active. */
export function useDocumentVisibility(): boolean {
  return useSyncExternalStore(subscribeToDocumentVisibility, readDocumentVisibility, () => true);
}
