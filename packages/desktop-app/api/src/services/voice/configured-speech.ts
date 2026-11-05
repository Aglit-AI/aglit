import type { RegisteredEndpoint } from '@aglit-ai/types';
import { speakWithCustomEndpoint } from '../tool/first-party-providers/system/tools/custom-tts-bridge';
import { CARTESIA_DEFAULT_VOICE_ID, speak } from './cartesia-speech-service';

/** Read endpoint credentials only on the runtime; the renderer supplies speech text, not a URL. */
export async function synthesizeConfiguredSpeech(
  text: string,
  settings: {
    ttsProvider?: string | null; ttsEndpointId?: string | null;
    ttsModel?: string | null; ttsVoice?: string | null; ttsSpeed?: number | null;
    customEndpoints?: RegisteredEndpoint[];
  },
  voice?: string
): Promise<{ path?: string; error?: string }> {
  if (settings.ttsProvider === 'custom') {
    const endpoint = settings.customEndpoints?.find(item => item.id === settings.ttsEndpointId);
    if (!endpoint || !endpoint.capabilities.includes('tts')) {
      throw Error('Configure an available custom TTS endpoint in Voice settings.');
    }
    return speakWithCustomEndpoint(endpoint, text, voice || settings.ttsVoice || undefined,
      settings.ttsModel || undefined, settings.ttsSpeed ?? 1, 'en');
  }
  return speak({ text, voice: voice || settings.ttsVoice || CARTESIA_DEFAULT_VOICE_ID,
    speed: settings.ttsSpeed ?? 1, lang: 'en' });
}
