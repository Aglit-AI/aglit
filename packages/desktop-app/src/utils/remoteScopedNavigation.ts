import type { ChatUIMode } from '@aglit-ai/types';

import type { View } from '../stores/pageStore';
import {
  getRemoteWorkspaceIdFromLocation,
  isRemotePublicChatPagePath,
  isRemoteWorkspacePagePath,
} from '../config/api';
import { ROOT_AGENT_ID } from '../components/chat/dialog/types';

const REMOTE_SCOPED_VIEWS = new Set<View>(['new-chat', 'home', 'chat']);

export function isRemoteScopedLocation(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  const chatMode = (window as any).__CHAT_MODE__;
  if (chatMode === 'public' || chatMode === 'user') {
    return true;
  }

  return (
    window.location.pathname.includes('/remote-access/') ||
    isRemoteWorkspacePagePath(window.location.pathname) ||
    isRemotePublicChatPagePath(window.location.pathname)
  );
}

function toSurface(view: View): 'home' | 'chat' | 'new-chat' | null {
  if (view === 'home') {
    return 'home';
  }
  if (view === 'new-chat') {
    return 'new-chat';
  }
  if (view === 'chat') {
    return 'chat';
  }
  return null;
}

function updateUrl(
  mutate: (url: URL) => void,
  options?: {
    replace?: boolean;
  }
): void {
  if (typeof window === 'undefined') {
    return;
  }

  const url = new URL(window.location.href);
  mutate(url);
  const nextUrl = `${url.pathname}${url.search}${url.hash}`;
  if (options?.replace === false) {
    window.history.pushState({}, '', nextUrl);
    window.dispatchEvent(
      new CustomEvent('aglit:remote-url-changed', {
        detail: {
          href: window.location.href,
          replace: false,
        },
      })
    );
    return;
  }
  window.history.replaceState({}, '', nextUrl);
  window.dispatchEvent(
    new CustomEvent('aglit:remote-url-changed', {
      detail: {
        href: window.location.href,
        replace: true,
      },
    })
  );
}

export function getRemoteScopedReferenceIdFromUrl(): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  return getRemoteWorkspaceIdFromLocation();
}

export function syncRemoteScopedUrlForView(view: View): void {
  if (!isRemoteScopedLocation() || !REMOTE_SCOPED_VIEWS.has(view)) {
    return;
  }

  updateUrl(url => {
    const surface = toSurface(view);
    if (surface) {
      url.searchParams.set('surface', surface);
    }
    if (view !== 'chat') {
      url.searchParams.delete('sessionId');
      url.searchParams.delete('agentId');
    }
  });
}

export function navigateToRemoteScopedChatSession(
  sessionId: string,
  options?: {
    mode?: ChatUIMode;
    agentId?: string;
  }
): void {
  if (!isRemoteScopedLocation()) {
    return;
  }

  const trimmedSessionId = sessionId.trim();
  if (!trimmedSessionId) {
    return;
  }

  updateUrl(
    url => {
      url.searchParams.set('surface', 'chat');
      url.searchParams.set('sessionId', trimmedSessionId);
      url.searchParams.set('mode', options?.mode === 'voice' ? 'voice' : 'chat');
      const isWorkspaceScoped =
        isRemoteWorkspacePagePath(url.pathname) || url.searchParams.has('workspaceId');
      const trimmedAgentId = typeof options?.agentId === 'string' ? options.agentId.trim() : '';
      if (!trimmedAgentId) {
        url.searchParams.delete('agentId');
        return;
      }
      if (isWorkspaceScoped && trimmedAgentId === ROOT_AGENT_ID) {
        url.searchParams.delete('agentId');
        return;
      }
      url.searchParams.set('agentId', trimmedAgentId);
    },
    { replace: false }
  );
}
