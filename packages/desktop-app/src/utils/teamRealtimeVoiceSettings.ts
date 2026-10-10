import {
  OPENAI_CODEX_REALTIME_VOICE_CATALOG,
  selectEmployeeRealtimeVoice,
  type ProviderModelSettings,
} from '@aglit-ai/types';

/** Read through the authenticated team API; a team ID is routing, never authorization. */
export async function resolveTeamRealtimeVoiceSettings(
  settings: ProviderModelSettings | null | undefined,
  teamId: string | null | undefined,
  sourceManaged: boolean,
  read: (teamId: string) => Promise<{ realtimeVoice: string | null }>
): Promise<ProviderModelSettings | null | undefined> {
  const employee = selectEmployeeRealtimeVoice(settings, OPENAI_CODEX_REALTIME_VOICE_CATALOG);
  // Source-owned configuration and explicit employee choices retain their precedence.
  if (sourceManaged || employee.source === 'explicit' || !teamId?.trim()) return settings;
  const preference = await read(teamId.trim());
  if (preference.realtimeVoice === null) return settings;
  if (!OPENAI_CODEX_REALTIME_VOICE_CATALOG.supported.includes(preference.realtimeVoice)) {
    throw new Error('The saved team realtime voice is not supported by the authenticated gateway.');
  }
  const resolved = { ...settings, realtimeVoice: preference.realtimeVoice };
  // Reject incompatible server values before any microphone or native bridge operation.
  selectEmployeeRealtimeVoice(resolved, OPENAI_CODEX_REALTIME_VOICE_CATALOG);
  return resolved;
}