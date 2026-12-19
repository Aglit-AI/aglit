import { p1_chatTools } from '../../../generated/tool-client';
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

// The server owns the stable identity. Remember only the IDs it returned so
// the header and list can distinguish a permanent pin from a user-named chat.
const devicePins = new Set<string>();
const pinKey = (id: string) => 'aglit.device-oncall.v1:' + id;
export function isDeviceOncall(id: string) {
  if (devicePins.has(id)) return true;
  try { return localStorage.getItem(pinKey(id)) === '1'; } catch { return false; }
}

export function prepareDeviceOncall(sessionId: string, employeeId: string, deviceId: string | null | undefined,
  created: boolean | undefined, showError: (message: string) => void) {
  devicePins.add(sessionId);
  try { localStorage.setItem(pinKey(sessionId), '1'); } catch { /* In-memory pin remains available. */ }
  seedAskOncallPhrases(sessionId);
  if (created) {
    void p1_chatTools.chat({ action: 'rename', session_id: sessionId, employee_id: employeeId, title: ASK_ONCALL_TITLE },
      'Name the Oncall chat', { employeeId, deviceId: deviceId ?? undefined, userInitiated: true, source: 'user', userHidden: true, persistExecution: false })
      .then(renamed => { if (!renamed.success) showError('Could not name the Oncall chat.'); })
      .catch(() => showError('Could not name the Oncall chat.'));
  }
}

/** Show the Ask Oncall examples as phrase cards in a freshly created chat's timeline. */
export const seedAskOncallPhrases = (sessionId: string): void =>
  useVoiceSessionStore.getState().setTextTimelineExamplePhrases(sessionId, [...ASK_ONCALL_PHRASES]);
