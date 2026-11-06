import { useMemo } from 'react';

interface SendOptions {
  source?: string;
  sessionId?: string | null;
  employeeId?: string | null;
}

interface UseConversationPipelineOptions {
  serverLoopEnabled: boolean;
  ensureSessionForVoice: () => Promise<string | null>;
  sendTextMessageViaWs: (text: string, sessionId?: string) => Promise<void> | void;
}

interface ConversationPipelineDependencies {
  isEnabled: () => boolean;
  getSessionId: (sessionIdOverride?: string | null) => Promise<string | null>;
  sendText: (
    text: string,
    context: { sessionId: string; employeeId?: string | null }
  ) => Promise<void> | void;
  logPrefix?: string;
}

export function createConversationPipeline({
  isEnabled,
  getSessionId,
  sendText,
  logPrefix = 'ConversationPipeline',
}: ConversationPipelineDependencies) {
  const lastDispatchBySession = new Map<string, { text: string; timestamp: number }>();

  const sendUserText = async (rawText: string, options: SendOptions = {}) => {
    const text = rawText.trim();
    if (!text) {
      return;
    }

    if (!isEnabled()) {
      console.warn(`[${logPrefix}] Send skipped: server loop disabled`, {
        source: options.source,
      });
      return;
    }

    const resolvedSessionId = options.sessionId ?? (await getSessionId(options.sessionId ?? null));
    if (!resolvedSessionId) {
      console.warn(`[${logPrefix}] Send skipped: no session available`, {
        source: options.source,
      });
      return;
    }

    const now = Date.now();
    const lastDispatch = lastDispatchBySession.get(resolvedSessionId);
    if (lastDispatch && lastDispatch.text === text && now - lastDispatch.timestamp < 1200) {
      console.log(`[${logPrefix}] Skipping duplicate send`, {
        source: options.source,
        text,
        sessionId: resolvedSessionId,
      });
      return;
    }
    lastDispatchBySession.set(resolvedSessionId, { text, timestamp: now });

    try {
      await Promise.resolve(
        sendText(text, { sessionId: resolvedSessionId, employeeId: options.employeeId ?? null })
      );
      console.log(`[${logPrefix}] Dispatched text`, {
        source: options.source,
        sessionId: resolvedSessionId,
      });
    } catch (err) {
      console.error(`[${logPrefix}] Failed to send text`, err);
    }
  };

  return { sendUserText };
}

export function useConversationPipeline({
  serverLoopEnabled,
  ensureSessionForVoice,
  sendTextMessageViaWs,
}: UseConversationPipelineOptions) {
  const pipeline = useMemo(
    () =>
      createConversationPipeline({
        isEnabled: () => serverLoopEnabled,
        getSessionId: async () => ensureSessionForVoice(),
        sendText: (text, { sessionId }) => sendTextMessageViaWs(text, sessionId),
      }),
    [ensureSessionForVoice, sendTextMessageViaWs, serverLoopEnabled]
  );

  return { sendUserText: pipeline.sendUserText };
}
