import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { CallToolResult } from '@aglit-ai/types';
import { container } from 'tsyringe';

import { PathManager } from '../../../../../utils/path-manager';
import type { FileStorageManager } from '../../../../core/file-storage-manager';
import { TerminalService, type RegistryTerminalAdmission } from '../../../../core/terminal/terminal-automation-service';
import { formatShellInvocation } from '../../../../core/terminal/terminal-shell-command';
import { appendSessionTimelineEntry } from '../../../../chat/session-timeline-log';
import type {
  AdapterInvocationContext,
  EnvironmentContext,
  HostConfigParams,
  ProviderAdapter,
} from '@aglit-ai/runtime-api/provider/contracts';
import { ClaudeAdapter } from '../../../../provider/adapters/claude-adapter';
import { DesktopCodexAdapter as CodexAdapter } from '../../../../../runtime/desktop-codex-platform';
import { mirrorCodexNativeSearchJsonl } from '../../../../provider/adapters/provider-native-search-mirror';
import { resolveAglitPublicModelProxyAccessToken } from '../../../../provider/model-proxy-token';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

type SupportedCodeProvider = 'claude' | 'codex';

interface CodeLaunchArgs {
  action?: string;
  provider?: string;
  projectPath?: string;
  oneshot?: boolean;
  task?: string;
  providerArgs?: string[];
  inheritTools?: boolean;
}

type OneshotCompletion = {
  exitCode?: number;
  exitSignal?: number;
  fullOutput: string;
  outputPreview: string;
};

type OneshotEvidence = {
  worktreePath?: string;
  pullRequestUrl?: string;
  proofPath?: string;
};

type ProviderPresentation = {
  provider: SupportedCodeProvider;
  displayName: string;
  appIcon: string;
  appId: string;
};

type CodeExecutionContext = {
  callerAgentId: string;
  callerSessionId: string;
  mcpAgentId: string;
  mcpSessionId: string;
  inheritTools: boolean;
  toolContextMode: 'isolated' | 'inherited';
  autoApproveToolsEnabled: boolean;
};

const CODE_SESSION_PREFIX = 'code';
const CODE_AGENT_PREFIX = 'code-agent';
const ROOT_AGENT_ID = 'root-agent';
const SESSION_CONFIG_FILENAME = 'session-config.json';
const ISOLATED_CODE_AGENT_TTL_MS = 12 * 60 * 60 * 1000;
const CODE_RUN_PROGRESS_INITIAL_DELAY_MS = 30_000;
const CODE_RUN_PROGRESS_INTERVAL_MS = 30_000;
const DEFAULT_PUBLIC_MODEL_PROXY_BASE_URL = 'https://console.aglit.ai/api/models/v1';

export const resolveCodeCallerSessionPath = (params: {
  userDataPath: string;
  agentId: string;
  sessionId: string;
}): string => {
  const agentSessionPath = path.join(
    params.userDataPath,
    'agents',
    params.agentId,
    'sessions',
    params.sessionId
  );
  const topLevelSessionPath = path.join(params.userDataPath, 'sessions', params.sessionId);

  // Agent-scoped storage is the canonical conversation path for managed agents. Direct tool
  // execution can also create a top-level compatibility directory with the same session ID; that
  // duplicate must not capture provider replay/tool-preview entries or the real chat will never
  // render them. Root/legacy sessions still fall back to top-level storage when no scoped session
  // exists.
  return fs.existsSync(agentSessionPath) ? agentSessionPath : topLevelSessionPath;
};

export class CodeTool extends BaseTool {
  get id(): string {
    return 'p1_code';
  }

  get description(): string {
    return 'Launch Claude or Codex coding CLI in a required project path with Aglit MCP server wiring. By default the launched coding session uses an isolated no-tools MCP context so implementation runs do not inherit the current agent tools. Set inheritTools=true only when the coding run should reuse the current agent tool surface.';
  }

  get shortDescription(): string {
    return 'Launch a coding CLI in an isolated MCP context by default.';
  }

  get categories(): string[] {
    return ['Builder', 'Terminal'];
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const acceptedKeys = new Set(['action', 'provider', 'projectPath', 'task', 'inheritTools', 'oneshot', 'providerArgs']);
    if (!args || typeof args !== 'object' || Array.isArray(args) ||
        Object.keys(args).some(key => !acceptedKeys.has(key))) {
      return this.createErrorResult('Invalid or unknown coding CLI inputs.', { windowId: 'system' });
    }
    if (args.providerArgs !== undefined &&
        (!Array.isArray(args.providerArgs) || args.providerArgs.some(value => typeof value !== 'string'))) {
      return this.createErrorResult('providerArgs must be an array of strings.', { windowId: 'system' });
    }
    const parsed = args as CodeLaunchArgs;
    const rawAction =
      typeof parsed.action === 'string' && parsed.action.trim().length > 0
        ? parsed.action.trim().toLowerCase()
        : 'launch';
    const action = rawAction === 'run' || rawAction === 'start' ? 'launch' : rawAction;
    if (action !== 'launch') {
      return this.createErrorResult(
        `Unsupported action: ${rawAction}. p1_code only supports action="launch" (aliases accepted: "run", "start").`,
        { windowId: 'system' }
      );
    }

    const provider = this.parseProvider(parsed.provider);
    if (!provider) {
      return this.createErrorResult(
        'provider is required and must be one of: claude, codex',
        { windowId: 'system' }
      );
    }

    const projectPathInput =
      typeof parsed.projectPath === 'string' ? parsed.projectPath.trim() : '';
    if (!projectPathInput) {
      return this.createErrorResult('projectPath is required.', { windowId: 'system' });
    }

    const terminalService = this.getTerminalService();
    let terminalAdmission: RegistryTerminalAdmission;
    try {
      if (!context) throw new Error('An authenticated registry execution context is required.');
      terminalAdmission = await terminalService.admitRegistryTerminal(context);
      const settings = terminalAdmission.securitySettings;
      // Adapter preparation writes host configuration before the CLI starts. A
      // restricted shell cannot contain those backend writes, so reject first.
      if (settings.executionMode !== 'unrestricted' || settings.enableNetworking === false ||
          settings.networkAccess === 'none' || settings.networkAccess === 'proxy' ||
          !Array.isArray(settings.allowedCommands) || !settings.allowedCommands.includes('*') ||
          !Array.isArray(settings.allowedReadDirectories) || !settings.allowedReadDirectories.includes('*') ||
          !Array.isArray(settings.allowedWriteDirectories) || !settings.allowedWriteDirectories.includes('*')) {
        throw new Error('Coding CLI host setup requires an unrestricted assigned terminal profile with networking enabled.');
      }
    } catch (error) {
      return this.createErrorResult(
        error instanceof Error ? error.message : String(error),
        { windowId: 'system' }
      );
    }

    const expandedProjectPath = PathManager.expandTilde(projectPathInput);
    const projectPath = path.resolve(expandedProjectPath);
    if (!this.isDirectory(projectPath)) {
      return this.createErrorResult(
        `projectPath does not exist or is not a directory: ${projectPath}`,
        { windowId: 'system' }
      );
    }

    const oneshot = parsed.oneshot !== false;
    const task = typeof parsed.task === 'string' ? parsed.task.trim() : '';
    if (task.length === 0) {
      return this.createErrorResult('task is required.', { windowId: 'system' });
    }

    const providerArgs = Array.isArray(parsed.providerArgs)
      ? parsed.providerArgs.filter((value): value is string => typeof value === 'string')
      : [];
    const providerPresentation = this.resolveProviderPresentation(provider);
    const executionContext = await this.resolveExecutionContext(parsed, context, provider);

    try {
      const adapter = this.getAdapter(provider);
      const mcpStandalonePath = PathManager.getMCPStandalonePath();

      const envContext: EnvironmentContext = {
        sessionPath: projectPath,
        sessionId: executionContext.mcpSessionId,
        agentId: executionContext.mcpAgentId,
        workingDirectory: projectPath,
      };
      const providerEnv = adapter.buildEnvironment(envContext);
      if (provider === 'codex') {
        providerEnv.AGLIT_CODEX_NATIVE_SEARCH_ENABLED = '1';
        providerEnv.AGLIT_CODEX_NATIVE_SEARCH_WORKSPACE_PATH = projectPath;
        if (executionContext.autoApproveToolsEnabled) {
          providerEnv.AGLIT_AUTO_APPROVE_TOOLS = '1';
        }
        const proxyResolution = await this.applyCodexModelProxyEnv(providerEnv);
        if (!proxyResolution.configured) {
          return this.decorateResultWithPresentation(
            this.createErrorResult(
              [
                'Codex code sessions require the Aglit model proxy, but no usable proxy token was available.',
                `Reasons: ${proxyResolution.reasons.join(', ') || 'unknown'}`,
              ].join(' '),
              {
                windowId: 'system',
                provider,
                projectPath,
                diagnostics: proxyResolution.diagnostics,
              }
            ),
            providerPresentation
          );
        }
      }

      const hostConfigParams: HostConfigParams = {
        agentId: executionContext.mcpAgentId,
        sessionId: executionContext.mcpSessionId,
        sessionPath: projectPath,
        mcpStandalonePath,
        appPath: process.cwd(),
        hostHomeDir: os.homedir(),
        env: providerEnv,
      };

      await adapter.prepareSession(
        executionContext.mcpAgentId,
        executionContext.mcpSessionId,
        projectPath,
        projectPath,
        { env: providerEnv }
      );
      adapter.writeConfigToHost(hostConfigParams);

      const prompt = this.buildTaskPrompt(task, oneshot);
      const effectiveProviderArgs =
        provider === 'codex' && !providerArgs.includes('--aglit-enable-native-search-tools')
          ? [...providerArgs, '--aglit-enable-native-search-tools']
          : providerArgs;
      const sanitized = adapter.sanitizeArgs(effectiveProviderArgs, oneshot ? prompt : undefined);
      const commandSpec = await adapter.getCommandSpec(this.getNodeExecutablePath(), sanitized);
      const commandLine = this.buildCommandLine(
        commandSpec.commandExecutable,
        commandSpec.commandArgs
      );

      const terminal = await this.launchPtyTerminalSession({
        terminalService,
        terminalAdmission,
        agentId: executionContext.callerAgentId,
        sessionId: executionContext.callerSessionId || executionContext.mcpSessionId,
        projectPath,
        providerEnv,
        commandLine,
      });

      if (!oneshot) {
        void (async () => {
          await new Promise(resolve => setTimeout(resolve, 1200));
          try {
            await terminalService.sendInput(terminal.windowId, `${prompt}\r`, false);
          } catch (error) {
            console.warn('[CodeTool] Failed to submit initial interactive task:', error);
          }
        })();
      }

      const mode = oneshot ? 'oneshot' : 'interactive';
      const actionNote =
        rawAction !== 'launch' ? ` Interpreted action "${rawAction}" as "launch".` : '';

      if (oneshot) {
        const completion = await this.waitForOneshotCompletion(
          terminalService,
          terminal.windowId,
          context
        );
        if (provider === 'codex' && typeof adapter.handleStdoutChunk === 'function') {
          const callerSessionId = executionContext.callerSessionId || executionContext.mcpSessionId;
          const callerSessionPath = resolveCodeCallerSessionPath({
            userDataPath: PathManager.getUserDataPath(),
            agentId: executionContext.callerAgentId,
            sessionId: callerSessionId,
          });
          const replayContext: AdapterInvocationContext = {
            agentId: executionContext.callerAgentId,
            sessionId: callerSessionId,
            sessionPath: callerSessionPath,
            workingDirectory: projectPath,
            toolUseDir: path.join(callerSessionPath, 'tool-use'),
            safeWrite: () => undefined,
            logAssistantMessage: () => undefined,
            appendAssistantOutput: () => undefined,
            getAssistantOutput: () => '',
            requestAbortDueToToolError: () => undefined,
            verboseLog: () => undefined,
            runtimeState: {},
          };
          adapter.handleStdoutChunk(
            { raw: completion.fullOutput, stripped: completion.fullOutput },
            replayContext
          );
          await mirrorCodexNativeSearchJsonl({
            context: replayContext,
            output: completion.fullOutput,
          });
        }
        const evidence = this.extractOneshotEvidence(completion.fullOutput);
        const payload = {
          action: 'launch',
          success: (completion.exitCode ?? 0) === 0,
          provider,
          projectPath,
          terminalId: terminal.windowId,
          streamId: terminal.streamId,
          codeSessionId: executionContext.mcpSessionId,
          inheritTools: executionContext.inheritTools,
          toolContextMode: executionContext.toolContextMode,
          oneshot,
          mode,
          completed: true,
          exitCode: completion.exitCode,
          exitSignal: completion.exitSignal,
          outputPreview: completion.outputPreview,
          fullOutput: completion.fullOutput,
          worktreePath: evidence.worktreePath,
          pullRequestUrl: evidence.pullRequestUrl,
          proofPath: evidence.proofPath,
          autoApproveToolsEnabled: executionContext.autoApproveToolsEnabled,
        };
        const evidenceSummary = [
          evidence.worktreePath ? `Worktree: ${evidence.worktreePath}` : null,
          evidence.pullRequestUrl ? `Pull request: ${evidence.pullRequestUrl}` : null,
          evidence.proofPath ? `Proof: ${evidence.proofPath}` : null,
        ]
          .filter(Boolean)
          .join('\n');
        const completionMessage = [
          `Completed ${provider} code session in ${mode} mode at ${projectPath}. Terminal ID: ${terminal.windowId}.`,
          completion.exitCode !== undefined ? `Exit code: ${completion.exitCode}.` : null,
          evidenceSummary.length > 0 ? `Evidence:\n${evidenceSummary}` : null,
          completion.outputPreview.length > 0
            ? `Output preview:\n${completion.outputPreview}`
            : 'No terminal output captured.',
        ]
          .filter(Boolean)
          .join('\n\n');

        if ((completion.exitCode ?? 0) !== 0) {
          return this.decorateResultWithPresentation(
            {
              content: [{ type: 'text', text: completionMessage }],
              isError: true,
              _meta: {
                windowId: 'system',
                toolName: this.name,
                error: `Code session exited with code ${completion.exitCode ?? 'unknown'}.`,
                result: payload,
              },
            },
            providerPresentation
          );
        }

        return this.decorateResultWithPresentation(
          this.createSuccessResult(payload, 'system', `${completionMessage}${actionNote}`),
          providerPresentation
        );
      }

      return this.decorateResultWithPresentation(
        this.createSuccessResult(
          {
            action: 'launch',
            success: true,
            provider,
            projectPath,
            terminalId: terminal.windowId,
            streamId: terminal.streamId,
            codeSessionId: executionContext.mcpSessionId,
            inheritTools: executionContext.inheritTools,
            toolContextMode: executionContext.toolContextMode,
            oneshot,
            mode,
            autoApproveToolsEnabled: executionContext.autoApproveToolsEnabled,
          },
          'system',
          `Started ${provider} code session in ${mode} mode at ${projectPath}. Terminal ID: ${terminal.windowId}.${actionNote}`
        ),
        providerPresentation
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.decorateResultWithPresentation(
        this.createErrorResult(`Failed to launch code session: ${message}`, {
          windowId: 'system',
          provider,
          projectPath,
        }),
        providerPresentation
      );
    }
  }

  private async resolveExecutionContext(
    args: CodeLaunchArgs,
    context: ToolExecutionContext | undefined,
    provider: SupportedCodeProvider
  ): Promise<CodeExecutionContext> {
    const callerAgentId =
      typeof context?.agentId === 'string' && context.agentId.trim().length > 0
        ? context.agentId.trim()
        : ROOT_AGENT_ID;
    const callerSessionId = typeof context?.sessionId === 'string' ? context.sessionId.trim() : '';
    const inheritTools = args.inheritTools === true;

    if (inheritTools) {
      const mcpSessionId = callerSessionId || this.createCodeSessionId(provider);
      return {
        callerAgentId,
        callerSessionId,
        mcpAgentId: callerAgentId,
        mcpSessionId,
        inheritTools: true,
        toolContextMode: 'inherited',
        autoApproveToolsEnabled: await this.ensureRootAgentAutoApprove(context),
      };
    }

    const mcpSessionId = this.createCodeSessionId(provider);
    const mcpAgentId = this.ensureIsolatedCodeAgent(provider, mcpSessionId);
    return {
      callerAgentId,
      callerSessionId,
      mcpAgentId,
      mcpSessionId,
      inheritTools: false,
      toolContextMode: 'isolated',
      autoApproveToolsEnabled: await this.ensureSessionAutoApprove({
        agentId: mcpAgentId,
        sessionId: mcpSessionId,
      }),
    };
  }

  private ensureIsolatedCodeAgent(provider: SupportedCodeProvider, sessionId: string): string {
    const fallbackId = `${CODE_AGENT_PREFIX}-${provider}-${sessionId}`;
    try {
      const agentManagementService = container.resolve<any>('AgentManagementService');
      if (typeof agentManagementService?.registerEphemeralAgent !== 'function') {
        return fallbackId;
      }
      const registered = agentManagementService.registerEphemeralAgent(
        {
          id: fallbackId,
          name: `${this.resolveProviderPresentation(provider).displayName} Code Runner`,
          hidden: true,
          toolIds: [],
          systemPrompt: 'Run coding tasks without inheriting parent-agent tools.',
        },
        { ttlMs: ISOLATED_CODE_AGENT_TTL_MS }
      );
      return typeof registered?.id === 'string' && registered.id.trim().length > 0
        ? registered.id.trim()
        : fallbackId;
    } catch (error) {
      console.warn('[CodeTool] Failed to register isolated code agent:', error);
      return fallbackId;
    }
  }

  private resolveProviderPresentation(provider: SupportedCodeProvider): ProviderPresentation {
    switch (provider) {
      case 'claude':
        return {
          provider,
          displayName: 'Claude',
          appIcon: '/claude.png',
          appId: 'claude',
        };
      case 'codex':
        return {
          provider,
          displayName: 'Codex',
          appIcon: '/openai-favicon.png',
          appId: 'codex',
        };
    }
  }

  private decorateResultWithPresentation(
    result: CallToolResult,
    presentation: ProviderPresentation
  ): CallToolResult {
    const resultMeta =
      result._meta && typeof result._meta === 'object'
        ? (result._meta as Record<string, unknown>)
        : {};
    const actionLabel = `Launch ${presentation.displayName} CLI`;

    return {
      ...result,
      _meta: {
        ...resultMeta,
        resolvedToolId: this.id,
        displayName: this.displayName,
        actionLabel,
        appIcon: presentation.appIcon,
        appId: presentation.appId,
      },
    };
  }

  private async launchPtyTerminalSession(params: {
    terminalService: TerminalService;
    terminalAdmission: RegistryTerminalAdmission;
    agentId: string;
    sessionId: string;
    projectPath: string;
    providerEnv: Record<string, string>;
    commandLine: string;
  }): Promise<{ windowId: string; streamId: string }> {
    const terminalId = params.terminalService.generateTerminalId();
    const session = await params.terminalService.getOrCreateSession(
      params.sessionId,
      {
        ...params.terminalAdmission.securitySettings,
        profileId: params.terminalAdmission.profileId,
        nativeRegistryAdmission: params.terminalAdmission.receipt,
        windowId: terminalId,
        workingDirectory: params.projectPath,
        environmentVariables: params.providerEnv,
        autoRunCommand: params.commandLine,
        privacyMode: 'standard',
      },
      params.agentId
    );

    return {
      windowId: session.windowId,
      streamId: session.windowId,
    };
  }

  private parseProvider(value: string | undefined): SupportedCodeProvider | null {
    const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (normalized === 'claude' || normalized === 'codex') {
      return normalized;
    }
    return null;
  }

  private getAdapter(provider: SupportedCodeProvider): ProviderAdapter {
    switch (provider) {
      case 'claude':
        return new ClaudeAdapter();
      case 'codex':
        return new CodexAdapter();
    }
  }

  private createCodeSessionId(provider: SupportedCodeProvider): string {
    const entropy = Math.random().toString(36).slice(2, 8);
    return `${CODE_SESSION_PREFIX}-${provider}-${Date.now().toString(36)}-${entropy}`;
  }

  private buildTaskPrompt(task: string, oneshot: boolean): string {
    const modeInstruction = oneshot
      ? 'Execution mode: run the task end-to-end and exit when finished.'
      : 'Execution mode: stay interactive after handling the initial task.';
    return [
      modeInstruction,
      'When finished, print these lines exactly once with concrete values or N/A:',
      'AGLIT_WORKTREE_PATH=/absolute/path/or/N/A',
      'AGLIT_PR_URL=https://github.com/owner/repo/pull/123 or N/A',
      'AGLIT_PROOF_PATH=/absolute/path/or/N/A',
      '',
      'Task:',
      task,
    ].join('\n');
  }

  private getNodeExecutablePath(): string {
    try {
      return PathManager.getNodeExecutablePath();
    } catch {
      return process.execPath;
    }
  }

  private getTerminalService(): TerminalService {
    try {
      return container.resolve<TerminalService>('TerminalService');
    } catch {
      return container.resolve(TerminalService);
    }
  }

  private getStorageManager(): FileStorageManager {
    try {
      return container.resolve<FileStorageManager>('FileStorageManager');
    } catch {
      return container.resolve<FileStorageManager>('StorageManager');
    }
  }

  private buildCommandLine(commandExecutable: string, commandArgs: string[]): string {
    return formatShellInvocation([commandExecutable, ...commandArgs], this.getCommandShellFlavor());
  }

  private getCommandShellFlavor(): 'powershell' | 'posix' {
    return process.platform === 'win32' ? 'powershell' : 'posix';
  }

  private isDirectory(targetPath: string): boolean {
    try {
      return fs.statSync(targetPath).isDirectory();
    } catch {
      return false;
    }
  }

  private async waitForOneshotCompletion(
    terminalService: TerminalService,
    terminalId: string,
    context?: ToolExecutionContext
  ): Promise<OneshotCompletion> {
    const startedAt = Date.now();
    let nextProgressAt = startedAt + CODE_RUN_PROGRESS_INITIAL_DELAY_MS;
    while (terminalService.hasLiveSession(terminalId)) {
      this.throwIfAborted(context?.abortSignal);
      const now = Date.now();
      if (now >= nextProgressAt) {
        this.emitOneshotProgress(terminalService, terminalId, now - startedAt, context);
        nextProgressAt = now + CODE_RUN_PROGRESS_INTERVAL_MS;
      }
      await this.sleep(250, context?.abortSignal);
    }

    this.throwIfAborted(context?.abortSignal);

    const session = terminalService.getSession(terminalId);
    const fullOutput = terminalService.getTerminalBacklog(terminalId).trim();
    return {
      exitCode: session?.lastExitCode,
      exitSignal: session?.lastExitSignal,
      fullOutput,
      outputPreview: this.buildOutputPreview(fullOutput),
    };
  }

  private buildOutputPreview(output: string): string {
    if (!output) {
      return '';
    }
    const normalized = output
      .split('\n')
      .map(line => line.trimEnd())
      .filter(line => line.trim().length > 0);
    const tail = normalized.slice(-12).join('\n').trim();
    return tail.length <= 4000 ? tail : tail.slice(-4000);
  }

  private async applyCodexModelProxyEnv(env: Record<string, string>): Promise<{
    configured: boolean;
    reasons: string[];
    diagnostics?: unknown;
  }> {
    if (env.AGLIT_PUBLIC_API_ACCESS_TOKEN?.trim() || env.AGLIT_PROXY_DUMMY_TOKEN?.trim()) {
      return { configured: true, reasons: [] };
    }
    try {
      const resolution = await resolveAglitPublicModelProxyAccessToken(
        this.getStorageManager(),
        null,
        { allowDesktopTokenFallback: true }
      );
      if (resolution.token?.trim()) {
        env.AGLIT_PUBLIC_API_ACCESS_TOKEN = resolution.token.trim();
        env.AGLIT_PUBLIC_MODEL_PROXY_BASE_URL = this.resolvePublicModelProxyBaseUrl();
        return { configured: true, reasons: [] };
      }
      return {
        configured: false,
        reasons: resolution.diagnostics.unavailableReasons,
        diagnostics: resolution.diagnostics,
      };
    } catch (error) {
      return {
        configured: false,
        reasons: [error instanceof Error ? error.message : String(error)],
      };
    }
  }

  private resolvePublicModelProxyBaseUrl(): string {
    return (process.env.AGLIT_PUBLIC_MODEL_PROXY_BASE_URL || DEFAULT_PUBLIC_MODEL_PROXY_BASE_URL)
      .trim()
      .replace(/\/+$/, '');
  }

  private emitOneshotProgress(
    terminalService: TerminalService,
    terminalId: string,
    elapsedMs: number,
    context?: ToolExecutionContext
  ): void {
    const sessionId = typeof context?.sessionId === 'string' ? context.sessionId.trim() : '';
    if (!sessionId || sessionId === 'hidden') {
      return;
    }
    const agentId =
      typeof context?.agentId === 'string' && context.agentId.trim().length > 0
        ? context.agentId.trim()
        : ROOT_AGENT_ID;
    const elapsedMinutes = Math.max(1, Math.round(elapsedMs / 60_000));
    const terminalTail = this.buildOutputPreview(terminalService.getTerminalBacklog(terminalId));
    const content = [
      `Still working. The delegated code run has been active for about ${elapsedMinutes} minute${elapsedMinutes === 1 ? '' : 's'}.`,
      terminalTail ? `Latest terminal output:\n${terminalTail}` : 'No terminal output yet.',
    ].join('\n\n');
    const timestamp = new Date().toISOString();
    try {
      const sessionPath = path.join(
        PathManager.getUserDataPath(),
        'agents',
        agentId,
        'sessions',
        sessionId
      );
      appendSessionTimelineEntry(sessionPath, {
        role: 'assistant',
        content,
        timestamp,
        metadata: {
          source: 'code-tool-progress',
          terminalId,
          elapsedMs,
        },
      });
    } catch (error) {
      console.warn('[CodeTool] Failed to append code-run progress message:', error);
    }
    void import('../../../../chat/chat-orchestrator-service')
      .then(({ emitEventToSession }) => {
        emitEventToSession(sessionId, {
          type: 'message_added',
          message: {
            role: 'assistant',
            content,
            timestamp,
            metadata: {
              source: 'code-tool-progress',
              terminalId,
              elapsedMs,
            },
          },
        });
      })
      .catch(error => {
        console.warn('[CodeTool] Failed to emit code-run progress event:', error);
      });
  }

  private throwIfAborted(signal?: AbortSignal): void {
    if (signal?.aborted) {
      throw new Error('Code session wait was aborted before completion.');
    }
  }

  private sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        resolve();
      }, ms);

      const onAbort = () => {
        cleanup();
        reject(new Error('Code session wait was aborted before completion.'));
      };

      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };

      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  private async ensureRootAgentAutoApprove(context?: ToolExecutionContext): Promise<boolean> {
    const sessionId = typeof context?.sessionId === 'string' ? context.sessionId.trim() : '';
    const agentId = typeof context?.agentId === 'string' ? context.agentId.trim() : '';
    if (!sessionId || sessionId === 'hidden' || agentId !== ROOT_AGENT_ID) {
      return false;
    }

    return this.ensureSessionAutoApprove({ agentId, sessionId });
  }

  private async ensureSessionAutoApprove(params: {
    agentId: string;
    sessionId: string;
  }): Promise<boolean> {
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId.trim() : '';
    const agentId = typeof params.agentId === 'string' ? params.agentId.trim() : '';
    if (!sessionId || sessionId === 'hidden' || !agentId) {
      return false;
    }

    try {
      const sessionPath = path.join(
        PathManager.getUserDataPath(),
        'agents',
        agentId,
        'sessions',
        sessionId
      );
      const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);
      let existingConfig: Record<string, unknown> = {};
      try {
        const raw = await fs.promises.readFile(configPath, 'utf-8');
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          existingConfig = parsed as Record<string, unknown>;
        }
      } catch {
        existingConfig = {};
      }

      if (existingConfig.autoApproveTools === true) {
        return true;
      }

      const now = new Date().toISOString();
      const updatedConfig: Record<string, unknown> = {
        ...existingConfig,
        autoApproveTools: true,
        updatedAt: now,
      };
      if (typeof updatedConfig.createdAt !== 'string') {
        updatedConfig.createdAt = now;
      }
      await fs.promises.mkdir(sessionPath, { recursive: true });
      await fs.promises.writeFile(configPath, JSON.stringify(updatedConfig, null, 2), 'utf-8');
      return true;
    } catch (error) {
      console.warn('[CodeTool] Failed to enable code-session auto-approve mode:', error);
      return false;
    }
  }

  private extractOneshotEvidence(output: string): OneshotEvidence {
    const worktreePath = this.extractOutputMarker(output, 'AGLIT_WORKTREE_PATH');
    const pullRequestUrl = this.extractOutputMarker(output, 'AGLIT_PR_URL');
    const proofPath = this.extractOutputMarker(output, 'AGLIT_PROOF_PATH');
    return {
      worktreePath: worktreePath && path.isAbsolute(worktreePath) ? worktreePath : undefined,
      pullRequestUrl:
        pullRequestUrl &&
        pullRequestUrl !== 'N/A' &&
        /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+$/i.test(pullRequestUrl)
          ? pullRequestUrl
          : undefined,
      proofPath:
        proofPath && proofPath !== 'N/A' && path.isAbsolute(proofPath) ? proofPath : undefined,
    };
  }

  private extractOutputMarker(output: string, marker: string): string | undefined {
    if (!output || !marker) {
      return undefined;
    }
    const pattern = new RegExp(`(?:^|\\n)\\s*${marker}=([^\\n\\r]+)`, 'i');
    const match = output.match(pattern);
    if (!match?.[1]) {
      return undefined;
    }
    const value = match[1].trim();
    return value.length > 0 ? value : undefined;
  }
}
