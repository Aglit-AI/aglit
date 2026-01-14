import { useCallback, useRef } from 'react';

interface SendOptions {
  source?: string;
}

interface UseConversationPipelineOptions {
  isVoiceMode: boolean;
  serverLoopEnabled: boolean;
  ensureSessionForVoice: () => Promise<string | null>;
  sendTextMessageViaWs: (text: string) => Promise<void> | void;
}

export function useConversationPipeline({
  isVoiceMode,
  serverLoopEnabled,
  ensureSessionForVoice,
  sendTextMessageViaWs,
}: UseConversationPipelineOptions) {
  const lastDispatchRef = useRef<{ text: string; timestamp: number } | null>(null);

  const sendUserText = useCallback(
    async (rawText: string, options: SendOptions = {}) => {
      const text = rawText.trim();
      if (!text) {
        return;
      }

      if (!serverLoopEnabled) {
        console.warn('[ConversationPipeline] Send skipped: server loop disabled', {
          source: options.source,
        });
        return;
      }

      if (isVoiceMode) {
        const ensuredSessionId = await ensureSessionForVoice();
        if (!ensuredSessionId) {
          console.warn('[ConversationPipeline] Send skipped: no session available', {
            source: options.source,
          });
          return;
        }
      }

      const now = Date.now();
      const lastDispatch = lastDispatchRef.current;
      if (lastDispatch && lastDispatch.text === text && now - lastDispatch.timestamp < 1200) {
        console.log('[ConversationPipeline] Skipping duplicate send', {
          source: options.source,
          text,
        });
        return;
      }
      lastDispatchRef.current = { text, timestamp: now };

      try {
        await Promise.resolve(sendTextMessageViaWs(text));
        console.log('[ConversationPipeline] Dispatched text to voice WS', {
          source: options.source,
        });
      } catch (err) {
        console.error('[ConversationPipeline] Failed to send text via voice WS', err);
      }
    },
    [ensureSessionForVoice, isVoiceMode, sendTextMessageViaWs, serverLoopEnabled]
  );

  return { sendUserText };
}
