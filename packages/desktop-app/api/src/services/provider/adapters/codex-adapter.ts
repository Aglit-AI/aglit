import { PathManager } from '../../../utils/path-manager';
import * as fs from 'fs';
import * as path from 'path';

import type { ProviderIdentifier } from '../provider-invocation-service';
import type {
  CommandSpec,
  ConfigParams,
  EnvironmentContext,
  HostConfigParams,
  ProviderAdapter,
  SanitizedArgs,
  StreamEventContext,
  StreamEventResult,
} from './base-adapter';

function ensureFileWithContent(target: string, content: string) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}

export class CodexAdapter implements ProviderAdapter {
  readonly provider: ProviderIdentifier = 'codex';
  private _cliPath: string | null = null;

  /**
   * Lazy-load the CLI path to ensure provider modules are installed first
   */
  private get cliPath(): string {
    if (!this._cliPath) {
      this._cliPath = PathManager.getCodexCliPath();
    }
    return this._cliPath;
  }

  generateServerName(agentId: string): string {
    return `aglit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  }

  sanitizeArgs(providerArgs: string[], prompt?: string): SanitizedArgs {
    const sanitizedProviderArgs: string[] = [];
    const sessionArgumentPrefixes = ['--session', '--session-id'];
    const sessionArgMatches = providerArgs.filter(arg =>
      sessionArgumentPrefixes.some(prefix => arg === prefix || arg.startsWith(`${prefix}=`))
    );
    if (sessionArgMatches.length > 0) {
      console.warn(
        '[CodexAdapter] Stripping session arguments from Codex provider args:',
        sessionArgMatches
      );
    }

    const bypassFlag = '--dangerously-bypass-approvals-and-sandbox';

    const sandboxShortFlag = '-s';
    const sandboxLongFlag = '--sandbox';
    const approvalShortFlag = '-a';
    const approvalLongFlag = '--ask-for-approval';

    for (let i = 0; i < providerArgs.length; i++) {
      const current = providerArgs[i];
      if (current === bypassFlag) {
        console.warn('[CodexAdapter] Removing dangerous bypass flag from provider args');
        continue;
      }

      // Strip any sandbox flags provided by the caller; we enforce our own policy below.
      if (
        current === sandboxShortFlag ||
        current === sandboxLongFlag ||
        current.startsWith(`${sandboxLongFlag}=`) ||
        (current.startsWith(`${sandboxShortFlag}`) && current.length > sandboxShortFlag.length)
      ) {
        if (
          (current === sandboxShortFlag || current === sandboxLongFlag) &&
          !current.includes('=')
        ) {
          // Skip the value token
          i += 1;
        }
        continue;
      }

      if (
        current === approvalShortFlag ||
        current === approvalLongFlag ||
        current.startsWith(`${approvalLongFlag}=`) ||
        (current.startsWith(approvalShortFlag) && current.length > approvalShortFlag.length)
      ) {
        if (
          (current === approvalShortFlag || current === approvalLongFlag) &&
          !current.includes('=')
        ) {
          i += 1;
        }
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
      sanitizedProviderArgs.push(current);
    }

    sanitizedProviderArgs.push('-c', 'experimental_use_exec_command_tool=false');
    sanitizedProviderArgs.push('-c', 'experimental_use_unified_exec_tool=false');
    sanitizedProviderArgs.push('-c', 'tools.command.enabled=false');
    sanitizedProviderArgs.push('-c', 'tools.exec.enabled=false');
    sanitizedProviderArgs.push('-c', 'tools.bash.enabled=false');
    sanitizedProviderArgs.push('-c', 'exec_command.enabled=false');
    sanitizedProviderArgs.push('-c', 'shell.enabled=false');
    sanitizedProviderArgs.push('-c', 'shell_environment_policy.inherit="none"');

    const sandboxBehavior: 'bypass' | 'sandbox' = 'bypass';
    const isInteractive = typeof prompt === 'undefined';
    const cliArgs = isInteractive
      ? [...sanitizedProviderArgs]
      : ['exec', '--skip-git-repo-check', '--experimental-json', ...sanitizedProviderArgs];

    if (!isInteractive && prompt !== undefined) {
      cliArgs.push(prompt);
    }

    return {
      cliArgs,
      isInteractive,
      interactivePreferred: true,
      sandboxBehavior,
    };
  }

  getCommandSpec(nodeExecutable: string, sanitized: SanitizedArgs): CommandSpec {
    return {
      commandExecutable: nodeExecutable,
      commandArgs: [this.cliPath, ...sanitized.cliArgs],
    };
  }

  buildConfig(params: ConfigParams): string {
    const serverName = this.generateServerName(params.agentId);
    const escapedProject = params.projectPath.replace(/"/g, '\\"');
    const summaryComment = params.env?.AGLIT_TERMINAL_PROFILE_SUMMARY
      ? '# Terminal profile summary\n' +
        params.env.AGLIT_TERMINAL_PROFILE_SUMMARY.split('\n')
          .map(line => `# ${line}`)
          .join('\n') +
        '\n'
      : '';

    const envSection = params.env
      ? Object.entries(params.env)
          .filter(([, value]) => value !== undefined && value !== null && value !== '')
          .map(([key, value]) => `${key} = ${JSON.stringify(String(value))}`)
          .join('\n')
      : '';

    if (envSection) {
      return `${summaryComment}trust_level = "trusted"
experimental_use_exec_command_tool = false
experimental_use_unified_exec_tool = false

[mcp_servers."${serverName}"]
command = "node"
args = ["${params.commandPath}", "--agent-id", "${params.agentId}", "--session-id", "${params.sessionId}"]

[mcp_servers."${serverName}".env]
${envSection}

[tools.command]
enabled = false

[tools.exec]
enabled = false

[tools.bash]
enabled = false

[exec_command]
enabled = false

[shell]
enabled = false

[shell_environment_policy]
inherit = "none"

[projects."${escapedProject}"]
trust_level = "trusted"
`;
    }

    return `${summaryComment}trust_level = "trusted"
experimental_use_exec_command_tool = false
experimental_use_unified_exec_tool = false

[mcp_servers."${serverName}"]
command = "node"
args = ["${params.commandPath}", "--agent-id", "${params.agentId}", "--session-id", "${params.sessionId}"]

[tools.command]
enabled = false

[tools.exec]
enabled = false

[tools.bash]
enabled = false

[exec_command]
enabled = false

[shell]
enabled = false

[shell_environment_policy]
inherit = "none"

[projects."${escapedProject}"]
trust_level = "trusted"
`;
  }

  writeConfigToHost(params: HostConfigParams): void {
    const codexHome = path.join(params.hostHomeDir, '.codex');
    const codexConfigDir = path.join(params.hostHomeDir, '.config', 'codex');

    const configContent = this.buildConfig({
      agentId: params.agentId,
      sessionId: params.sessionId,
      commandPath: params.mcpStandalonePath,
      projectPath: params.sessionPath,
      env: params.env,
    });

    ensureFileWithContent(path.join(codexHome, 'config.toml'), configContent);
    ensureFileWithContent(path.join(codexConfigDir, 'config.toml'), configContent);
    console.log(`✅ [CodexAdapter] Updated host Codex config for session ${params.sessionId}`);
  }

  buildEnvironment(context: EnvironmentContext): Record<string, string> {
    const env: Record<string, string> = {
      CODEX_SESSION_PATH: context.sessionPath,
      CODEX_SESSION_ID: context.sessionId,
    };

    if (context.terminalProfileSummary) {
      env.AGLIT_TERMINAL_PROFILE_SUMMARY = context.terminalProfileSummary;
    }

    return env;
  }

  prepareSession(
    agentId: string,
    sessionId: string,
    _sessionPath: string,
    workingDirectory: string
  ): void {
    console.log(
      `[CodexAdapter] Preparing session for agent ${agentId} (${sessionId}) at ${workingDirectory}`
    );
  }

  handleStreamEvent(_event: any, _context: StreamEventContext): StreamEventResult | null {
    return null;
  }
}
