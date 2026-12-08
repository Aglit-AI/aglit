import { useVoiceSessionStore } from '../../../stores/voiceSessionStore';

/** Example requests shown as phrase cards in a new Ask Oncall chat. */
export const ASK_ONCALL_PHRASES = [
  'Can you verify the recently completed tasks, progress tasks forward, and approve or reject the asks?',
  'Can you create multiple commits for all changes on the local branch with our guide format and review their changes?',
  'Can you unblock pipelines?',
  'Can you promote everything to prod?',
  'Can you summarize all the incidents in the past 7 days?',
] as const;

export const ASK_ONCALL_TITLE = 'Ask Oncall';

/** Show the Ask Oncall examples as phrase cards in a freshly created chat's timeline. */
export const seedAskOncallPhrases = (sessionId: string): void =>
  useVoiceSessionStore.getState().setTextTimelineExamplePhrases(sessionId, [...ASK_ONCALL_PHRASES]);
