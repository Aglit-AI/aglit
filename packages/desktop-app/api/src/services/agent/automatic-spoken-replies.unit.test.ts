import { describe, expect, it } from '@jest/globals';
import {
  areAutomaticSpokenRepliesEnabled,
  buildAutomaticSpokenReplyInstruction,
} from './automatic-spoken-replies';

describe('automatic spoken replies feature switch', () => {
  it('defaults to message-only reply delivery', () => {
    expect(areAutomaticSpokenRepliesEnabled({})).toBe(false);
    expect(buildAutomaticSpokenReplyInstruction({})).toContain(
      'deliver the assistant reply only through p1_system respond_to_user'
    );
    expect(buildAutomaticSpokenReplyInstruction({})).toContain(
      'normal reply notifications remain intact'
    );
  });

  it('provides an explicit re-enable path', () => {
    const env = { AGLIT_AUTOMATIC_SPOKEN_REPLIES_ENABLED: 'true' };
    expect(areAutomaticSpokenRepliesEnabled(env)).toBe(true);
    expect(buildAutomaticSpokenReplyInstruction(env)).toContain(
      'Immediately acknowledge with p1_avatar speak'
    );
  });
});
