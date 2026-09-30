import { matchRemoteRoute } from '../config/remote-route-paths';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';

type LinkClick = Pick<
  MouseEvent,
  | 'defaultPrevented'
  | 'metaKey'
  | 'ctrlKey'
  | 'shiftKey'
  | 'altKey'
  | 'button'
  | 'preventDefault'
>;

export const navigateEmployeeChatLink = (
  href: string,
  event: LinkClick,
  target?: string
): boolean => {
  if (
    event.defaultPrevented ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    event.button !== 0 ||
    target ||
    typeof window === 'undefined'
  ) {
    return false;
  }

  let url: URL;
  try {
    url = new URL(href, window.location.href);
  } catch {
    return false;
  }

  const route = url.origin === window.location.origin ? matchRemoteRoute(url.pathname) : null;
  if (
    route?.page !== 'chat' ||
    !route.deviceId ||
    !route.sessionId ||
    url.hash ||
    [...url.searchParams.keys()].some(key => key !== 'workspaceId' && key !== 'mode')
  ) {
    return false;
  }

  event.preventDefault();
  useRemoteRouteStore.getState().pushRoute({
    deviceId: route.deviceId,
    workspaceId: route.workspaceId ?? url.searchParams.get('workspaceId'),
    view: 'chat',
    sessionId: route.sessionId,
    mode: url.searchParams.get('mode') === 'voice' ? 'voice' : 'text',
    agentId: null,
    sessionInitAgentId: null,
  });
  window.requestAnimationFrame(() => {
    document
      .querySelector<HTMLElement>('.aglit-new-chat-drawer')
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  });
  return true;
};