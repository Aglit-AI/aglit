import { randomUUID } from 'node:crypto';
import { inspectExecutedCustomerNativeRuntime, type CustomerRegistryNativeObservation } from '../api/src/services/core/codex-computer-service';
import { customerGuestNativeOnboardingSteps, type CustomerGuestNativeReadiness } from './customer-guest-native-readiness';

/** Ports are held native composition, never renderer-supplied receipts. The dispatcher
 * must consume the original tool result from this live Claude CLI conversation. */
export async function checkCustomerGuestClaudeNativeReadiness(deps: {
  employeeId: string; sessionId: string;
  assertAuthorized(): Promise<void>;
  assertClaudeInvocation(): Promise<string>;
  dispatchBrowserProof?(challenge: string): Promise<{
    claudeInvocationId: string; employeeId: string; sessionId: string;
    registryInvocationId: string; server: 'cua_repl'; tool: 'js';
    browserFamily: 'chrome'; tabId: string; challenge: string;
    observedValue: string; success: boolean;
  }>;
}): Promise<CustomerGuestNativeReadiness> {
  const waiting = (reason: 'browser-action-needed' | 'browser-action-unverified' | 'native-invocation-changed'): CustomerGuestNativeReadiness => ({
    state: 'waiting-for-native-onboarding', reason,
    steps: [...customerGuestNativeOnboardingSteps.slice(0, 3),
      'Start a Claude chat in Aglit inside this VM. Approve its native browser tool and finish the visible browser write/read requested by that same chat.'],
  });
  await deps.assertAuthorized();
  const claude = await deps.assertClaudeInvocation();
  if (!claude || !deps.dispatchBrowserProof) return waiting('browser-action-needed');
  const prior: CustomerRegistryNativeObservation | undefined = await inspectExecutedCustomerNativeRuntime(deps.employeeId, deps.sessionId, deps.assertAuthorized);
  const challenge = 'aglit-native-proof-' + randomUUID(), startedAt = Date.now();
  const proof = await deps.dispatchBrowserProof(challenge);
  const current = await inspectExecutedCustomerNativeRuntime(deps.employeeId, deps.sessionId, deps.assertAuthorized);
  if (await deps.assertClaudeInvocation() !== claude || (prior && current &&
      (prior.threadId !== current.threadId || prior.nativeSessionId !== current.nativeSessionId)))
    return waiting('native-invocation-changed');
  if (!current || current.completedAt < startedAt || !proof || !proof.success ||
      proof.claudeInvocationId !== claude || proof.employeeId !== deps.employeeId || proof.sessionId !== deps.sessionId ||
      proof.registryInvocationId !== current.invocationId || proof.server !== 'cua_repl' || proof.tool !== 'js' ||
      proof.browserFamily !== 'chrome' || !/^[1-9][0-9]{0,15}$/.test(proof.tabId) ||
      proof.challenge !== challenge || proof.observedValue !== challenge)
    return waiting('browser-action-unverified');
  return { state: 'ready', sessionId: deps.sessionId, invocationId: current.invocationId, validatedAt: Date.now() };
}
