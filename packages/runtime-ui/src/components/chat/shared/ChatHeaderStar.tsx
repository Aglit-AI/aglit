import { readChatStarMetadata } from '../../../hooks/chatStarMetadata';
import { useEffect, useState } from 'react';

import { chatStarIdentity, findChatStarChoice, useChatStars } from '../../../hooks/useChatStars';
import { Star } from 'lucide-react';
import { isDeviceOncall } from '../new-chat/AskOncallButton';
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
  const stars = useChatStars(Boolean(ref), NO_SUMMARIES, { deviceId, employeeId, sessionId }, false);
  const [sessionDefault, setSessionDefault] = useState<{ key: string; starred: boolean } | null>(
    null
  );
  const key = ref ? chatStarIdentity(ref) : '';
  const choice = ref ? findChatStarChoice(ref, stars.choices) : undefined;
  const pendingKey = choice ? chatStarIdentity(choice) : key;
  const hasChoice = Boolean(choice);
  useEffect(() => {
    if (!stars.ready || !deviceId || !sessionId || defaultStarred !== undefined || hasChoice)
      return;
    let cancelled = false;
    void readChatStarMetadata({ deviceId, employeeId, sessionId })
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
  if (isDeviceOncall(ref.sessionId)) {
    return <span className="grid h-6 w-6 place-items-center" title="Always starred" data-chat-header-starred="true">
      <Star size={14} aria-label="Always starred" className="fill-amber-500 text-amber-500" />
    </span>;
  }
  const starred =
    choice?.starred ?? defaultStarred ?? (sessionDefault?.key === key && sessionDefault.starred);
  const defaultReady = hasChoice || defaultStarred !== undefined || sessionDefault?.key === key;
  return (
    <span
      className="inline-flex shrink-0"
      data-chat-header-starred={starred}
      style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
    >
      <ChatStarButton
        compact
        inverted={inverted}
        title={title}
        starred={starred}
        disabled={
          !stars.ready ||
          !defaultReady ||
          stars.pending.includes(key) ||
          stars.pending.includes(pendingKey)
        }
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
