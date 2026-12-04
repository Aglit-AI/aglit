import type { Response } from 'express';

export function sendTimedChatDetailResponse(
  res: Response,
  sessionId: string,
  startedAtMs: number,
  conversation: unknown
): Response {
  // Authenticated SDK/IPC responses serialize JSON without HTTP lifecycle hooks.
  if (!res.locals || typeof res.once !== 'function' || typeof res.getHeader !== 'function') {
    return res.json({ success: true, conversation });
  }
  const hydratedAtMs = Date.now();
  const traceId = `${sessionId.slice(0, 8)}-${startedAtMs}`;
  res.locals.chatDetailTraceId = traceId;
  if (typeof res.append === 'function') {
    res.append('Server-Timing', `desktop_chat;dur=${Math.max(0, hydratedAtMs - startedAtMs)}`);
  }
  let jsonReturnedAtMs: number | null = null;
  const pendingCompletion: {
    current: { event: 'finish' | 'close'; atMs: number } | null;
  } = { current: null };
  const report = (event: 'finish' | 'close', atMs: number) => {
    if (jsonReturnedAtMs === null) {
      pendingCompletion.current = { event, atMs };
      return;
    }
    const contentLength = res.getHeader('Content-Length');
    const responseBytes = Number(contentLength) || 0;
    if (event === 'finish' && atMs - startedAtMs < 500 && responseBytes < 131072) {
      return;
    }
    console.log(
      `[ChatDetailLatency] trace=${traceId} event=${event} hydrateMs=${hydratedAtMs - startedAtMs} jsonMs=${jsonReturnedAtMs - hydratedAtMs} finishMs=${Math.max(0, atMs - jsonReturnedAtMs)} totalMs=${atMs - startedAtMs} bytes=${contentLength ?? 'unknown'} status=${res.statusCode}`
    );
  };
  res.once('finish', () => report('finish', Date.now()));
  res.once('close', () => {
    if (!res.writableFinished) report('close', Date.now());
  });
  const response = res.json({ success: true, conversation });
  jsonReturnedAtMs = Date.now();
  if (pendingCompletion.current) {
    report(pendingCompletion.current.event, pendingCompletion.current.atMs);
  }
  return response;
}
