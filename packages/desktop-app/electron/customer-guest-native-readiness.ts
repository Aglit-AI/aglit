import { randomUUID } from 'node:crypto';
import { inspectActiveCustomerCodexNativeRuntime, type ActiveCustomerNativeCatalog } from '../api/src/services/provider/codex-native-invocation';

export interface CustomerNativeBrowserActionProof {
  sessionId: string; invocationId: string; threadId: string;
  server: 'cua_repl'; tool: 'js'; browserFamily: 'chrome'; tabId: string;
  challenge: string; observedValue: string; success: boolean;
}
export type CustomerGuestNativeReadiness =
  | { state: 'waiting-for-native-onboarding'; reason: 'native-tools-unavailable' | 'browser-action-needed' | 'browser-action-unverified' | 'native-invocation-changed'; steps: readonly string[] }
  | { state: 'ready'; sessionId: string; invocationId: string; validatedAt: number };
export const customerGuestNativeOnboardingSteps = Object.freeze([
  'Inside your VM, open the installed OpenAI desktop app and install/enable Computer Use, including its server and skill toggles.',
  'Complete guest-local Screen Recording and Accessibility prompts when requested.',
  'In Computer Use settings, install the Chrome extension, review its permissions, and confirm the browser shows Manage.',
  'Start a Codex chat in Aglit inside this VM, then retry validation. Finish the visible browser write/read requested by that same chat.',
]);
const sameRuntime = (a: ActiveCustomerNativeCatalog, b: ActiveCustomerNativeCatalog) =>
  a.sessionId === b.sessionId && a.invocationId === b.invocationId && a.threadId === b.threadId &&
  a.codexHome === b.codexHome && a.executableSha256 === b.executableSha256;

/** Native guest composition only. Public setup endpoints must not accept proof objects.
 * The optional port dispatches through the real model chat and consumes its original
 * native browser result/metadata, never renderer claims, HTTP health or fabricated DOM.
 * This function starts no replacement model, RPC process or browser runtime.
 */
export async function checkCustomerGuestNativeReadiness(deps: {
  sessionId: string; assertAuthorized(): Promise<void>;
  browserProof?(runtime: ActiveCustomerNativeCatalog, challenge: string): Promise<CustomerNativeBrowserActionProof>;
}): Promise<CustomerGuestNativeReadiness> {
  const waiting = (reason: Extract<CustomerGuestNativeReadiness, { state: 'waiting-for-native-onboarding' }>['reason']): CustomerGuestNativeReadiness =>
    ({ state: 'waiting-for-native-onboarding', reason, steps: customerGuestNativeOnboardingSteps });
  const before = await inspectActiveCustomerCodexNativeRuntime(deps.sessionId, deps.assertAuthorized);
  if (!before.available || !before.tools.includes('js')) return waiting('native-tools-unavailable');
  if (!deps.browserProof) return waiting('browser-action-needed');
  const challenge = 'aglit-native-proof-' + randomUUID();
  const proof = await deps.browserProof(before, challenge);
  const after = await inspectActiveCustomerCodexNativeRuntime(deps.sessionId, deps.assertAuthorized);
  if (!sameRuntime(before, after)) return waiting('native-invocation-changed');
  if (!proof || !proof.success || proof.sessionId !== before.sessionId || proof.invocationId !== before.invocationId ||
      proof.threadId !== before.threadId || proof.server !== 'cua_repl' || proof.tool !== 'js' ||
      proof.browserFamily !== 'chrome' || !/^[1-9][0-9]{0,15}$/.test(proof.tabId) ||
      proof.challenge !== challenge || proof.observedValue !== challenge)
    return waiting('browser-action-unverified');
  return { state: 'ready', sessionId: before.sessionId, invocationId: before.invocationId, validatedAt: Date.now() };
}
