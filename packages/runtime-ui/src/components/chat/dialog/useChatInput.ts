import { useMemo } from 'react';

import { useChatInputQueue } from './useChatInputQueue';
import { useChatInputStream } from './useChatInputStream';

export const useChatInput = (params: any) => {
  const rawParams = params ?? {};
  const runtime = {
    ...rawParams,
    ...(rawParams.config ?? {}),
    ...(rawParams.state ?? {}),
    ...(rawParams.refs ?? {}),
    ...(rawParams.actions ?? {}),
    ...(rawParams.helpers ?? {}),
  } as any;

  const effectiveStreamPreferences = useMemo(
    () => ({
      app: Boolean(runtime.streamPreferences?.app),
      desktop: Boolean(runtime.streamPreferences?.desktop),
      browser: Boolean(runtime.streamPreferences?.browser),
      terminal: Boolean(runtime.streamPreferences?.terminal),
    }),
    [
      runtime.streamPreferences?.app,
      runtime.streamPreferences?.browser,
      runtime.streamPreferences?.desktop,
      runtime.streamPreferences?.terminal,
    ]
  );

  const { queueMessageToSession, appendQueuedMessageLocally } = useChatInputQueue(runtime);
  const { handleStream } = useChatInputStream(
    runtime,
    effectiveStreamPreferences,
    queueMessageToSession
  );

  return {
    handleStream,
    queueMessageToSession,
    appendQueuedMessageLocally,
  };
};
