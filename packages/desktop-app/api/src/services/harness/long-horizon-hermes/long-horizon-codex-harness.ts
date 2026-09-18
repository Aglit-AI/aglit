import type { Harness, HarnessCommand, HarnessEvent, HarnessTurnInput } from '../harness';
import { CodexAdapter } from '../../provider/adapters/codex-adapter';
import { PathManager } from '../../../utils/path-manager';
import { HermesHarness } from '../hermes/hermes-harness';
import { LongHorizonHarness } from './long-horizon-hermes-harness';

/** Native role episodes use fresh Codex homes and the existing Aglit MCP/proxy boundary. */
export class CodexEpisodeHarness implements Harness {
  readonly id = 'long-horizon-codex' as const;
  private readonly adapter = new CodexAdapter();
  // The supervisor emits the same normalized envelopes for both native CLIs.
  private readonly envelopes = new HermesHarness();

  private environment(input: HarnessTurnInput): Record<string, string> {
    const scoped = this.adapter.buildEnvironment(input);
    return {
      ...scoped,
      ...input.env,
      ...(input.model ? { AGLIT_MODEL: input.model } : {}),
      CODEX_HOME: scoped.CODEX_HOME,
      CODEX_HOME_DIR: scoped.CODEX_HOME_DIR,
      CODEX_XDG_CONFIG_DIR: scoped.CODEX_XDG_CONFIG_DIR,
      XDG_CONFIG_HOME: scoped.XDG_CONFIG_HOME,
      CODEX_SESSION_PATH: scoped.CODEX_SESSION_PATH,
      CODEX_SESSION_ID: scoped.CODEX_SESSION_ID,
    };
  }

  prepare(input: HarnessTurnInput): void {
    const env = this.environment(input);
    this.adapter.writeConfigToHost({
      agentId: input.agentId,
      sessionId: input.sessionId,
      sessionPath: input.sessionPath,
      mcpStandalonePath: input.mcpStandalonePath,
      appPath: PathManager.getUserDataPath(),
      hostHomeDir: process.env.HOME || '',
      env,
      developerInstructions: input.instructions,
    });
  }

  buildCommand(input: HarnessTurnInput): HarnessCommand {
    const sanitized = this.adapter.sanitizeArgs(input.model ? ['--model', input.model] : [], '', {
      reasoningEffort: input.env.AGLIT_REASONING_EFFORT || 'low',
    });
    // The supervisor appends the episode prompt as one positional argument.
    const args = sanitized.cliArgs
      .slice(0, -1)
      .filter(arg => arg !== '--dangerously-bypass-approvals-and-sandbox' && arg !== '--full-auto');
    if (input.imagePath) args.push('--image', input.imagePath);
    const cli = input.env.AGLIT_LONG_HORIZON_CODEX_CLI || PathManager.getCodexCliPath();
    const nodeEntry = /\.(m?js|cjs)$/i.test(cli);
    return {
      command: nodeEntry ? PathManager.getNodeExecutablePath() : cli,
      args: nodeEntry ? [cli, ...args] : args,
      cwd: input.workingDirectory,
      env: this.environment(input),
    };
  }

  parseLine(line: string): HarnessEvent | null {
    return this.envelopes.parseLine(line);
  }
  readPersistedNativeSessionId(_sessionPath: string): null {
    return null;
  }
  persistNativeSessionId(_sessionPath: string, _nativeSessionId: string): void {}
}

export class LongHorizonCodexHarness extends LongHorizonHarness {
  constructor() {
    super('long-horizon-codex', new CodexEpisodeHarness(), 'codex');
  }
}
