import { useEffect, useState } from 'react';

import { getRuntimeAPI } from '../../../api/runtime-api';
import { chatStarIdentity, useChatStars } from '../../../hooks/useChatStars';
import { ChatStarButton } from './ChatStarButton';

const NO_SUMMARIES: Parameters<typeof useChatStars>[1] = [];

export function ChatHeaderStar({
  title,
  deviceId,
  employeeId,
  sessionId,
  defaultStarred,
  inverted = false,
}: {
  title: string;
  deviceId?: string | null;
  employeeId: string;
  sessionId?: string | null;
  defaultStarred?: boolean;
  inverted?: boolean;
}) {
  const ref = deviceId && employeeId && sessionId ? { deviceId, employeeId, sessionId } : null;
  const stars = useChatStars(Boolean(ref), NO_SUMMARIES, { deviceId }, false);
  const [sessionDefault, setSessionDefault] = useState<{ key: string; starred: boolean } | null>(
    null
  );
  const key = ref ? chatStarIdentity(ref) : '';
  const choice = stars.choices.find(choice => chatStarIdentity(choice) === key);
  const hasChoice = Boolean(choice);
  useEffect(() => {
    if (!stars.ready || !deviceId || !sessionId || defaultStarred !== undefined || hasChoice)
      return;
    let cancelled = false;
    void getRuntimeAPI()
      .getChat(
        sessionId,
        employeeId,
        { includeMessages: false, includeToolExecutions: false },
        deviceId
      )
      .then(response => {
        const chat = response.conversation;
        if (!cancelled && chat)
          setSessionDefault({ key, starred: chat.sessionContext?.defaultStarred === true });
      })
      .catch(() => {
        /* Failed metadata reads never grant access. */
      });
    return () => {
      cancelled = true;
    };
  }, [stars.ready, deviceId, sessionId, employeeId, defaultStarred, hasChoice, key]);
  if (!ref) return null;
  const starred =
    choice?.starred ?? defaultStarred ?? (sessionDefault?.key === key && sessionDefault.starred);
  const defaultReady = hasChoice || defaultStarred !== undefined || sessionDefault?.key === key;
  return (
    <span
      className="inline-flex shrink-0"
      style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
    >
      <ChatStarButton
        compact
        inverted={inverted}
        title={title}
        starred={starred}
        disabled={!stars.ready || !defaultReady || stars.pending.includes(key)}
        onToggle={() => {
          void stars.setStarred(ref, !starred);
        }}
      />
      {stars.error ? (
        <span role="alert" className="sr-only">
          {stars.error}
        </span>
      ) : null}
    </span>
  );
}
