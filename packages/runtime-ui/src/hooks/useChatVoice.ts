import { useOAuthRealtimeVoice, type UseOAuthRealtimeVoiceOptions } from './useOAuthRealtimeVoice';
import { useLocalSpeechAvailability, useLocalSpeechVoice } from './useLocalSpeechVoice';

/** Keep native Codex voice intact; explicitly configured speech endpoints work with any chat model. */
export function useChatVoice(options: UseOAuthRealtimeVoiceOptions) {
  const local = useLocalSpeechAvailability();
  const nativeVoice = useOAuthRealtimeVoice({ ...options, disabled: options.disabled || local });
  const localVoice = useLocalSpeechVoice({ ...options, disabled: options.disabled || !local });
  return local ? localVoice : nativeVoice;
}
