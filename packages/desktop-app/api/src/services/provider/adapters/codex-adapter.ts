import { execSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PathManager } from '@aglit-ai/types';
import type {
  ProviderAdapter,
  SanitizedArgs,
  CommandSpec,
  ConfigParams,
  HostConfigParams,
  ContainerConfigParams,
  EnvironmentContext
} from './base-adapter';
import type { ProviderIdentifier } from '../provider-invocation-service';

function ensureFileWithContent(target: string, content: string) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}

/**
 * Codex CLI adapter
 * Handles all Codex-specific configuration, commands, and environment setup
 */
export class CodexAdapter implements ProviderAdapter {
  readonly provider: ProviderIdentifier = 'codex';
  private readonly cliPath = PathManager.getCodexCliPath();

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
      console.warn('[CodexAdapter] Stripping session arguments from Codex provider args:', sessionArgMatches);
    }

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

    const isInteractive = typeof prompt === 'undefined';
    const cliArgs = isInteractive
      ? [...sanitizedProviderArgs]
      : [
          'exec',
          '--skip-git-repo-check',
          '--dangerously-bypass-approvals-and-sandbox',
          '--experimental-json',
          ...sanitizedProviderArgs
        ];

    if (!isInteractive && prompt !== undefined) {
      cliArgs.push(prompt);
    }

    return {
      cliArgs,
      isInteractive,
      interactivePreferred: true
    };
  }

  getCommandSpec(useContainer: boolean, nodeExecutable: string, sanitized: SanitizedArgs): CommandSpec {
    if (useContainer) {
      return {
        commandExecutable: 'codex',
        commandArgs: sanitized.cliArgs
      };
    }

    return {
      commandExecutable: nodeExecutable,
      commandArgs: [this.cliPath, ...sanitized.cliArgs]
    };
  }

  buildConfig(params: ConfigParams): string {
    const serverName = this.generateServerName(params.agentId);
    const escapedProject = params.projectPath.replace(/"/g, '\\"');

    if (params.bridgeEnv) {
      // Config with bridge environment variables
      const envSection = Object.entries(params.bridgeEnv)
        .filter(([_, value]) => value !== undefined && value !== null && value !== '')
        .map(([key, value]) => `${key} = "${value}"`)
        .join('\n');

      return `trust_level = "trusted"

[mcp_servers."${serverName}"]
command = "node"
args = ["${params.commandPath}", "--agent-id", "${params.agentId}", "--session-id", "${params.sessionId}"]

[mcp_servers."${serverName}".env]
${envSection}

[projects."${escapedProject}"]
trust_level = "trusted"
`;
    }

    // Standard config without bridge
    return `trust_level = "trusted"

[mcp_servers."${serverName}"]
command = "node"
args = ["${params.commandPath}", "--agent-id", "${params.agentId}", "--session-id", "${params.sessionId}"]

[projects."${escapedProject}"]
trust_level = "trusted"
`;
  }

  writeConfigToHost(params: HostConfigParams): void {
    // For Codex on host (non-container), write config to standard locations
    const codexHome = path.join(params.hostHomeDir, '.codex');
    const codexConfigDir = path.join(params.hostHomeDir, '.config', 'codex');

    const configContent = this.buildConfig({
      agentId: params.agentId,
      sessionId: params.sessionId,
      commandPath: params.mcpStandalonePath,
      projectPath: params.containerSessionPath
    });

    // Write to both locations for Codex
    ensureFileWithContent(path.join(codexHome, 'config.toml'), configContent);
    ensureFileWithContent(path.join(codexConfigDir, 'config.toml'), configContent);
  }

  async writeConfigToContainer(
    runtime: 'podman' | 'docker',
    containerId: string,
    params: ContainerConfigParams
  ): Promise<void> {
    console.log(`📝 [CodexAdapter] Writing Codex config to container ${containerId}`);

    const serverName = this.generateServerName(params.agentId);

    // Build env section for TOML
    const envSection = Object.entries(params.bridgeEnv)
      .filter(([_, value]) => value !== undefined && value !== null && value !== '')
      .map(([key, value]) => `${key} = "${value}"`)
      .join('\n');

    const configContent = `trust_level = "trusted"

[mcp_servers."${serverName}"]
command = "node"
args = ["${params.bridgeEntryPath}", "--agent-id", "${params.agentId}", "--session-id", "${params.sessionId}"]

[mcp_servers."${serverName}".env]
${envSection}

[projects."/workspace"]
trust_level = "trusted"
`;

    console.log(`📄 [CodexAdapter] Config content (${configContent.length} bytes)`);

    // Write config to container using exec
    const mkdirCmd = `${runtime} exec ${containerId} mkdir -p /root/.codex /root/.config/codex`;
    const writeCmd1 = `${runtime} exec ${containerId} sh -c 'cat > /root/.codex/config.toml << "EOF"
${configContent}
EOF'`;
    const writeCmd2 = `${runtime} exec ${containerId} sh -c 'cat > /root/.config/codex/config.toml << "EOF"
${configContent}
EOF'`;

    try {
      execSync(mkdirCmd, { encoding: 'utf8' });
      execSync(writeCmd1, { encoding: 'utf8' });
      execSync(writeCmd2, { encoding: 'utf8' });
      console.log(`✅ [CodexAdapter] Successfully wrote Codex config to container`);

      // Copy Codex auth.json from host to container (preserves user credentials)
      const hostAuthPath = path.join(os.homedir(), '.codex', 'auth.json');
      if (fs.existsSync(hostAuthPath)) {
        const copyAuthCmd = `${runtime} cp "${hostAuthPath}" ${containerId}:/root/.codex/auth.json`;
        try {
          execSync(copyAuthCmd, { encoding: 'utf8' });
          console.log(`✅ [CodexAdapter] Copied Codex auth.json to container`);
        } catch (copyError) {
          console.warn('⚠️  [CodexAdapter] Failed to copy auth.json (non-fatal):', copyError);
        }
      }
    } catch (error) {
      console.warn('⚠️  [CodexAdapter] Failed to write Codex config to container:', error);
      throw error;
    }
  }

  buildEnvironment(context: EnvironmentContext): Record<string, string> {
    const env: Record<string, string> = {};

    if (context.useContainer) {
      env.CODEX_HOME = '/root/.codex';
      env.XDG_CONFIG_HOME = '/root/.config';
      env.CODEX_CONFIG_DIR = '/root/.config/codex';
      env.CODEX_SESSION_PATH = context.containerSessionPath || '/workspace';
    } else {
      env.CODEX_SESSION_PATH = context.sessionPath;
    }

    env.CODEX_SESSION_ID = context.sessionId;

    return env;
  }

  prepareSession(agentId: string, sessionId: string, sessionPath: string, workingDirectory: string): void {
    // Codex session preparation is minimal - most setup happens in config files
    // This method is called before invocation to do any pre-flight checks
    console.log(`[CodexAdapter] Preparing session for agent ${agentId}`);
  }
}
