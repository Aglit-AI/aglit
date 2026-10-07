import type { Response } from 'express';

export function sendTimedChatDetailResponse(
  res: Response,
  sessionId: string,
  startedAtMs: number,
  conversation: unknown
): Response {
  const hydratedAtMs = Date.now();
  const traceId = `${sessionId.slice(0, 8)}-${startedAtMs}`;
  let jsonReturnedAtMs = hydratedAtMs;
  const report = (event: 'finish' | 'close') => {
    const now = Date.now();
    const contentLength = res.getHeader('Content-Length');
    const responseBytes = Number(contentLength) || 0;
    if (event === 'finish' && now - startedAtMs < 500 && responseBytes < 131072) {
      return;
    }
    console.log(
      `[ChatDetailLatency] trace=${traceId} event=${event} hydrateMs=${hydratedAtMs - startedAtMs} jsonMs=${jsonReturnedAtMs - hydratedAtMs} finishMs=${now - jsonReturnedAtMs} totalMs=${now - startedAtMs} bytes=${contentLength ?? 'unknown'} status=${res.statusCode}`
    );
  };
  res.once('finish', () => report('finish'));
  res.once('close', () => {
    if (!res.writableFinished) report('close');
  });
  const response = res.json({ success: true, conversation });
  jsonReturnedAtMs = Date.now();
  return response;
}
