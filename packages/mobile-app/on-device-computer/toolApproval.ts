import { Alert, AppState } from 'react-native';
import { MOBILE_TOOL_APPROVAL_TIMEOUT_MS } from './toolTrust';

let pendingApproval: object | null = null;

/** The native decision produces a one-use closure, never caller-serializable approval metadata. */
export async function requestMobileToolApproval(input: Readonly<{ action: string }>, signal: AbortSignal, computerLabel = 'This mobile computer', present?: (input: Readonly<{ action: string }>, signal: AbortSignal) => Promise<boolean>): Promise<() => boolean> {
  if (signal.aborted || AppState.currentState !== 'active') return () => false;
  if (pendingApproval) throw new Error('Another mobile action is awaiting approval');
  const details = JSON.stringify({ computer: computerLabel, request: input }, null, 2).replace(/[\u202a-\u202e\u2066-\u2069]/g, character =>
    `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
  // Never approve a request whose exact contents cannot be shown by this bounded native dialog.
  if (details.length > 16000) throw new Error('This action is too large to review. Use smaller changes.');
  const expiresAt = Date.now() + MOBILE_TOOL_APPROVAL_TIMEOUT_MS;
  const owner = {}; pendingApproval = owner;
  const presentation = new AbortController();
  return new Promise(resolve => {
    let decided = false, invalidated = false, consumed = false;
    const cleanup = () => {
      if (pendingApproval === owner) pendingApproval = null;
      clearTimeout(timer); signal.removeEventListener('abort', reject); lifecycle.remove();
    };
    const reject = () => {
      invalidated = true; presentation.abort(); cleanup();
      if (!decided) { decided = true; resolve(() => false); }
    };
    const approve = () => {
      if (decided) return;
      decided = true;
      resolve(() => {
        if (consumed) return false;
        consumed = true;
        const allowed = !invalidated && !signal.aborted && Date.now() < expiresAt && AppState.currentState === 'active';
        cleanup(); return allowed;
      });
    };
    // Keep revocation live until the exact approved action starts, including the
    // promise handoff between the native button callback and the MCP executor.
    const lifecycle = AppState.addEventListener('change', state => { if (state !== 'active') reject(); });
    const timer = setTimeout(reject, MOBILE_TOOL_APPROVAL_TIMEOUT_MS);
    signal.addEventListener('abort', reject, { once: true });
    if (signal.aborted || AppState.currentState !== 'active') { reject(); return; }
    try {
      if (present) {
        void present(input, presentation.signal).then(allowed => { if (allowed) approve(); else reject(); }, reject);
        return;
      }
      Alert.alert('Approve mobile action?', 'Review the exact action requested by the agent. Page content cannot approve it.\n\n' + details,
        [{ text: 'Reject', style: 'cancel', onPress: reject }, { text: 'Approve', onPress: approve }],
        { cancelable: true, onDismiss: () => { if (!decided) reject(); } });
    } catch { reject(); }
  });
}
