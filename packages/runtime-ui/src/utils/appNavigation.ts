import { withNextHistoryDepth } from './appHistoryDepth';
import { buildEmployeeChatPath } from '@aglit-ai/types';
import { isLocalDesktopRoute, matchRemoteRoute } from '../config/remote-route-paths';

export function buildAppChatUrl(employeeId: string, sessionId: string): string {
  const route = matchRemoteRoute(window.location.pathname, window.location.search);
  const scope = window.history.state?.aglitRemoteRouteScope;
  const deviceId = route.deviceId ?? (scope?.employeeId === route.employeeId ? scope?.deviceId : null);
  // Source Desktop shares Vite's asset base, but nested paths below that base
  // are Console routes. Keep its exact local entry and select the chat by query.
  const localDevEntry = import.meta.env.DEV && import.meta.env.BASE_URL !== '/' &&
    window.location.pathname === import.meta.env.BASE_URL &&
    isLocalDesktopRoute(window.location.pathname);
  const url = new URL(route.matched
    ? buildEmployeeChatPath(employeeId, { sessionId, deviceId: route.employeeId === employeeId ? null : deviceId })
    : localDevEntry ? import.meta.env.BASE_URL : '/chat', window.location.origin);
  if (!route.matched) {
    url.searchParams.set('employeeId', employeeId);
    url.searchParams.set('sessionId', sessionId);
    if (localDevEntry) url.searchParams.set('view', 'chat');
  }
  return url.href;
}

// Only routes owned by the mounted chat/tasks shell are eligible. Authentication,
// invitations, checkout, downloads and arbitrary same-origin pages keep normal navigation.
export function navigateWithinApp(href: string): boolean {
  if (typeof window === 'undefined' ||
    !document.querySelector('[data-aglit-app-navigation-shell="true"]')) return false;
  let target: URL;
  try { target = new URL(href, window.location.href); } catch { return false; }
  if (target.origin !== window.location.origin || target.username || target.password) return false;
  const route = matchRemoteRoute(target.pathname, target.search);
  const primaryRoute = route.matched && ['home', 'new-chat', 'chat', 'tasks', 'computer', 'terminal'].includes(route.page);
  const localRoute = ['/', '/chat', '/tasks'].includes(target.pathname) ||
    (import.meta.env.DEV && target.pathname === import.meta.env.BASE_URL &&
      isLocalDesktopRoute(target.pathname));
  if (!primaryRoute && !localRoute) return false;
  if ([...target.searchParams.keys()].some(key =>
    !['employeeId', 'deviceId', 'sessionId', 'mode', 'taskId', 'view', 'client', 'fullScreen', 'desktopFullscreen'].includes(key)
  )) return false;
  const next = target.pathname + target.search + target.hash;
  if (next === window.location.pathname + window.location.search + window.location.hash) return true;
  // Do not carry the previous chat's route scope into the destination history entry.
  const { aglitRemoteRouteScope: _previousScope, ...previousState } = window.history.state ?? {};
  const state = withNextHistoryDepth(previousState);
  window.history.pushState(state, '', next);
  runRouteTransition(() => window.dispatchEvent(new PopStateEvent('popstate', { state })));
  return true;
}

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

/**
 * Cross-fade an in-app route change while the header stays fixed. Callers
 * update the URL first (synchronously); `update` notifies the routers, and the
 * transition waits two frames for them to paint the destination.
 */
export function runRouteTransition(update: () => void): void {
  const doc = typeof document === 'undefined' ? null : document as Document & {
    startViewTransition?: (callback: () => void | Promise<void>) => { finished: Promise<void> };
  };
  if (!doc?.startViewTransition || doc.visibilityState === 'hidden' || prefersReducedMotion()) {
    update();
    return;
  }
  const root = doc.documentElement;
  root.classList.add('aglit-route-transition');
  try {
    const transition = doc.startViewTransition(() => {
      update();
      return new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    void transition.finished.finally(() => root.classList.remove('aglit-route-transition'));
  } catch {
    root.classList.remove('aglit-route-transition');
    update();
  }
}

/** Last-resort handling for primary app anchors without their own route handler. */
export function installAppNavigationInterceptor(): () => void {
  const click = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey ||
      event.shiftKey || event.altKey) return;
    const anchor = event.target instanceof Element
      ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
    if (!anchor || anchor.getAttribute('href')?.startsWith('#') ||
      anchor.hasAttribute('download') || anchor.relList.contains('external') ||
      (anchor.target && anchor.target !== '_self')) return;
    if (navigateWithinApp(anchor.href)) event.preventDefault();
  };
  // Bubble phase preserves component handlers, including existing chat-dock navigation.
  const nativeRoute = (event: Event) => {
    const href = event instanceof CustomEvent ? event.detail : null;
    if (typeof href === 'string') navigateWithinApp(href);
  };
  document.addEventListener('click', click);
  window.addEventListener('aglit:navigate-within-app', nativeRoute);
  return () => {
    document.removeEventListener('click', click);
    window.removeEventListener('aglit:navigate-within-app', nativeRoute);
  };
}
