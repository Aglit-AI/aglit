import { useEffect, useState } from 'react';
import { getRuntimeAPI } from '../../../api/runtime-api';
import { chatStarIdentity, useChatStars } from '../../../hooks/useChatStars';
import { ChatStarButton } from './ChatStarButton';

const NO_SUMMARIES: Parameters<typeof useChatStars>[1] = [];

export function ChatHeaderStar({
  title,
  workspaceId,
  deviceId,
  agentId,
  sessionId,
  defaultStarred,
}: {
  title: string;
  workspaceId?: string | null;
  deviceId?: string | null;
  agentId: string;
  sessionId?: string | null;
  defaultStarred?: boolean;
}) {
  const ref =
    workspaceId && deviceId && agentId && sessionId
      ? { workspaceId, deviceId, agentId, sessionId }
      : null;
  const stars = useChatStars(Boolean(ref), NO_SUMMARIES, { workspaceId, deviceId }, false);
  const [sessionDefault, setSessionDefault] = useState<{ key: string; starred: boolean } | null>(
    null,
  );
  const key = ref ? chatStarIdentity(ref) : '';
  const choice = stars.choices.find((choice) => chatStarIdentity(choice) === key);
  const hasChoice = Boolean(choice);
  useEffect(() => {
    if (
      !stars.ready ||
      !workspaceId ||
      !deviceId ||
      !sessionId ||
      defaultStarred !== undefined ||
      hasChoice
    )
      return;
    let cancelled = false;
    void getRuntimeAPI()
      .getChat(
        sessionId,
        agentId,
        { includeMessages: false, includeToolExecutions: false },
        workspaceId,
        deviceId,
      )
      .then((response) => {
        const chat = response.conversation ?? response.chat;
        if (!cancelled && chat)
          setSessionDefault({ key, starred: chat.sessionContext?.defaultStarred === true });
      })
      .catch(() => {
        /* Failed metadata reads never grant access. */
      });
    return () => {
      cancelled = true;
    };
  }, [stars.ready, workspaceId, deviceId, sessionId, agentId, defaultStarred, hasChoice, key]);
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
