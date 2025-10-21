import type { ProviderIdentifier } from '../../../api/dist/services/provider/provider-invocation-service';
import { BaseCommandHandler, type HandlerOptions } from './base-handler';

/**
 * Generic provider CLI handler
 * Works with any provider (Codex, Claude) by delegating to ProviderInvocationService
 * Provider-specific logic is handled by adapters in the service layer
 */
export class ProviderCliHandler extends BaseCommandHandler {
  protected provider: ProviderIdentifier;
  private interactiveTerminalLaunched = false;
  private static globalTerminalLaunched = false;

  constructor(provider: ProviderIdentifier, options: HandlerOptions) {
    super(options);
    this.provider = provider;
  }

  async execute(agentId: string): Promise<void> {
    console.log(`🔍 [DEBUG] ProviderCliHandler.execute() called with agentId: ${agentId}`);

    try {
      if (!this.autoStart) {
        if (this.verbose) {
          console.log(`💡 ${this.provider} CLI configured but not started (--no-start flag used)`);
        }
        return;
      }

      const containerRequirement = await this.prepareContainerExecution(agentId);
      const usingContainer = containerRequirement.requiresContainer;

      if (!this.initialSessionId && usingContainer) {
        await this.tryReserveWarmSession(agentId, this.provider);
      }

      const sessionId = this.generateSessionId();
      console.log(`🔍 [DEBUG] Generated session ID: ${sessionId} for agentId: ${agentId}`);
      const sessionPath = this.getSessionPath(agentId, sessionId, true);

      await this.initializeSessionFolder(agentId, sessionId);

      const attachmentResult = await this.processAttachments(sessionPath);

      if (this.dryRun) {
        console.log(`\n🔍 [Dry Run] Would start ${this.provider} CLI`);
        console.log(`   Agent: ${agentId}`);
        console.log(`   Session ID: ${sessionId}`);
        console.log(`   Session Path: ${sessionPath}`);
        return;
      }

      const oneShotPrompt = this.getOneShotPrompt();
      if (oneShotPrompt) {
        await this.executeOneShot(
          oneShotPrompt,
          attachmentResult.message,
          sessionPath,
          sessionId,
          agentId,
          usingContainer
        );
      } else {
        await this.executeInteractive(
          attachmentResult.message,
          sessionPath,
          sessionId,
          agentId,
          usingContainer
        );
      }
    } catch (error) {
      await this.releaseWarmReservation(true);
      throw error;
    }
  }

  async executeDirectly(): Promise<void> {
    console.log(`🔍 [DEBUG] ProviderCliHandler.executeDirectly() called`);

    const oneShotPrompt = this.getOneShotPrompt();
    if (oneShotPrompt || this.autoStart) {
      const agentId = await this.resolveDirectExecutionAgentId();
      console.log(`🔍 [DEBUG] executeDirectly() calling execute('${agentId}')`);
      await this.execute(agentId);
    } else {
      console.log(
        `\n💡 ${this.provider} CLI is available. To start manually, run: ${this.provider}`
      );
    }
  }

  private async resolveDirectExecutionAgentId(): Promise<string> {
    const envOverrideKey =
      this.provider === 'claude' ? 'AGLIT_DEFAULT_CLAUDE_AGENT' : 'AGLIT_DEFAULT_CODEX_AGENT';
    const envPreferred =
      process.env[envOverrideKey]?.trim() || process.env.AGLIT_DEFAULT_AGENT_ID?.trim();

    const providerPriority: string[] =
      this.provider === 'claude'
        ? ['executive-assistant-default-apple', 'browser-explorer']
        : ['agent-builder'];

    const fallbackOrder = [envPreferred, ...providerPriority, 'agent-builder', 'root-agent'].filter(
      (candidate): candidate is string => Boolean(candidate && candidate.length > 0)
    );

    const seen = new Set<string>();
    for (const candidate of fallbackOrder) {
      if (seen.has(candidate)) {
        continue;
      }
      seen.add(candidate);

      try {
        const agentConfig = await this.getAgentConfig(candidate);
        if (agentConfig) {
          if (this.verbose) {
            console.log(
              `ℹ️  [${this.constructor.name}] Using agent "${candidate}" for direct ${this.provider} invocation`
            );
          }
          return candidate;
        }
      } catch (error) {
        if (this.verbose) {
          console.warn(
            `⚠️  [${this.constructor.name}] Failed to load agent "${candidate}":`,
            error instanceof Error ? error.message : error
          );
        }
      }
    }

    const message = `No default agent available for ${this.provider} CLI. Please specify --agent or set ${envOverrideKey}.`;
    throw new Error(message);
  }

  private async executeOneShot(
    userPrompt: string,
    attachmentMessage: string,
    sessionPath: string,
    sessionId: string,
    agentId: string,
    usingContainer: boolean
  ): Promise<void> {
    // Combine attachment message with user prompt
    const combinedPrompt = attachmentMessage ? `${attachmentMessage}${userPrompt}` : userPrompt;

    // Log the user message to conversation history
    await this.logUserMessage(sessionPath, combinedPrompt, agentId);

    // Build environment
    const env = this.buildProviderEnvironment(sessionId, sessionPath, usingContainer);

    // Start provider invocation (one-shot mode)
    const handle = await this.startProviderInvocation(
      {
        provider: this.provider,
        agentId,
        sessionId,
        sessionPath,
        prompt: combinedPrompt,
        providerArgs: this.providerArgs,
        workingDirectory: sessionPath, // Use session sandbox, not process.cwd()
        additionalEnv: this.sanitizeEnv(env),
      },
      {
        onStdout: chunk => process.stdout.write(chunk),
        onStderr: chunk => process.stderr.write(chunk),
      }
    );

    // Wait for completion
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const resolveOnce = async () => {
        if (settled) return;
        settled = true;
        await handle.cleanup().catch(error => {
          console.warn(`⚠️  Failed to cleanup ${this.provider} invocation:`, error);
        });
        resolve();
      };
      const rejectOnce = async (error: unknown) => {
        if (settled) return;
        settled = true;
        await handle.cleanup().catch(cleanupError => {
          console.warn(`⚠️  Failed to cleanup ${this.provider} invocation:`, cleanupError);
        });
        reject(error);
      };

      handle.onExit(async () => {
        await resolveOnce();
      });

      handle.onError(async (error: Error) => {
        await rejectOnce(error);
      });
    });
  }

  private async executeInteractive(
    attachmentMessage: string,
    sessionPath: string,
    sessionId: string,
    agentId: string,
    usingContainer: boolean
  ): Promise<void> {
    // Prepare initial message (attachment message + initial message if provided)
    let initialMessage = this.initial && this.initial.trim() ? this.initial : '';
    if (attachmentMessage) {
      initialMessage = attachmentMessage + initialMessage;
    }

    if (initialMessage) {
      await this.logUserMessage(sessionPath, initialMessage, agentId);
    }

    let systemPrompt: string | null = null;
    try {
      const agentConfig = await this.getAgentConfig(agentId);
      const rawPrompt = agentConfig?.systemPrompt;
      if (rawPrompt && rawPrompt.trim().length > 0) {
        systemPrompt = rawPrompt.trim();
      }
    } catch (error) {
      if (this.verbose) {
        console.warn(
          `⚠️  [ProviderCliHandler] Failed to load system prompt for agent "${agentId}":`,
          error instanceof Error ? error.message : error
        );
      }
    }

    const prefillSegments: string[] = [];
    if (systemPrompt) {
      prefillSegments.push(`System: ${systemPrompt}`);
    }
    if (initialMessage) {
      prefillSegments.push(initialMessage);
    }
    const prefillInput = prefillSegments.length > 0 ? prefillSegments.join('\n\n') : null;

    // Build environment
    const env = this.buildProviderEnvironment(sessionId, sessionPath, usingContainer);

    if (this.verbose) {
      console.log(`\n🚀 Starting ${this.provider} CLI through provider invocation service...`);
      console.log(`  • Agent: ${agentId}`);
      console.log(`  • Session ID: ${sessionId}`);
      console.log(`  • Session Path: ${sessionPath}`);
      if (initialMessage) {
        console.log('  • Initial message captured');
      }
      if (this.providerArgs.length > 0) {
        console.log(`  • Additional ${this.provider} CLI args: ${this.providerArgs.join(' ')}`);
      }
    } else {
      console.log(`Starting ${this.provider} CLI…`);
    }

    // Run interactive session
    const shouldLaunchTerminal =
      !this.interactiveTerminalLaunched && !ProviderCliHandler.globalTerminalLaunched;

    // Set the flag BEFORE the call to prevent race conditions
    if (shouldLaunchTerminal) {
      this.interactiveTerminalLaunched = true;
      ProviderCliHandler.globalTerminalLaunched = true;
    }

    const { code, signal } = await this.runInteractiveProviderSession(
      {
        provider: this.provider,
        agentId,
        sessionId,
        sessionPath,
        providerArgs: this.providerArgs,
        workingDirectory: sessionPath, // Use session sandbox, not process.cwd()
        additionalEnv: this.sanitizeEnv(env),
        launchInteractiveTerminal: shouldLaunchTerminal,
      },
      {
        prefillInput,
      }
    );

    if (code === 0) {
      if (this.verbose) {
        console.log(`\n✅ ${this.provider} CLI session finished successfully`);
      }
    } else {
      const status =
        code !== null ? `code ${code}` : signal ? `signal ${signal}` : 'unknown status';
      console.log(`\n⚠️  ${this.provider} CLI session ended with ${status}`);
    }

    process.exit(code ?? 0);
  }

  /**
   * Build provider-specific environment variables
   * This is now minimal - most env building is in the adapters
   */
  private buildProviderEnvironment(
    sessionId: string,
    sessionPath: string,
    usingContainer: boolean
  ): Record<string, string> {
    const env: Record<string, string> = {
      ...(this.commandEnv ?? {}),
      AGLIT_SESSION_ID: sessionId,
      AGLIT_SESSION_PATH: sessionPath,
      AGLIT_SESSION_PATH_OVERRIDE: sessionPath,
      AGLIT_CLI_SOURCE: 'aglit-cli',
      // Run terminal commands inline (in the same terminal) instead of opening a new window
      AGLIT_CLI_INLINE: '1',
    };

    // Provider-specific environment is now built by adapters in the service layer
    // We just provide the base Aglit environment here

    return env;
  }
}
