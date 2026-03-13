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

const CODE_SESSION_PREFIX = 'code';
const MANDATORY_CODE_AGENT_RULES: string[] = [
  'NEVER EVER REVERT, DELETE, OR GIT RESET/CHECKOUT JUST BECAUSE YOU DETECTED ANOTHER AGENT MAKING CHANGES.',
  'ALWAYS USE CLEAR ABSTRACTIONS. NEVER ORGANIZE AS UTILS OR HELPERS. FOLLOW OBJECT ORIENTED PRACTICES AND KEEP THINGS AS SIMPLE AS POSSIBLE WITH CRUD OR A FRAMEWORK.',
  'ALWAYS MODULARIZE. IF A FILE IS OVER 500 LINES, SPLIT IT.',
  'ENSURE FUNCTIONALITY DOES NOT ALREADY EXIST. DO NOT DUPLICATE CODE. SEARCH THE CODE.',
  'DOCUMENT AND UPDATE AGENTS.md FILES IN GRANULAR FORMATS. THESE MUST ALWAYS BE UPDATED AND KEPT TO A SMALL SIZE OF UNDER 40KB.',
  "TEST TEST TEST. NEVER FINISH A FEATURE AND SAY IT'S FINISHED. YOU NEED TO RUN TESTS AND CREATE PROPER TESTS WITH THE REPO'S FRAMEWORK. IF NONE EXIST, SET UP A TEST FRAMEWORK.",
  'YOU MUST START OR FIX LOCAL DEV INFRASTRUCTURE WHEN TESTS DEPEND ON IT. DO NOT CLAIM YOU COULD NOT TEST JUST BECAUSE THE LOCAL DEV SERVER WAS NOT RUNNING.',
  'IF TESTING IS BLOCKED, YOU MUST DEBUG THE BLOCKER, APPLY A FIX, AND THEN RE-RUN THE TESTS UNTIL THEY PASS.',
  'ONCE YOU ARE ABSOLUTELY SURE YOU HAVE FINISHED, GIVE TEST INSTRUCTIONS ON HOW TO TEST THE FEATURE E2E.',
  'FOR FILE READS/WRITES/LISTS IN THIS SESSION, PREFER p1_file ACTIONS (view/list/write/update/search) INSTEAD OF ASSUMING DIRECT HOST FILE ACCESS; USE SESSION READ PATHS RETURNED BY p1_file WHEN AVAILABLE.',
];

export class CodeTool extends BaseTool {
  get id(): string {
    return 'p1_code';
  }

  get shortDescription(): string {
    return 'Launch coding CLIs (Claude/Codex/Gemini) with Aglit MCP wiring.';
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

    const projectPath = path.resolve(projectPathInput);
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
      const terminal = terminalService.createStandaloneTerminal({
        command: commandLine,
        workingDirectory: projectPath,
        environment: providerEnv,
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
      return this.createSuccessResult(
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
          hint: 'Use p1_terminal action=list with terminalId to verify startup output and workingDirectory. For file operations, prefer p1_file action=view/list/write/update/search and reuse session read paths when available. If tests require local dev services, start/fix them and run tests to completion before finalizing. If provider auth fails, log in in that terminal and relaunch p1_code. If all coding providers fail, continue implementation directly with p1_file write/update.',
          taskSubmitted,
        },
        'system',
        `Started ${provider} code session in ${mode} mode at ${projectPath}. Terminal ID: ${terminal.windowId}.${actionNote}`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to launch code session: ${message}`, {
        windowId: 'system',
        provider,
        projectPath,
      });
    }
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
    if (oneshot) {
      return [
        mandatoryRules,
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
}
