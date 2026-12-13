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

export const readDocumentVisibility = (): boolean => {
  if (typeof document === 'undefined') return true;
  const nativeState = (window as Window & { __AGLIT_MOBILE_APP_STATE__?: string })
    .__AGLIT_MOBILE_APP_STATE__;
  if (nativeState) return nativeState === 'active';
  return document.visibilityState !== 'hidden' || Date.now() < automationActivityLeaseExpiresAt;
};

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

export const subscribeToDocumentVisibility = (subscriber: () => void): (() => void) => {
  visibilitySubscribers.add(subscriber);
  if (typeof document !== 'undefined' && removeVisibilityListeners === null) {
    document.addEventListener('visibilitychange', notifyVisibilitySubscribers);
    window.addEventListener('pageshow', notifyVisibilitySubscribers);
    window.addEventListener('aglitMobileAppStateChange', notifyVisibilitySubscribers);
    // Native visibility is determined by the app lifecycle. Browser automation
    // leases cannot affect it, so avoid observing the entire WebView on every render.
    let automationIndicatorObserver: MutationObserver | undefined;
    if (typeof (window as Window & { __AGLIT_MOBILE_APP_STATE__?: string }).__AGLIT_MOBILE_APP_STATE__ !== 'string') {
      window.addEventListener(BROWSER_AUTOMATION_ACTIVITY_EVENT, renewAutomationActivityLease);
      let indicatorWasActive = false;
      const observeIndicatorActivity = () => {
        const indicatorIsActive = hasActiveBrowserAutomationIndicator();
        // A stale indicator and unrelated rendering must not renew a hidden tab's
        // lease forever. New explicit activity or a new indicator appearance does.
        if (indicatorIsActive && !indicatorWasActive) {
          renewAutomationActivityLease();
        }
        indicatorWasActive = indicatorIsActive;
      };
      automationIndicatorObserver = new MutationObserver(observeIndicatorActivity);
      automationIndicatorObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class'],
        childList: true,
        subtree: true,
      });
      observeIndicatorActivity();
    }
    removeVisibilityListeners = () => {
      document.removeEventListener('visibilitychange', notifyVisibilitySubscribers);
      window.removeEventListener('pageshow', notifyVisibilitySubscribers);
      window.removeEventListener('aglitMobileAppStateChange', notifyVisibilitySubscribers);
      window.removeEventListener(BROWSER_AUTOMATION_ACTIVITY_EVENT, renewAutomationActivityLease);
      automationIndicatorObserver?.disconnect();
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
