import * as path from 'node:path';
import { ensureSessionConfigFile } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';

export const CLEANUP_FOLLOW_UP = 'Looks good. Clean up your unused resources.';
export const FOLLOW_UP_TODO = 'Suggest useful next steps with p1_system action="set_follow_up_suggestions" before your final reply. Replace the prior suggestions; set include_resource_cleanup=true if you opened browsers, terminals, or apps. Suggest cleanup as an optional user follow-up, not work to perform now.';

export async function replaceFollowUpSuggestions(
  sessionPath: string,
  input: unknown,
  includeResourceCleanup: boolean
) {
  if (!Array.isArray(input) || input.length > 6 ||
      input.some(value => typeof value !== 'string' || !value.trim() || value.length > 300)) {
    throw new Error('suggestions must contain at most six non-empty strings, each at most 300 characters.');
  }
  const suggestions = [...new Set(input.map(value => (value as string).trim()))];
  if (includeResourceCleanup && !suggestions.includes(CLEANUP_FOLLOW_UP)) {
    suggestions.splice(5);
    suggestions.push(CLEANUP_FOLLOW_UP);
  }
  const updatedAt = new Date().toISOString();
  const fields = { followUpSuggestions: suggestions, followUpSuggestionsUpdatedAt: updatedAt };
  await ensureSessionConfigFile(path.join(sessionPath, 'session-config.json'), fields, () => fields);
  return { action: 'set_follow_up_suggestions' as const, success: true, suggestions, updatedAt };
}
