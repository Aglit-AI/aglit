import { mountLocalModelConnection } from '@aglit-ai/runtime-api/node/providers/local-model-connections';
import type { LocalModelConnection } from '@aglit-ai/runtime-api/node/providers/model-connection-service';
import type { FileStorageManager } from '../api/src/services/core/file-storage-manager';
import { CLAUDE_CODE_CONNECTION_ID, CLAUDE_CODE_MODELS, claudeCodeSignedIn, resolveClaudeCodeCli }
  from '../api/src/services/provider/claude-code-invocation';
import { claudeSharingConfigured, dispatchSharedClaudeRequest } from '../api/src/services/provider/claude-shared-proxy';

/**
 * "Claude Code on this computer", offered as the model connection `local:claude`.
 *
 * It exists in every Aglit profile on a computer where Anthropic's Claude Code CLI is
 * present and signed in, because the sign-in lives in the user's own Claude home, not
 * in an Aglit profile. Chats on its models run through the CLI as their agent loop
 * (see claude-code-invocation.ts). For chats on this computer Aglit only asks the CLI
 * whether it is signed in. It never copies the credential to another computer and never renews it.
 *
 * Sharing follows the provider row `claude` in runtime-api/provider/provider-sharing.cjs:
 * full proxy, also as an account pool member. Other computers run Claude Code themselves
 * and send its Anthropic requests here; this computer attaches its own Claude Code
 * sign-in for the upstream call only (see claude-shared-proxy.ts). While no current
 * sign-in can be found the connection is not shareable and serves this computer only.
 */
const NAME = 'Claude Code on this computer';

let mounted: { ownerId: string; sessionId: string; lifetime: AbortController } | undefined;

export async function prepareComputerUseClaudeHomeConnection(storage: FileStorageManager, owner: { ownerId: string; sessionId: string }) {
  const present = Boolean((await resolveClaudeCodeCli()).cli) && await claudeCodeSignedIn();
  if (mounted && (!present || mounted.ownerId !== owner.ownerId || mounted.sessionId !== owner.sessionId)) {
    mounted.lifetime.abort();
    mounted = undefined;
  }
  if (!present || mounted) return;
  const { currentModelOwner } = await import('../api/src/services/provider/user-model-connections');
  const lifetime = new AbortController();
  const live = async () => {
    lifetime.signal.throwIfAborted();
    const current = await currentModelOwner(storage);
    if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId) throw Error('Claude Code account owner changed');
    lifetime.signal.throwIfAborted();
  };
  await live();
  mountLocalModelConnection(owner.ownerId, CLAUDE_CODE_CONNECTION_ID, async (): Promise<LocalModelConnection> => {
    await live();
    const available = Boolean((await resolveClaudeCodeCli()).cli) && await claudeCodeSignedIn();
    return { id: CLAUDE_CODE_CONNECTION_ID, name: NAME, kind: 'local', available,
      shareable: available && await claudeSharingConfigured(),
      models: available ? CLAUDE_CODE_MODELS.map(id => ({ id, name: id, provider: 'claude' as const })) : [],
      native_voice: false,
      // Listed with the computer's other accounts, so the account pool picks it up like them.
      credentialInfo: { email: null, location: 'Claude Code sign-in on this computer' },
      // Only a wrapped Anthropic request from another computer's Claude Code is served;
      // anything else (the Responses broker) is refused inside.
      dispatch: async (body: Parameters<LocalModelConnection['dispatch']>[0], signal: AbortSignal) => { await live(); return dispatchSharedClaudeRequest(body, signal); } };
  }, lifetime.signal);
  mounted = { ...owner, lifetime };
}
