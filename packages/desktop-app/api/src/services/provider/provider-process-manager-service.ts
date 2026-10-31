import { singleton } from 'tsyringe';
import fs from 'fs';
import { createCodexNativeGuard } from './codex-native-hooks';
import { PathManager } from '../../utils/path-manager';
import { buildPathEnv } from '../../utils/subprocess';
import {
  spawnCodexNativeInvocation,
  type CodexNativeInput,
  type NativeUserMailbox,
} from './codex-native-invocation';
import type { ProviderIdentifier, ProviderInvocationHandle } from '../chat/chat-orchestrator-service';

interface SpawnInvocationOptions {
  provider: ProviderIdentifier;
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
  displayCommand: string;
  cleanupFn: () => Promise<void>;
  terminateFn: (signal?: NodeJS.Signals) => Promise<void>;
  codexNative: {
    sessionId: string;
    agentId: string;
    input: CodexNativeInput;
    mailbox: NativeUserMailbox;
    onTurnCompleted?: () => Promise<void>;
  };
}

/** Platform process custody only. Codex owns the conversation protocol. */
@singleton()
export class ProviderProcessManagerService {
  spawnInvocation(options: SpawnInvocationOptions): ProviderInvocationHandle {
    if (options.provider !== 'codex' || !options.codexNative) {
      throw new Error('A native Codex session is required for provider execution');
    }
    return spawnCodexNativeInvocation({
      command: options.command,
      args: options.args,
      cwd: options.cwd,
      displayCommand: options.displayCommand,
      cleanupFn: options.cleanupFn,
      terminateFn: options.terminateFn,
      env: { HOME: process.env.HOME ?? process.env.USERPROFILE, PATH: buildPathEnv(), ...options.env },
      ...options.codexNative,
      guard: createCodexNativeGuard(options.env, fs.realpathSync(PathManager.getNodeExecutablePath())),
    });
  }
}
