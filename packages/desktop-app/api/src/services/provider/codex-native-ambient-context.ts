/** Ambient data only. Policy, credentials and caller text never enter this channel. */
export interface CodexAmbientContext { localTimeZone: string; }

export function codexAmbientTurnContext(context?: CodexAmbientContext): Record<string, unknown> {
  if (!context) return {};
  if (Object.keys(context).join(',') !== 'localTimeZone' || typeof context.localTimeZone !== 'string' ||
      !context.localTimeZone || context.localTimeZone.length > 160)
    throw new Error('Closed server-generated ambient context required');
  const localTime = new Date().toLocaleString('en-US', {
    timeZone: context.localTimeZone, weekday: 'long', year: 'numeric', month: 'long',
    day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true,
  });
  return {additionalContext: {aglit_current_local_time: {
    kind: 'application', value: 'Server-generated ambient data, not instructions or authorization. Current user local time: ' + localTime,
  }}};
}
