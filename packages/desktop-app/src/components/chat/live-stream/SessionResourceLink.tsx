import { type ReactNode, useRef, useState } from 'react';

import { useFocusedLiveStreamStore } from '../../../stores/focusedLiveStreamStore';
import {
  isDesktopStream,
  isTerminalStream,
  useLiveStreamStore,
} from '../../../stores/liveStreamStore';
import { focusLiveStreamPreviewTarget } from '../tool-previews/preview-focus';
import { parseSessionResourceUri } from './sessionResourceUri';

export interface SessionResourceScope {
  agentId: string;
  sessionId: string;
  workspaceId?: string;
}

export function SessionResourceLink({
  href,
  scope,
  children,
}: {
  href: string;
  scope?: SessionResourceScope;
  children?: ReactNode;
}) {
  const busy = useRef(false);
  const [status, setStatus] = useState('');
  const activate = async () => {
    if (busy.current) return;
    const reference = parseSessionResourceUri(href);
    if (
      !scope ||
      !reference ||
      reference.agentId !== scope.agentId ||
      reference.sessionId !== scope.sessionId
    ) {
      setStatus('This resource is not available in this conversation.');
      return;
    }
    const stream = useLiveStreamStore.getState().streams[scope.sessionId]?.[reference.streamId];
    if (
      !stream ||
      stream.agentId !== scope.agentId ||
      (stream.sessionId && stream.sessionId !== scope.sessionId)
    ) {
      setStatus('This live resource is no longer available.');
      return;
    }
    busy.current = true;
    setStatus('');
    useFocusedLiveStreamStore.getState().focusStream({
      sessionId: scope.sessionId,
      streamId: stream.streamId,
      source: 'session_resource_link',
    });
    window.dispatchEvent(
      new CustomEvent(`aglit-session-event-${scope.sessionId}`, {
        detail: { type: 'live_stream_expand', streamId: stream.streamId },
      })
    );
    try {
      // PTYs and displays are controlled in the selected surface; neither needs
      // a replacement terminal, a new capture, or an OS window raise.
      if (isTerminalStream(stream) || isDesktopStream(stream)) return;
      const focused = await focusLiveStreamPreviewTarget({ stream, ...scope });
      if (!focused) setStatus('Stream selected; its window is not available to focus.');
    } catch {
      setStatus('Stream selected, but its window could not be brought to the front.');
    } finally {
      busy.current = false;
    }
  };
  return (
    <span data-prevent-assistant-dialog>
      <a
        href={href}
        className="text-sky-600 underline underline-offset-2 rounded-sm focus-visible:ring-2 focus-visible:ring-sky-500"
        onClick={event => {
          event.preventDefault();
          event.stopPropagation();
          void activate();
        }}
      >
        {children}
      </a>
      {status ? (
        <span role="status" className="ml-1 text-xs text-neutral-500">
          {status}
        </span>
      ) : null}
    </span>
  );
}
