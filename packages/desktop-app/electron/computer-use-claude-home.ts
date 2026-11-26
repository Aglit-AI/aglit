import { mountLocalModelConnection } from '@aglit-ai/runtime-api/node/providers/local-model-connections';
import type { LocalModelConnection } from '@aglit-ai/runtime-api/node/providers/model-connection-service';
import type { FileStorageManager } from '../api/src/services/core/file-storage-manager';
import { CLAUDE_CODE_CONNECTION_ID, CLAUDE_CODE_MODELS, claudeCodeSignedIn, resolveClaudeCodeCli }
  from '../api/src/services/provider/claude-code-invocation';

/**
 * "Claude Code on this computer", offered as the model connection `local:claude`.
 *
 * It exists in every Aglit profile on a computer where Anthropic's Claude Code CLI is
 * present and signed in, because the sign-in lives in the user's own Claude home, not
 * in an Aglit profile. Chats on its models run through the CLI as their agent loop
 * (see claude-code-invocation.ts). Aglit only asks the CLI whether it is signed in;
 * it never reads, copies or renews the credential.
 *
 * The connection is device-only: a CLI is an agent loop, not a completion endpoint,
 * so it cannot serve another device, a team pool or the model broker.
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
    return { id: CLAUDE_CODE_CONNECTION_ID, name: NAME, kind: 'local', available, deviceOnly: true,
      models: available ? CLAUDE_CODE_MODELS.map(id => ({ id, name: id, provider: 'claude' as const })) : [],
      native_voice: false,
      dispatch: async () => { throw Error('Claude models run through Claude Code on this computer, not through the model broker'); } };
  }, lifetime.signal);
  mounted = { ...owner, lifetime };
}
