import type { Response } from 'express';
import { listLivePublisherPresence, subscribePublisherPresence } from './publisher-presence-store';

/** The existing authenticated GET boundary also owns discovery subscriptions. */
export const streamPublisherPresence = (
  res: Response,
  streamId?: string,
  localDeviceId?: string
): void => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  let closed = false;
  const send = () => {
    if (closed) return;
    const publishers = listLivePublisherPresence(streamId).filter(
      (record) => !localDeviceId || record.deviceId === localDeviceId
    );
    if (!res.write(`event: snapshot\ndata: ${JSON.stringify({ publishers })}\n\n`)) close();
  };
  const unsubscribe = subscribePublisherPresence(send);
  const expiry = setTimeout(() => close(), 30_000);
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(expiry);
    unsubscribe();
    res.off('close', close);
    res.off('error', close);
    res.end();
  };
  res.on('close', close);
  res.on('error', close);
  send();
};
