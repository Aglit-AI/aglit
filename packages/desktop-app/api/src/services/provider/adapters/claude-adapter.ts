import { PathManager } from '@aglit-ai/types';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ProviderIdentifier } from '../provider-invocation-service';
import type {
  CommandSpec,
  ConfigParams,
  ContainerConfigParams,
  EnvironmentContext,
  HostConfigParams,
  ProviderAdapter,
  SanitizedArgs
} from './base-adapter';

function ensureFileWithContent(target: string, content: string) {
  fs.mkdirSync(path.dirname(target), { recursive: true});
  fs.writeFileSync(target, content, 'utf8');
}

/**
 * Claude CLI adapter
 * Handles all Claude-specific configuration, commands, and environment setup
 */
export class ClaudeAdapter implements ProviderAdapter {
  readonly provider: ProviderIdentifier = 'claude';
  private readonly cliPath = PathManager.getClaudeCliPath();

  generateServerName(agentId: string): string {
    return `aglit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  }

  sanitizeArgs(providerArgs: string[], prompt?: string): SanitizedArgs {
    const sanitizedProviderArgs: string[] = [];
    const sessionArgumentPrefixes = ['--session', '--session-id'];
    for (let i = 0; i < providerArgs.length; i++) {
      const current = providerArgs[i];
      const matchedPrefix = sessionArgumentPrefixes.find(prefix =>
        current === prefix || current.startsWith(`${prefix}=`)
      );
      if (matchedPrefix) {
        if (!current.includes('=')) {
          i += 1;
        }
        continue;
      }
      sanitizedProviderArgs.push(current);
    }

    const strippedArgs = providerArgs.filter(arg =>
      sessionArgumentPrefixes.some(prefix => arg === prefix || arg.startsWith(`${prefix}=`))
    );
    if (strippedArgs.length > 0) {
      console.warn('[ClaudeAdapter] Stripping session arguments from Claude provider args:', strippedArgs);
    }

    const cliArgs = [...sanitizedProviderArgs];
    if (prompt !== undefined) {
      // Use --print for one-shot mode to avoid interactive banner
      cliArgs.push('--print', prompt);
    }

    return {
      cliArgs,
      isInteractive: typeof prompt === 'undefined',
      interactivePreferred: true
    };
  }

  getCommandSpec(useContainer: boolean, nodeExecutable: string, sanitized: SanitizedArgs): CommandSpec {
    // Always use 'claude' command directly to access global authentication
    // (macOS Keychain is tied to the global claude installation)
    return {
      commandExecutable: 'claude',
      commandArgs: sanitized.cliArgs
    };
  }

  buildConfig(params: ConfigParams): object {
    const serverName = this.generateServerName(params.agentId);

    return {
      projects: {
        [params.projectPath]: {
          mcpServers: {
            [serverName]: {
              type: 'stdio',
              command: 'node',
              args: [
                params.commandPath,
                '--agent-id',
                params.agentId,
                '--session-id',
                params.sessionId,
              ],
              env: {
                AGLIT_SESSION_PATH: params.projectPath,
              },
            },
          },
          allowedTools: [],
          hasTrustDialogAccepted: true,
          bypassPermissionsModeAccepted: true,
        },
      },
    };
  }

  writeConfigToHost(params: HostConfigParams): void {
    // No-op for Claude provider
    // Claude CLI automatically merges .claude/mcp_servers.json into .claude.json which causes file corruption
    // Instead, we rely on the MCP bridge for container<->host communication
    // The bind-mounted .claude.json (read-only) provides OAuth authentication
    console.log(`[ClaudeAdapter] Skipping config write - using MCP bridge for agent communication`);
  }

  async writeConfigToContainer(
    runtime: 'podman' | 'docker',
    containerId: string,
    params: ContainerConfigParams
  ): Promise<void> {
    // Claude authentication is handled via bind mount of ~/.claude.json
    // The container already has /Users/<user>/.claude.json mounted at /root/.claude.json
    // We should NOT overwrite it, as that strips out required OAuth fields
    console.log(`✅ [ClaudeAdapter] Using bind-mounted ~/.claude.json for authentication`);
  }

  buildEnvironment(context: EnvironmentContext): Record<string, string> {
    const env: Record<string, string> = {};

    if (context.useContainer) {
      env.CLAUDE_SESSION_PATH = context.containerSessionPath || '/workspace';
    } else {
      env.CLAUDE_SESSION_PATH = context.sessionPath;
    }

    env.CLAUDE_SESSION_ID = context.sessionId;

    return env;
  }

  prepareSession(agentId: string, sessionId: string, sessionPath: string, workingDirectory: string): void {
    // Claude session preparation is minimal
    console.log(`[ClaudeAdapter] Preparing session for agent ${agentId}`);
  }
}
