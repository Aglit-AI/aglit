import type { ProviderModelSettings } from './generated/tool-schemas';

/** Legacy code-owned defaults are migration data, never employee identity. */
export const CARTESIA_VOICE_AGENT_VOICE_IDS = {
  feminine: 'f786b574-daa5-4673-aa0c-cbe3e8534c02',
  masculine: '228fca29-3a0a-435c-8728-5cb483251068',
} as const;

export type EmployeeVoiceGender = 'feminine' | 'masculine';

/** Selection enum observed in Codex Desktop 26.930.31730. Audio acceptance is separate. */
export const OPENAI_CODEX_REALTIME_VOICES = [
  'juniper',
  'maple',
  'spruce',
  'ember',
  'vale',
  'breeze',
  'arbor',
  'sol',
  'cove',
] as const;
export type OpenAiCodexRealtimeVoice = (typeof OPENAI_CODEX_REALTIME_VOICES)[number];

/** Candidate gender presets must pass real authenticated-proxy audio acceptance before release. */
export const OPENAI_CODEX_REALTIME_VOICE_CATALOG: RealtimeVoiceCatalog = {
  supported: OPENAI_CODEX_REALTIME_VOICES,
  neutral: 'sol',
  feminine: 'juniper',
  masculine: 'cove',
};

/** Gateway-maintained selection catalog; current-protocol audio acceptance is independent. */
export interface RealtimeVoiceCatalog {
  supported: readonly string[];
  neutral: string;
  feminine: string;
  masculine: string;
}

export interface EmployeeRealtimeVoiceSelection {
  voice: string;
  source: 'explicit' | 'configured-gender' | 'legacy-default' | 'platform-default' | 'neutral';
}

/** Resolve authorized employee configuration, never a caller's claimed identity or name. */
export function selectEmployeeRealtimeVoice(
  settings:
    | Pick<ProviderModelSettings, 'voiceGender' | 'realtimeVoice' | 'ttsVoice'>
    | null
    | undefined,
  catalog: RealtimeVoiceCatalog,
  defaults?: { gender?: EmployeeVoiceGender }
): EmployeeRealtimeVoiceSelection {
  const requireSupported = (voice: string): string => {
    if (!catalog.supported.includes(voice)) {
      throw new Error(
        'The configured realtime voice is not supported by the authenticated gateway.'
      );
    }
    return voice;
  };
  const gender = settings?.voiceGender;
  if (gender !== undefined && gender !== 'feminine' && gender !== 'masculine') {
    throw new Error('The configured employee voice gender is invalid.');
  }
  const explicit = settings?.realtimeVoice?.trim();
  if (explicit) return { voice: requireSupported(explicit), source: 'explicit' };
  const legacyVoice = settings?.ttsVoice?.trim();
  const legacyGender =
    legacyVoice === CARTESIA_VOICE_AGENT_VOICE_IDS.feminine
      ? 'feminine'
      : legacyVoice === CARTESIA_VOICE_AGENT_VOICE_IDS.masculine
        ? 'masculine'
        : undefined;
  if (legacyVoice && !legacyGender) {
    // Preserve an explicit supported preference. Never silently replace an unsupported one.
    return { voice: requireSupported(legacyVoice), source: 'explicit' };
  }
  if (gender) return { voice: requireSupported(catalog[gender]), source: 'configured-gender' };
  if (legacyGender)
    return { voice: requireSupported(catalog[legacyGender]), source: 'legacy-default' };
  if (defaults?.gender) {
    if (!['feminine', 'masculine'].includes(defaults.gender)) throw new Error('Invalid default voice gender.');
    return { voice: requireSupported(catalog[defaults.gender]), source: 'platform-default' };
  }
  return { voice: requireSupported(catalog.neutral), source: 'neutral' };
}
