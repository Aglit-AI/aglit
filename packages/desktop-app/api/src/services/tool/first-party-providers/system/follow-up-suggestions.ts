import * as path from 'node:path';
import { ensureSessionConfigFile } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';

export const FOLLOW_UP_TODO = 'Suggest useful next steps with p1_system action="set_follow_up_suggestions" before your final reply. Replace the prior suggestions; use an empty list if there are no useful follow-ups. Only suggest resource cleanup when this chat still has unused task-owned browsers, terminals, or apps to clean up. For example, "Looks good. Clean up your unused resources." is example wording, not a required suggestion. Choose wording that fits the actual remaining resources and omit cleanup when none remain. Preserve shared resources, active work and handoffs.';

export async function replaceFollowUpSuggestions(
  sessionPath: string,
  input: unknown
) {
  if (!Array.isArray(input) || input.length > 6 ||
      input.some(value => typeof value !== 'string' || !value.trim() || value.length > 300)) {
    throw new Error('suggestions must contain at most six non-empty strings, each at most 300 characters.');
  }
  const suggestions = [...new Set(input.map(value => (value as string).trim()))];
  const updatedAt = new Date().toISOString();
  const fields = { followUpSuggestions: suggestions, followUpSuggestionsUpdatedAt: updatedAt };
  await ensureSessionConfigFile(path.join(sessionPath, 'session-config.json'), fields, () => fields);
  return { action: 'set_follow_up_suggestions' as const, success: true, suggestions, updatedAt };
}
