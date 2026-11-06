const LATEST_NOTIFICATION_URL = '/api/users/me/push/notifications/latest';
const DEFAULT_ICON_URL = '/logo-icon.png';

const buildScopedChatUrl = (deviceId, workspaceId, sessionId, search = '') => {
  if (!deviceId || !sessionId) {
    return '';
  }
  return `/devices/${encodeURIComponent(deviceId)}/chats/${encodeURIComponent(sessionId)}${search}`;
};

const buildNotificationUrl = data => {
  if (!data || typeof data !== 'object') {
    return '/';
  }
  const deepLink = typeof data.deepLink === 'string' ? data.deepLink : '';
  if (
    deepLink.startsWith('/') ||
    deepLink.startsWith('https://') ||
    deepLink.startsWith('http://')
  ) {
    return deepLink;
  }
  if (deepLink.startsWith('aglit-ai://')) {
    try {
      const parsed = new URL(deepLink);
      const pathParts = parsed.pathname
        .split('/')
        .filter(Boolean)
        .map(part => decodeURIComponent(part));
      if (parsed.hostname === 'employees' && pathParts[1] === 'chats') {
        const scopedUrl = buildScopedChatUrl(
          pathParts[0],
          data.workspaceId,
          pathParts[2],
          parsed.search
        );
        if (scopedUrl) {
          return scopedUrl;
        }
      }
      if (
        parsed.hostname === 'devices' &&
        pathParts[1] === 'workspaces' &&
        pathParts[3] === 'chats'
      ) {
        const scopedUrl = buildScopedChatUrl(
          pathParts[0],
          pathParts[2],
          pathParts[4],
          parsed.search
        );
        if (scopedUrl) {
          return scopedUrl;
        }
      }
    } catch (error) {
      console.warn('[AglitWebPush] Ignoring malformed notification deep link', error);
    }
  }
  const deviceId = typeof data.deviceId === 'string' ? data.deviceId.trim() : '';
  const workspaceId = typeof data.workspaceId === 'string' ? data.workspaceId.trim() : '';
  const employeeId = typeof data.employeeId === 'string' ? data.employeeId : '';
  const sessionId = typeof data.sessionId === 'string' ? data.sessionId.trim() : '';
  const scopedUrl = buildScopedChatUrl(deviceId, workspaceId, sessionId);
  if (scopedUrl) {
    return scopedUrl;
  }
  if (employeeId && sessionId) {
    return `/agents/${encodeURIComponent(employeeId)}/chats/${encodeURIComponent(sessionId)}`;
  }
  return '/';
};

const fetchLatestNotification = async () => {
  const response = await fetch(LATEST_NOTIFICATION_URL, {
    credentials: 'include',
    cache: 'no-store',
  });
  if (!response.ok) {
    throw new Error(`Latest notification fetch failed: ${response.status}`);
  }
  const payload = await response.json();
  return payload && typeof payload === 'object' ? payload.notification : null;
};

const parsePushNotification = event => {
  try {
    const payload = event.data?.json?.();
    if (!payload || typeof payload !== 'object') {
      return null;
    }
    return {
      ...payload,
      createdAt:
        typeof payload.data?.createdAt === 'string' && payload.data.createdAt.trim()
          ? payload.data.createdAt
          : typeof payload.createdAt === 'string' && payload.createdAt.trim()
            ? payload.createdAt
            : new Date().toISOString(),
    };
  } catch (error) {
    console.warn('[AglitWebPush] Failed to parse push payload', error);
    return null;
  }
};

const getWindowClients = () => self.clients.matchAll({ type: 'window', includeUncontrolled: true });

const postToVisibleClients = async notification => {
  const windowClients = await getWindowClients();
  let posted = false;
  for (const client of windowClients) {
    if (client.visibilityState === 'visible') {
      client.postMessage({
        type: 'aglit:task-notification',
        notification,
      });
      posted = true;
    }
  }
  return posted;
};

self.addEventListener('push', event => {
  event.waitUntil(
    (async () => {
      let notification = null;
      const pushedNotification = parsePushNotification(event);
      try {
        const latest = await fetchLatestNotification();
        const pushedEventId = pushedNotification?.data?.eventId;
        // The user-global latest record may belong to another concurrent chat.
        // Never replace a canonical event with an unrelated newer notification.
        notification =
          pushedEventId && latest?.data?.eventId !== pushedEventId ? pushedNotification : latest;
      } catch (error) {
        console.warn('[AglitWebPush] Failed to fetch latest notification', error);
      }
      notification = notification || pushedNotification;

      if (!notification) {
        notification = {
          title: 'Aglit AI',
          body: 'Your task is complete',
          data: {},
        };
      }

      const handledByVisibleClient = await postToVisibleClients(notification);
      if (handledByVisibleClient) {
        return;
      }

      const data = notification.data || {};
      const targetUrl = buildNotificationUrl(data);
      await self.registration.showNotification(notification.title || 'Aglit AI', {
        body: notification.body || 'Your task is complete',
        icon: DEFAULT_ICON_URL,
        badge: DEFAULT_ICON_URL,
        image: notification.imageUrl || undefined,
        tag:
          typeof data.sessionId === 'string'
            ? `aglit-session-${data.sessionId}`
            : 'aglit-session-completed',
        renotify: true,
        data: {
          targetUrl,
          notification,
        },
      });
    })()
  );
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const targetUrl = event.notification.data?.targetUrl || '/';
      const absoluteUrl = new URL(targetUrl, self.location.origin).toString();
      const windowClients = await getWindowClients();
      for (const client of windowClients) {
        if ('focus' in client && client.url === absoluteUrl) {
          return client.focus();
        }
      }
      return self.clients.openWindow(absoluteUrl);
    })()
  );
});
