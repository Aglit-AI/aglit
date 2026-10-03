import { isLegacyDuplicateVoiceTranscript as duplicate } from './voiceTranscriptFilter';
it('does not suppress distinct endpointed browser turns repeating or extending the previous request', () => {
  const previous = { text: 'Continue the task', timestamp: 1000 };
  expect(duplicate(previous, 'Continue the task', 1200, false)).toBe(false);
  expect(duplicate(previous, 'Continue the task and reply', 1200, false)).toBe(false);
});
it('preserves the native Cartesia duplicate window and lets later turns through', () => {
  const previous = { text: 'Continue the task', timestamp: 1000 };
  expect(duplicate(previous, 'Continue the task and reply', 1200, true)).toBe(true);
  expect(duplicate(previous, 'Continue the task', 2600, true)).toBe(false);
  expect(duplicate(null, 'Continue the task', 1200, true)).toBe(false);
});
