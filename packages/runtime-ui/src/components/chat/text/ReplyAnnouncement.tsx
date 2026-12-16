import { useEffect, useRef, useState } from 'react';

type ReplyProps = {
  sessionId: string;
  visible: boolean;
  messageKey: string | null;
  timestamp: number | null | undefined;
  finalText: string;
  author: string;
};

// Mount an empty region before the first update. Hydrated history stays silent.
export function ReplyAnnouncement({
  sessionId, visible, messageKey, timestamp, finalText, author,
}: ReplyProps) {
  const last = useRef({ sessionId, since: Date.now(), messageKey });
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    const previous = last.current;
    if (!visible || previous.sessionId !== sessionId) {
      last.current = { sessionId, since: Date.now(), messageKey };
      setAnnouncement('');
      return;
    }
    if (!finalText || !messageKey) {
      setAnnouncement('');
      return;
    }
    if (messageKey === previous.messageKey) return;
    previous.messageKey = messageKey;
    if (timestamp == null || !Number.isFinite(timestamp) || timestamp < previous.since) return;
    setAnnouncement(`${author}: ${finalText}`);
  }, [sessionId, visible, messageKey, timestamp, finalText, author]);

  return <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
    {visible && last.current.sessionId === sessionId ? announcement : ''}
  </div>;
}
