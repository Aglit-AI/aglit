import * as path from 'node:path';
import { ensureSessionConfigFile, patchSessionConfigFile } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';


export async function replaceFollowUpSuggestions(
  sessionPath: string,
  input: unknown
) {
  if (!Array.isArray(input) || input.length > 6 ||
      input.some(value => typeof value !== 'string' || !value.trim() || value.length > 300)) {
    throw new Error('suggestions must contain at most six non-empty strings, each at most 300 characters.');
  }
  const suggestions = [...new Set(input.map(value => (value as string).trim()))];
  let updatedAt = nextFollowUpRevision();
  await ensureSessionConfigFile(path.join(sessionPath, 'session-config.json'), {
    followUpSuggestions: suggestions,
    followUpSuggestionsUpdatedAt: updatedAt,
  }, current => {
    updatedAt = nextFollowUpRevision(current.followUpSuggestionsUpdatedAt);
    return { followUpSuggestions: suggestions, followUpSuggestionsUpdatedAt: updatedAt };
  });
  return { action: 'set_follow_up_suggestions' as const, success: true, suggestions, updatedAt };
}

function nextFollowUpRevision(previous?: unknown): string {
  const previousTime = typeof previous === 'string' ? Date.parse(previous) : NaN;
  return new Date(Math.max(Date.now(), Number.isFinite(previousTime) ? previousTime + 1 : 0)).toISOString();
}

export async function clearDisplayedFollowUpSuggestions(
  sessionPath: string,
  displayedRevision: string
): Promise<void> {
  await patchSessionConfigFile(path.join(sessionPath, 'session-config.json'), current => {
    if (current.followUpSuggestionsUpdatedAt !== displayedRevision ||
        !Array.isArray(current.followUpSuggestions) || current.followUpSuggestions.length === 0) {
      return null;
    }
    return {
      followUpSuggestions: [],
      followUpSuggestionsUpdatedAt: nextFollowUpRevision(displayedRevision),
    };
  });
}
