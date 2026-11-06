import { OPENAI_CODEX_REALTIME_VOICE_CATALOG, type EmployeeVoiceGender } from './realtime-voice-selection';
import type { ProviderModelSettings } from './generated/tool-schemas';

/** Names produced by our generator, not gender inference for arbitrary user names. */
export const GENERATED_EMPLOYEE_NAMES = {
  masculine: ['Lucas', 'Oliver', 'Ethan', 'Noah', 'Leo', 'Felix', 'Theo', 'Henry'],
  feminine: ['Luna', 'Olivia', 'Emma', 'Maya', 'Sofia', 'Chloe', 'Nora', 'Clara'],
} as const;

export function generatedEmployeeVoiceGender(name?: string | null): EmployeeVoiceGender | undefined {
  const normalized = name?.trim().toLowerCase();
  for (const gender of ['masculine', 'feminine'] as const) {
    if (GENERATED_EMPLOYEE_NAMES[gender].some(candidate => candidate.toLowerCase() === normalized)) return gender;
  }
  return undefined;
}


export function generateEmployeeName(gender?: EmployeeVoiceGender): string {
  const selected = gender ?? (Math.random() < .5 ? 'masculine' : 'feminine');
  const names = GENERATED_EMPLOYEE_NAMES[selected];
  return names[Math.floor(Math.random() * names.length)];
}

/** New profiles only: preserve explicit supported/legacy choices for the voice resolver. */
export function withEmployeeVoiceDefaults(name: string, settings?: ProviderModelSettings): ProviderModelSettings {
  if (settings?.voiceGender || settings?.realtimeVoice?.trim() || settings?.ttsVoice?.trim()) return { ...settings };
  const gender = generatedEmployeeVoiceGender(name);
  return { ...settings, ...(gender ? { voiceGender: gender, realtimeVoice: OPENAI_CODEX_REALTIME_VOICE_CATALOG[gender] } : {}) };
}
