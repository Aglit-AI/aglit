import * as fs from 'fs';
import * as path from 'path';
import { parseSessionConfigPayload } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';

/**
 * True for a chat the handoff receiver staged for a reassigned task.
 *
 * The receiver writes session-config.json and imports the conversation into the
 * provider's native history. It writes no Aglit timeline entry, so a timeline
 * check alone reports the handed-off chat as missing and the first send fails.
 * The session directory is named after the handoff request, and only the
 * receiver records that request as `reassignedFrom.requestId`.
 */
export const isStagedHandoffSession = (sessionPath: string): boolean => {
  try {
    const raw = fs.readFileSync(path.join(sessionPath, 'session-config.json'), 'utf8');
    const { value: config } = parseSessionConfigPayload<{
      sessionId?: unknown;
      reassignedFrom?: { requestId?: unknown };
    }>(raw);
    const requestId = config?.reassignedFrom?.requestId;
    const sessionId = path.basename(sessionPath);
    return (
      typeof requestId === 'string' &&
      requestId.length > 0 &&
      requestId === sessionId &&
      config?.sessionId === sessionId
    );
  } catch {
    return false;
  }
};
