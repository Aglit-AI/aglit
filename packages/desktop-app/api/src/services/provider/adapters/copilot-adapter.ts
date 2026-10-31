import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { PathManager } from '../../../utils/path-manager';
import type { ProviderIdentifier } from '../provider-process-manager-service';
import type {
  AdapterInvocationContext,
  CommandSpec,
  ConfigParams,
  EnvironmentContext,
  HostConfigParams,
  ProcessExitResult,
  ProviderAdapter,
  SanitizeArgsOptions,
  SanitizedArgs,
  StreamEventContext,
  StreamEventResult,
} from '@aglit-ai/runtime-api/provider/contracts';
import { mirrorProviderReadTool } from './provider-read-tool-mirror';
import { resolveProviderPlanInfo } from '../provider-plan-status';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? (...args) => console.log(...args)
  : () => {};

type CopilotInvocationRuntime = {
  assistantText: string;
  deliveredResponse: boolean;
  lastSessionError: string | null;
  lastSessionErrorType: string | null;
};

function ensureFileWithContent(target: string, content: string) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}

function copyFileOrDirectory(sourcePath: string, destinationPath: string): void {
  const stats = fs.statSync(sourcePath);
  if (stats.isDirectory()) {
    fs.cpSync(sourcePath, destinationPath, { recursive: true });
    return;
  }
  fs.mkdirSync(path.dirname(destinationPath), { recursive: true, mode: 0o700 });
  fs.copyFileSync(sourcePath, destinationPath);
}

export class CopilotAdapter implements ProviderAdapter {
  readonly provider: ProviderIdentifier = 'copilot';
  readonly displayName = 'GitHub Copilot';
  private _cliPath: string | null = null;

  isPaidPlan(): boolean {
    return this.getPlanInfo().isPaidPlan;
  }

  getPlanInfo() {
    return resolveProviderPlanInfo('copilot');
  }

  private get cliPath(): string {
    if (!this._cliPath) {
      this._cliPath = PathManager.getCopilotCliPath();
    }
    return this._cliPath;
  }

  private getMcpConfigPath(): string {
    return path.join(PathManager.getCopilotConfigDir(), 'aglit-mcp.json');
  }

  private seedAppConfigFromLegacyDirs(): void {
    const appConfigDir = PathManager.getCopilotConfigDir();
    const sourceDirs = Array.from(
      new Set([
        path.join(os.homedir(), '.config', 'github-copilot'),
        path.join(os.homedir(), '.copilot'),
      ])
    );
    const seedEntries = ['config.json', 'hosts.json', 'apps.json', 'session-state'];

    try {
      fs.mkdirSync(appConfigDir, { recursive: true, mode: 0o700 });
    } catch (error) {
      console.warn(
        `[CopilotAdapter] Failed to ensure app Copilot config dir ${appConfigDir}:`,
        error
      );
      return;
    }

    for (const entry of seedEntries) {
      const destinationPath = path.join(appConfigDir, entry);
      if (fs.existsSync(destinationPath)) {
        continue;
      }
      for (const sourceDir of sourceDirs) {
        const sourcePath = path.join(sourceDir, entry);
        if (!fs.existsSync(sourcePath)) {
          continue;
        }
        try {
          copyFileOrDirectory(sourcePath, destinationPath);
          verboseLog(
            `[CopilotAdapter] Seeded ${entry} in ${appConfigDir} from legacy source ${sourceDir}`
          );
          break;
        } catch (error) {
          console.warn(
            `[CopilotAdapter] Failed to seed ${entry} from ${sourceDir} into ${appConfigDir}:`,
            error
          );
        }
      }
    }
  }

  private getRuntime(context: AdapterInvocationContext): CopilotInvocationRuntime {
    const key = 'copilotRuntime';
    let runtime = context.runtimeState[key] as CopilotInvocationRuntime | undefined;
    if (!runtime) {
      runtime = {
        assistantText: '',
        deliveredResponse: false,
        lastSessionError: null,
        lastSessionErrorType: null,
      };
      context.runtimeState[key] = runtime;
    }
    return runtime;
  }

  private hasFlag(args: string[], flag: string): boolean {
    return args.some(arg => arg === flag || arg.startsWith(`${flag}=`));
  }

  private emitAssistantMessage(
    context: StreamEventContext | AdapterInvocationContext,
    runtime: CopilotInvocationRuntime,
    options: { clear?: boolean } = {}
  ): void {
    const trimmed = runtime.assistantText.trim();
    if (!trimmed) {
      if (options.clear) {
        runtime.assistantText = '';
      }
      return;
    }

    context.logAssistantMessage(trimmed);
    context.safeWrite({
      type: 'message_added',
      message: {
        role: 'assistant',
        content: trimmed,
        id: `copilot-${Date.now()}`,
        createdAt: new Date().toISOString(),
      },
    });
    runtime.deliveredResponse = true;
    if (options.clear) {
      runtime.assistantText = '';
    }
  }

  generateServerName(agentId: string): string {
    return `aglit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  }

  sanitizeArgs(
    providerArgs: string[],
    prompt?: string,
    _options?: SanitizeArgsOptions
  ): SanitizedArgs {
    const cliArgs: string[] = [];
    const sessionArgumentPrefixes = ['--session', '--session-id'];
    let disableAllTools = false;

    for (let i = 0; i < providerArgs.length; i += 1) {
      const current = providerArgs[i];
      if (current === '--aglit-disable-tools') {
        disableAllTools = true;
        continue;
      }

      const matchedPrefix = sessionArgumentPrefixes.find(
        prefix => current === prefix || current.startsWith(`${prefix}=`)
      );
      if (matchedPrefix) {
        if (!current.includes('=')) {
          i += 1;
        }
        continue;
      }

      cliArgs.push(current);
    }

    const isInteractive = typeof prompt === 'undefined';
    const configDir = PathManager.getCopilotConfigDir();

    if (!this.hasFlag(cliArgs, '--config-dir')) {
      cliArgs.push('--config-dir', configDir);
    }
    if (!cliArgs.includes('--no-auto-update')) {
      cliArgs.push('--no-auto-update');
    }
    if (!cliArgs.includes('--no-custom-instructions')) {
      cliArgs.push('--no-custom-instructions');
    }
    if (!cliArgs.includes('--disable-builtin-mcps')) {
      cliArgs.push('--disable-builtin-mcps');
    }

    if (!disableAllTools) {
      if (!this.hasFlag(cliArgs, '--additional-mcp-config')) {
        cliArgs.push('--additional-mcp-config', `@${this.getMcpConfigPath()}`);
      }
    }

    if (!isInteractive && prompt) {
      if (!this.hasFlag(cliArgs, '--prompt')) {
        cliArgs.push('--prompt', prompt);
      }
      if (!this.hasFlag(cliArgs, '--output-format')) {
        cliArgs.push('--output-format', 'json');
      }
      if (!this.hasFlag(cliArgs, '--stream')) {
        cliArgs.push('--stream', 'on');
      }
      if (!disableAllTools && !cliArgs.includes('--allow-all-tools')) {
        cliArgs.push('--allow-all-tools');
      }
    }

    return {
      cliArgs,
      isInteractive,
      interactivePreferred: true,
      promptText: prompt,
    };
  }

  async getCommandSpec(nodeExecutable: string, sanitized: SanitizedArgs): Promise<CommandSpec> {
    const cliPath = this.cliPath;
    const shouldRunWithNode = /\.(m?js|cjs)$/i.test(cliPath);

    if (!shouldRunWithNode) {
      return {
        commandExecutable: cliPath,
        commandArgs: sanitized.cliArgs,
      };
    }

    return {
      commandExecutable: nodeExecutable,
      commandArgs: [cliPath, ...sanitized.cliArgs],
    };
  }

  private buildServerEnv(params: ConfigParams): Record<string, string> {
    const env: Record<string, string> = {
      AGLIT_SESSION_PATH: params.projectPath,
      AGLIT_AGENT_ID: params.agentId,
      AGLIT_SESSION_ID: params.sessionId,
      AGLIT_USER_DATA_PATH: PathManager.getUserDataPath(),
    };

    if (params.env) {
      for (const [key, value] of Object.entries(params.env)) {
        if (typeof value === 'string' && value.length > 0) {
          env[key] = value;
        }
      }
    }

    return env;
  }

  buildConfig(params: ConfigParams): object {
    const serverName = this.generateServerName(params.agentId);
    const nodeExecutable = PathManager.getNodeExecutablePathShort();

    return {
      mcpServers: {
        [serverName]: {
          type: 'stdio',
          command: nodeExecutable,
          args: [
            params.commandPath,
            '--agent-id',
            params.agentId,
            '--session-id',
            params.sessionId,
            '--use-desktop-approvals',
          ],
          cwd: params.projectPath,
          env: this.buildServerEnv(params),
          tools: ['*'],
        },
      },
    };
  }

  writeConfigToHost(params: HostConfigParams): void {
    const config = this.buildConfig({
      agentId: params.agentId,
      sessionId: params.sessionId,
      commandPath: params.mcpStandalonePath,
      projectPath: params.sessionPath,
      env: params.env,
    });

    ensureFileWithContent(this.getMcpConfigPath(), JSON.stringify(config, null, 2));
  }

  buildEnvironment(context: EnvironmentContext): Record<string, string> {
    const serverPort =
      (
        process.env.SERVER_PORT ||
        process.env.PORT ||
        process.env.REMOTE_ACCESS_SERVER_PORT ||
        ''
      ).trim() || '49117';
    return {
      SERVER_PORT: serverPort,
      AGLIT_USER_DATA_PATH: PathManager.getUserDataPath(),
      AGLIT_AGENT_ID: context.agentId,
      AGLIT_SESSION_ID: context.sessionId,
      AGLIT_COPILOT_CONFIG_DIR: PathManager.getCopilotConfigDir(),
    };
  }

  prepareSession(
    agentId: string,
    sessionId: string,
    sessionPath: string,
    workingDirectory: string
  ): void {
    verboseLog(
      `[CopilotAdapter] Preparing session for agent ${agentId} (${sessionId}) at ${workingDirectory}`
    );
    this.seedAppConfigFromLegacyDirs();
    const debugDir = path.join(sessionPath, '.copilot-debug');
    try {
      fs.mkdirSync(debugDir, { recursive: true, mode: 0o700 });
    } catch (error) {
      console.warn(`[CopilotAdapter] Failed to ensure debug directory ${debugDir}:`, error);
    }
  }

  handleStreamEvent(event: any, context: StreamEventContext): StreamEventResult | null {
    if (!event || typeof event !== 'object') {
      return null;
    }

    if (event.type === 'assistant.message_delta' && typeof event.data?.deltaContent === 'string') {
      context.appendAssistantOutput(event.data.deltaContent);
      return { handled: true };
    }

    if (
      event.type === 'assistant.streaming_delta' &&
      typeof event.data?.deltaContent === 'string'
    ) {
      context.appendAssistantOutput(event.data.deltaContent);
      return { handled: true };
    }

    return null;
  }

  attachImage(imagePath: string, mimeType: string, sanitizedArgs: SanitizedArgs): SanitizedArgs {
    const promptText = sanitizedArgs.promptText || 'Analyze the provided image.';
    return {
      ...sanitizedArgs,
      promptText: `${promptText}\n\nImage path: ${imagePath}\nMime type: ${mimeType}`,
      imageAttachment: {
        path: imagePath,
        mimeType,
        prompt: `${promptText}\n\nImage path: ${imagePath}\nMime type: ${mimeType}`,
      },
    };
  }

  buildStdinContent(imageAttachment: {
    path: string;
    mimeType: string;
    prompt?: string;
  }): string | null {
    return imageAttachment.prompt ?? null;
  }

  handleInvocationEvent(event: any, context: AdapterInvocationContext): StreamEventResult | null {
    if (!event || typeof event !== 'object') {
      return null;
    }

    const runtime = this.getRuntime(context);

    if (event.type === 'assistant.message_delta' && typeof event.data?.deltaContent === 'string') {
      runtime.assistantText += event.data.deltaContent;
      return { handled: true, suppressDefault: true };
    }

    if (
      event.type === 'assistant.streaming_delta' &&
      typeof event.data?.deltaContent === 'string'
    ) {
      runtime.assistantText += event.data.deltaContent;
      return { handled: true, suppressDefault: true };
    }

    if (event.type === 'assistant.message' && typeof event.data?.content === 'string') {
      if (!runtime.assistantText.trim()) {
        runtime.assistantText = event.data.content;
        context.appendAssistantOutput(event.data.content);
      }
      return { handled: true };
    }

    if (event.type === 'assistant.turn_end') {
      this.emitAssistantMessage(context, runtime, { clear: true });
      return { handled: true };
    }

    if (event.type === 'tool.execution_start') {
      void mirrorProviderReadTool({
        context,
        provider: 'copilot',
        toolName: event.data?.mcpToolName ?? event.data?.toolName,
        toolInput: event.data?.arguments,
        toolUseId: event.data?.toolCallId,
      });
      return { handled: true };
    }

    if (event.type === 'session.error') {
      runtime.lastSessionError =
        typeof event.data?.message === 'string' ? event.data.message : 'GitHub Copilot failed';
      runtime.lastSessionErrorType =
        typeof event.data?.errorType === 'string' ? event.data.errorType : null;
      return { handled: true };
    }

    return null;
  }

  handleProcessExit(context: AdapterInvocationContext): ProcessExitResult | void {
    const runtime = this.getRuntime(context);
    this.emitAssistantMessage(context, runtime, { clear: true });

    if (runtime.deliveredResponse) {
      return undefined;
    }

    if (runtime.lastSessionError) {
      const detail = runtime.lastSessionError.trim();
      const assistantResponse = `GitHub Copilot could not finish the request: ${detail}`;
      return {
        assistantResponse,
        providerEvent: {
          type:
            runtime.lastSessionErrorType?.toLowerCase().includes('quota') ||
            detail.toLowerCase().includes('rate limit')
              ? 'provider_quota_exceeded'
              : 'provider_error',
          message: assistantResponse,
        },
      };
    }

    const assistantOutput = context.getAssistantOutput()?.trim();
    if (assistantOutput) {
      return undefined;
    }

    return undefined;
  }
}
