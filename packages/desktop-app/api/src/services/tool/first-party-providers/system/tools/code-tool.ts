import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { CallToolResult } from '@aglit-ai/types';
import { container } from 'tsyringe';

import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import type {
  EnvironmentContext,
  HostConfigParams,
  ProviderAdapter,
} from '../../../../provider/adapters/base-adapter';
import { ClaudeAdapter } from '../../../../provider/adapters/claude-adapter';
import { CodexAdapter } from '../../../../provider/adapters/codex-adapter';
import { GeminiAdapter } from '../../../../provider/adapters/gemini-adapter';
import { PathManager } from '../../../../../utils/path-manager';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import { formatShellInvocation } from '../../../../core/terminal/terminal-shell-command';

type SupportedCodeProvider = 'claude' | 'codex' | 'gemini';

interface CodeLaunchArgs {
  action?: string;
  provider?: string;
  projectPath?: string;
  oneshot?: boolean;
  task?: string;
  providerArgs?: string[];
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

const CODE_SESSION_PREFIX = 'code';
const ROOT_AGENT_ID = 'root-agent';
const SESSION_CONFIG_FILENAME = 'session-config.json';
const MANDATORY_CODE_AGENT_RULES: string[] = [
  'NEVER EVER REVERT, DELETE, OR GIT RESET/CHECKOUT JUST BECAUSE YOU DETECTED ANOTHER AGENT MAKING CHANGES.',
  'ALWAYS USE CLEAR ABSTRACTIONS. NEVER ORGANIZE AS UTILS OR HELPERS. FOLLOW OBJECT ORIENTED PRACTICES AND KEEP THINGS AS SIMPLE AS POSSIBLE WITH CRUD OR A FRAMEWORK.',
  'ALWAYS MODULARIZE. IF A FILE IS OVER 500 LINES, SPLIT IT.',
  'ENSURE FUNCTIONALITY DOES NOT ALREADY EXIST. DO NOT DUPLICATE CODE. SEARCH THE CODE.',
  'DOCUMENT AND UPDATE AGENTS.md FILES IN GRANULAR FORMATS. THESE MUST ALWAYS BE UPDATED AND KEPT TO A SMALL SIZE OF UNDER 40KB.',
  "TEST TEST TEST. NEVER FINISH A FEATURE AND SAY IT'S FINISHED. YOU NEED TO RUN TESTS AND CREATE PROPER TESTS WITH THE REPO'S FRAMEWORK. IF NONE EXIST, SET UP A TEST FRAMEWORK.",
  'YOU MUST START OR FIX LOCAL DEV INFRASTRUCTURE WHEN TESTS DEPEND ON IT. DO NOT CLAIM YOU COULD NOT TEST JUST BECAUSE THE LOCAL DEV SERVER WAS NOT RUNNING.',
  'IF TESTING IS BLOCKED, YOU MUST DEBUG THE BLOCKER, APPLY A FIX, AND THEN RE-RUN THE TESTS UNTIL THEY PASS.',
  'DO NOT STOP AT UNIT TESTS. RUN UNIT/COMPONENT TESTS PLUS AT LEAST ONE E2E OR INTEGRATION TEST THAT EXERCISES THE REAL USER/API FLOW.',
  'FOR IMPLEMENTATION OR PR TASKS, CREATE AND WORK FROM A DEDICATED GIT WORKTREE INSTEAD OF THE DEFAULT CHECKOUT.',
  'WHEN SETTING UP A WORKTREE, DO NOT CHECK OUT THE NEW FEATURE BRANCH IN THE MAIN CHECKOUT FIRST. CREATE/SWITCH THE BRANCH DIRECTLY IN THE WORKTREE (for example: `git worktree add -b feature-xyz /tmp/aglit-worktree master`).',
  'FOR IMPLEMENTATION TASKS THAT REQUIRE REVIEW, PUSH THE WORKTREE BRANCH AND OPEN A GITHUB PULL REQUEST, THEN RETURN THE PR URL.',
  'WHEN RUNNING UNDER root-agent WITH A REAL SESSION, ASSUME AUTOPILOT/TOOL AUTO-APPROVE IS ENABLED AND EXECUTE END-TO-END WITHOUT WAITING FOR MANUAL APPROVAL.',
  'BEFORE EXITING, PRINT EXACT SUMMARY MARKERS ON THEIR OWN LINES: AGLIT_WORKTREE_PATH=/absolute/path, AGLIT_PR_URL=https://github.com/owner/repo/pull/123 (or N/A), AGLIT_PROOF_PATH=/absolute/path/or/N/A.',
  'START THE RELEVANT DEV ENDPOINT(S) FOR THE FEATURE BEFORE FINALIZING (WEB UI, API, OR BOTH), THEN VERIFY THE FLOW AGAINST THE RUNNING ENDPOINT.',
  'ALWAYS CREATE docs/proof.md AND CAPTURE PROOF OF BEHAVIOR: UI EVIDENCE (SCREENSHOT/VIDEO) PLUS BACKEND REQUEST/RESPONSE EVIDENCE (LOGS, NETWORK, OR TEST OUTPUT).',
  'FOR BACKEND/API WORK, docs/proof.md MUST INCLUDE A MARKDOWN TABLE WITH REAL INPUTS (CURL/GQL/QUERY), EXPECTED RESULT, ACTUAL RESULT, AND EVIDENCE PATH.',
  'FOR FRONTEND/UI CHANGES, RECORD A SHORT VIDEO OF THE UPDATED FLOW AND INCLUDE THE VIDEO FILE PATH IN docs/proof.md.',
  'FOR DATA/ANALYTICS CHANGES, INCLUDE SAMPLE ANALYTICS QUERIES PLUS RESULT SNAPSHOTS IN docs/proof.md.',
  'ONCE YOU ARE ABSOLUTELY SURE YOU HAVE FINISHED, GIVE TEST INSTRUCTIONS ON HOW TO TEST THE FEATURE E2E.',
  'FOR FILE READS/WRITES/LISTS IN THIS SESSION, PREFER p1_file ACTIONS (view/list/write/update/search) INSTEAD OF ASSUMING DIRECT HOST FILE ACCESS; USE SESSION READ PATHS RETURNED BY p1_file WHEN AVAILABLE.',
];

export class CodeTool extends BaseTool {
  get id(): string {
    return 'p1_code';
  }

  get description(): string {
    return 'Launch Claude, Codex, or Gemini coding CLI in a required project path with Aglit MCP server wiring. Implementation/PR tasks must run in a dedicated git worktree and emit explicit completion markers for worktree, PR URL, and proof paths. When invoked by root-agent with a real session, p1_code enables tool auto-approve for that session. When a oneshot run is still executing, keep tracking that same tool execution with p1_system wait and p1_system view_tool_result instead of starting duplicate fallback investigation for the same deliverable.';
  }

  get shortDescription(): string {
    return 'Launch coding CLIs with MCP wiring; for running oneshot work, keep tracking the same execution until it completes.';
  }

  get categories(): string[] {
    return ['Builder', 'Terminal'];
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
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
        'provider is required and must be one of: claude, codex, gemini',
        {
          windowId: 'system',
        }
      );
    }

    const projectPathInput =
      typeof parsed.projectPath === 'string' ? parsed.projectPath.trim() : '';
    if (!projectPathInput) {
      return this.createErrorResult('projectPath is required.', { windowId: 'system' });
    }

    const expandedProjectPath = PathManager.expandTilde(projectPathInput);
    const projectPath = path.resolve(expandedProjectPath);
    if (!this.isDirectory(projectPath)) {
      return this.createErrorResult(
        `projectPath does not exist or is not a directory: ${projectPath}`,
        {
          windowId: 'system',
        }
      );
    }

    const oneshot = parsed.oneshot !== false;
    const task = typeof parsed.task === 'string' ? parsed.task.trim() : '';
    if (oneshot && task.length === 0) {
      return this.createErrorResult('task is required when oneshot=true.', { windowId: 'system' });
    }
    if (!oneshot && task.length === 0) {
      return this.createErrorResult(
        'task is required when oneshot=false. Provide a concrete coding objective instead of launching standby mode. If coding providers fail after retries, continue implementation with p1_file action=write/update.',
        { windowId: 'system' }
      );
    }

    const providerArgs = Array.isArray(parsed.providerArgs)
      ? parsed.providerArgs.filter((value): value is string => typeof value === 'string')
      : [];
    const providerPresentation = this.resolveProviderPresentation(provider);
    const rootAgentAutoApproveEnabled = await this.ensureRootAgentAutoApprove(context);

    const agentId =
      typeof context?.agentId === 'string' && context.agentId.trim().length > 0
        ? context.agentId.trim()
        : 'root-agent';
    const codeSessionId = this.resolveCodeSessionId(context, provider);

    try {
      const adapter = this.getAdapter(provider);
      const mcpStandalonePath = PathManager.getMCPStandalonePath();

      const envContext: EnvironmentContext = {
        sessionPath: projectPath,
        sessionId: codeSessionId,
        agentId,
        workingDirectory: projectPath,
      };
      const providerEnv = adapter.buildEnvironment(envContext);

      const hostConfigParams: HostConfigParams = {
        agentId,
        sessionId: codeSessionId,
        sessionPath: projectPath,
        mcpStandalonePath,
        appPath: process.cwd(),
        hostHomeDir: os.homedir(),
        env: providerEnv,
      };

      adapter.prepareSession(agentId, codeSessionId, projectPath, projectPath);
      adapter.writeConfigToHost(hostConfigParams);

      const prompt = this.buildTaskPrompt(task, oneshot);
      const sanitized = adapter.sanitizeArgs(providerArgs, oneshot ? prompt : undefined);
      const commandSpec = await adapter.getCommandSpec(this.getNodeExecutablePath(), sanitized);
      const commandLine = this.buildCommandLine(
        commandSpec.commandExecutable,
        commandSpec.commandArgs
      );

      const terminalService = this.getTerminalService();
      const terminal = await this.launchPtyTerminalSession({
        terminalService,
        agentId,
        sessionId: codeSessionId,
        projectPath,
        providerEnv,
        commandLine,
      });

      const shouldSubmitInteractivePrompt = !oneshot;
      if (shouldSubmitInteractivePrompt) {
        void (async () => {
          await new Promise(resolve => setTimeout(resolve, 1200));
          try {
            await terminalService.sendInput(terminal.windowId, `${prompt}\r`, false);
          } catch (error) {
            console.warn('[CodeTool] Failed to submit initial interactive task:', error);
          }
        })();
      }

      const taskSubmitted = task.length > 0;
      const mode = oneshot ? 'oneshot' : 'interactive';
      const actionNote =
        rawAction !== 'launch' ? ` Interpreted action "${rawAction}" as "launch".` : '';
      if (oneshot) {
        const completion = await this.waitForOneshotCompletion(
          terminalService,
          terminal.windowId,
          context
        );
        const evidence = this.extractOneshotEvidence(completion.fullOutput);
        const payload = {
          action: 'launch',
          success: (completion.exitCode ?? 0) === 0,
          provider,
          projectPath,
          terminalId: terminal.windowId,
          streamId: terminal.streamId,
          codeSessionId,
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
          autoApproveToolsEnabled: rootAgentAutoApproveEnabled,
          taskSubmitted,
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
          const errorResult = {
            content: [{ type: 'text', text: completionMessage }],
            isError: true,
            _meta: {
              windowId: 'system',
              toolName: this.name,
              error: `Code session exited with code ${completion.exitCode ?? 'unknown'}.`,
              result: payload,
            },
          };
          return this.decorateResultWithPresentation(errorResult, providerPresentation);
        }

        const successResult = this.createSuccessResult(
          payload,
          'system',
          `${completionMessage}${actionNote}`
        );
        return this.decorateResultWithPresentation(successResult, providerPresentation);
      }

      const successResult = this.createSuccessResult(
        {
          action: 'launch',
          success: true,
          provider,
          projectPath,
          terminalId: terminal.windowId,
          streamId: terminal.streamId,
          codeSessionId,
          oneshot,
          mode,
          autoApproveToolsEnabled: rootAgentAutoApproveEnabled,
          hint: 'Use p1_terminal action="view" with terminalId to verify startup output and workingDirectory. For file operations, prefer p1_file action="view", action="search_paths", action="search_content", action="write", action="update", and action="patch", and reuse session read paths when available. If a oneshot code run is still executing, keep tracking that same tool_execution_id with p1_system action="wait" and action="view_tool_result" instead of starting duplicate fallback investigation for the same deliverable. If a wait call times out but the code run is still active, wait again instead of branching. If tests require local dev services, start or fix them and run tests to completion before finalizing. If provider auth fails, log in in that terminal and relaunch p1_code. If all coding providers fail, continue implementation directly with p1_file action="write"/"update"/"patch".',
          taskSubmitted,
        },
        'system',
        `Started ${provider} code session in ${mode} mode at ${projectPath}. Terminal ID: ${terminal.windowId}.${actionNote}`
      );
      return this.decorateResultWithPresentation(successResult, providerPresentation);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const errorResult = this.createErrorResult(`Failed to launch code session: ${message}`, {
        windowId: 'system',
        provider,
        projectPath,
      });
      return this.decorateResultWithPresentation(errorResult, providerPresentation);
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
      case 'gemini':
        return {
          provider,
          displayName: 'Gemini',
          appIcon: '/gemini.png',
          appId: 'gemini',
        };
      default: {
        const exhaustiveCheck: never = provider;
        throw new Error(`Unsupported provider presentation: ${String(exhaustiveCheck)}`);
      }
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
        windowId: terminalId,
        workingDirectory: params.projectPath,
        environmentVariables: params.providerEnv,
        autoRunCommand: params.commandLine,
        allowedCommands: ['*'],
        allowedReadDirectories: ['*'],
        allowedWriteDirectories: ['*'],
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
    if (normalized === 'claude' || normalized === 'codex' || normalized === 'gemini') {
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
      case 'gemini':
        return new GeminiAdapter();
      default: {
        const exhaustiveCheck: never = provider;
        throw new Error(`Unsupported provider: ${String(exhaustiveCheck)}`);
      }
    }
  }

  private createCodeSessionId(provider: SupportedCodeProvider): string {
    const entropy = Math.random().toString(36).slice(2, 8);
    return `${CODE_SESSION_PREFIX}-${provider}-${Date.now().toString(36)}-${entropy}`;
  }

  private resolveCodeSessionId(
    context: ToolExecutionContext | undefined,
    provider: SupportedCodeProvider
  ): string {
    const contextSessionId = typeof context?.sessionId === 'string' ? context.sessionId.trim() : '';
    if (contextSessionId.length > 0) {
      // Reuse the active top-level tool session so MCP executions and chat history stay aligned.
      return contextSessionId;
    }
    return this.createCodeSessionId(provider);
  }

  private buildTaskPrompt(task: string, oneshot: boolean): string {
    const mandatoryRules = this.buildMandatoryRulesSection();
    const completionContract = this.buildCompletionContractSection();
    const proofFormat = this.buildProofFormatSection();
    if (oneshot) {
      return [
        mandatoryRules,
        '',
        completionContract,
        '',
        proofFormat,
        '',
        '[EXECUTION MODE]',
        'Autonomous oneshot mode: execute the request end-to-end without asking for intermediate approval.',
        '',
        '[TASK]',
        task,
      ].join('\n');
    }

    return [
      mandatoryRules,
      '',
      completionContract,
      '',
      proofFormat,
      '',
      '[EXECUTION MODE]',
      'Interactive mode: manually audit each proposed change and ask for confirmation before mutating files or running destructive commands.',
      '',
      '[TASK]',
      task,
    ].join('\n');
  }

  private buildMandatoryRulesSection(): string {
    return [
      '[MANDATORY RULES]',
      ...MANDATORY_CODE_AGENT_RULES.map((rule, index) => `${index + 1}. ${rule}`),
      '',
      '[DEBUGGING EXPECTATIONS]',
      '- Use terminal tools to inspect provider startup output and logs when behavior is unexpected.',
      '- Validate auth/login prerequisites for external services before concluding a feature is broken.',
    ].join('\n');
  }

  private buildCompletionContractSection(): string {
    return [
      '[COMPLETION CONTRACT]',
      'Before finishing, run unit/component tests and at least one e2e/integration test for the implemented flow.',
      'Always write docs/proof.md with concrete verification evidence before printing markers.',
      'At the end of execution, print these markers on their own lines:',
      'AGLIT_WORKTREE_PATH=/absolute/path',
      'AGLIT_PR_URL=https://github.com/owner/repo/pull/123 or N/A',
      'AGLIT_PROOF_PATH=/absolute/path/or/N/A',
    ].join('\n');
  }

  private buildProofFormatSection(): string {
    return [
      '[PROOF FORMAT REQUIREMENTS]',
      'docs/proof.md must include these sections:',
      '- UI Proof',
      '- Backend Request Evidence',
      '- Backend Response Evidence',
      '',
      'For backend/API changes, include a markdown table with this schema:',
      '| Layer | Endpoint/Operation | Input (curl/GQL/query) | Expected | Actual | Evidence |',
      '| --- | --- | --- | --- | --- | --- |',
      '',
      'For frontend/UI changes, include:',
      '- Short video recording path of the tested flow.',
      '- Any screenshot paths used for validation.',
      '',
      'For data/analytics changes, include:',
      '- Sample analytics queries used for verification.',
      '- Result snapshots/paths proving output correctness.',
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

  private buildCommandLine(commandExecutable: string, commandArgs: string[]): string {
    const tokens = [commandExecutable, ...commandArgs];
    return formatShellInvocation(tokens, this.getCommandShellFlavor()).trim();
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
    while (terminalService.hasLiveSession(terminalId)) {
      this.throwIfAborted(context?.abortSignal);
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
    if (tail.length <= 4000) {
      return tail;
    }
    return tail.slice(-4000);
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
      console.warn('[CodeTool] Failed to enable root-agent auto-approve mode:', error);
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
