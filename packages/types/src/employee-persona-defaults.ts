import { normalizeEmployeeVoiceSettings, type EmployeeVoiceGender } from './realtime-voice-selection';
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

/** Generated profiles store only the gender flag, never a vendor voice ID. */
export function withEmployeeVoiceDefaults(name: string, settings?: ProviderModelSettings): ProviderModelSettings {
  const generated = generatedEmployeeVoiceGender(name);
  return normalizeEmployeeVoiceSettings({ ...settings,
    ...(!settings?.voiceGender && generated ? { voiceGender: generated === 'masculine' ? 'male' : 'female' } : {}) });
}
