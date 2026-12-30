import { CLAUDE_POOL_UNAVAILABLE, CLAUDE_SHARED_MESSAGE_PREFIX, CLAUDE_SHARED_SIGN_IN_REQUIRED, sharedClaudeFailureText } from '../claude-shared-proxy';
import type {
  AdapterInvocationContext,
  CommandSpec,
  HarnessAdapter,
  InvocationStartPayload,
  ProcessExitResult,
  ProviderPlanInfo,
  SanitizedArgs,
  StreamEventResult,
} from '@aglit-ai/runtime-api/provider/contracts';

/**
 * Maps the Claude Code CLI's JSON event stream to Aglit chat events.
 *
 * The CLI is launched by claude-code-invocation.ts; this adapter only reads what it
 * prints. Text replies are recorded as they arrive. A turn the CLI reports as failed
 * becomes a provider failure that names Claude Code and carries the CLI's own reason.
 */
type TurnState = { usedTool?: boolean; replied: boolean; failure: string | null; sawResult: boolean };

const LIMIT = /usage limit|rate limit|limit reached|quota|\b429\b|overloaded/i;
/** The CLI reports request failures as reply text that starts this way; it is not a reply. */
const CLI_ERROR_TEXT = /^(?:Claude Code can['’]t use your Claude subscription|API Error\b|Invalid API key|Not logged in|Please run \/login|Claude (?:AI )?usage limit reached|Credit balance is too low)/i;

export class ClaudeCodeAdapter implements HarnessAdapter {
  readonly provider = 'claude' as const;
  readonly displayName = 'Claude Code';
  private readonly turns = new Map<string, TurnState>();

  isPaidPlan(): boolean { return true; }
  getPlanInfo(): ProviderPlanInfo {
    return { isPaidPlan: true, planLabel: 'Claude subscription on this computer', priority: 0, source: 'claude-code' };
  }

  // The orchestrator launches the CLI directly; these contract members have nothing to prepare.
  sanitizeArgs(providerArgs: string[], prompt?: string): SanitizedArgs {
    return { cliArgs: providerArgs, isInteractive: false, interactivePreferred: false, promptText: prompt };
  }
  getCommandSpec(): CommandSpec { throw new Error('Claude Code is launched by its own invocation'); }
  buildConfig(): object { return {}; }
  writeConfigToHost(): void { /* The CLI keeps its own configuration. */ }
  buildEnvironment(): Record<string, string> { return {}; }
  prepareSession(): void { /* Nothing to prepare before the CLI starts. */ }
  generateServerName(employeeId: string): string { return `aglit-${employeeId}`; }
  attachImage(_imagePath: string, _mimeType: string, sanitizedArgs: SanitizedArgs): SanitizedArgs { return sanitizedArgs; }
  buildStdinContent(): string | null { return null; }

  handleInvocationStart(_payload: InvocationStartPayload, context: AdapterInvocationContext): void {
    this.turns.set(context.sessionId, { replied: false, failure: null, sawResult: false });
  }

  handleInvocationEvent(event: any, context: AdapterInvocationContext): StreamEventResult | null {
    if (!event || typeof event !== 'object') return null;
    const turn = this.turns.get(context.sessionId) ?? { replied: false, failure: null, sawResult: false };
    this.turns.set(context.sessionId, turn);

    if (event.type === 'assistant' && Array.isArray(event.message?.content)) {
      for (const block of event.message.content) {
        if (block?.type === 'tool_use') turn.usedTool = true;
        if (block?.type !== 'text' || typeof block.text !== 'string' || !block.text.trim()) continue;
        // The CLI also prints an API failure as assistant text; a shared-account failure is a failure note, not a reply.
        const shared = sharedClaudeFailureText(block.text.trim());
        if (shared !== block.text.trim() || CLI_ERROR_TEXT.test(block.text.trim())) { turn.failure ??= shared; continue; }
        turn.replied = true;
        const timestamp = new Date().toISOString();
        const metadata = { messageType: 'message' };
        context.logAssistantMessage(block.text, { timestamp, metadata });
        context.appendAssistantOutput(block.text);
        context.safeWrite({ type: 'message_added',
          message: { role: 'assistant', content: block.text, timestamp, messageType: metadata.messageType, metadata } });
      }
      return { handled: true, suppressDefault: true };
    }
    if (event.type === 'result') {
      turn.sawResult = true;
      if (event.is_error === true || (typeof event.subtype === 'string' && event.subtype !== 'success')) {
        turn.failure = typeof event.result === 'string' && event.result.trim() ? sharedClaudeFailureText(event.result.trim())
          : turn.failure ?? `Claude Code ended the turn (${String(event.subtype ?? 'error')})`;
      }
      return { handled: true, suppressDefault: true };
    }
    // system, user (tool results), stream and rate-limit events carry nothing to show yet.
    return { handled: true, suppressDefault: true };
  }

  handleProcessExit(context: AdapterInvocationContext): ProcessExitResult | void {
    const turn = this.turns.get(context.sessionId);
    this.turns.delete(context.sessionId);
    // A stop requested by the person is not a provider failure.
    if ((context as { exitSignal?: NodeJS.Signals | null }).exitSignal) return;
    const failure = turn?.failure ?? (turn && !turn.sawResult && !turn.replied
      ? 'Claude Code exited before it replied' : null);
    if (!failure) return;
    const detail = failure.length > 1800 ? `${failure.slice(0, 1800)}…` : failure;
    const limited = LIMIT.test(detail);
    // Keep the unacknowledged input on the existing refusal backoff. Relaunching
    // this CLI on every recovery sweep cannot renew the owner's Aglit sign-in.
    const needsSignIn = detail === CLAUDE_SHARED_MESSAGE_PREFIX + CLAUDE_SHARED_SIGN_IN_REQUIRED;
    return {
      providerEvent: {
        type: limited ? 'provider_quota_exceeded' : 'provider_error',
        message: `⚠️ **Claude Code ${limited ? 'reached a limit' : 'could not finish the turn'}**\n\n${detail}`,
        details: { error: detail,
          claudeAccountRefused: !turn?.usedTool && !turn?.replied && !needsSignIn &&
            (/Claude Code can['’]t use your Claude subscription|not logged in|please run \/login|invalid api key|authentication_error|(?:oauth|token|sign-in).*expired|API Error: 401|usage limit|quota|credit balance is too low|\b429\b/i.test(detail) ||
             detail === CLAUDE_SHARED_MESSAGE_PREFIX + CLAUDE_POOL_UNAVAILABLE),
          ...(needsSignIn ? { code: 'model_account_wait', retryAfterMs: 5 * 60_000 }
            : detail === CLAUDE_SHARED_MESSAGE_PREFIX + CLAUDE_POOL_UNAVAILABLE ? { code: 'model_account_wait' } : {}),
          metadata: { provider: 'claude',
          providerEventType: limited ? 'provider_quota_exceeded' : 'provider_error' } },
      },
    };
  }
}
