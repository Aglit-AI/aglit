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
  SanitizedArgs,
} from './base-adapter';

function ensureFileWithContent(target: string, content: string) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}

/**
 * Cross-platform credential management for Claude Code authentication
 */
class ClaudeCredentialManager {
  private platform = os.platform();

  /**
   * Copy Claude credentials to container from host credential stores
   */
  async copyCredentialsToContainer(
    runtime: 'podman' | 'docker',
    containerId: string
  ): Promise<void> {
    console.log(
      `🔑 [ClaudeCredentialManager] Copying credentials to container ${containerId} from ${this.platform}`
    );

    // On macOS, extract from Keychain and create proper credentials in container
    if (this.platform === 'darwin') {
      try {
        await this.copyMacOSKeychainCredentials(runtime, containerId);
        return;
      } catch (error) {
        console.warn(
          `⚠️ [ClaudeCredentialManager] Failed to copy macOS Keychain credentials: ${error instanceof Error ? error.message : error}`
        );
        // Fallback to config files if available
        await this.copyConfigFiles(runtime, containerId);
      }
    }

    // On Linux, try to export credentials from system credential manager
    try {
      await this.copyLinuxCredentials(runtime, containerId);
    } catch (error) {
      console.warn(
        `⚠️ [ClaudeCredentialManager] Failed to copy Linux credentials: ${error instanceof Error ? error.message : error}`
      );
      // Fallback to copying config files
      await this.copyConfigFiles(runtime, containerId);
    }
  }

  /**
   * Extract credentials from macOS Keychain and copy to Linux container
   * This handles Claude CLI 2.x which stores credentials in macOS Keychain
   */
  private async copyMacOSKeychainCredentials(
    runtime: 'podman' | 'docker',
    containerId: string
  ): Promise<void> {
    console.log(`🔐 [ClaudeCredentialManager] Extracting credentials from macOS Keychain`);

    try {
      // Extract credentials from macOS Keychain
      // Claude Code 2.x stores credentials as JSON in "Claude Code-credentials"
      const keychainCmd = 'security find-generic-password -s "Claude Code-credentials" -w';
      const credentialsJson = execSync(keychainCmd, { stdio: 'pipe', encoding: 'utf8' }).trim();

      if (!credentialsJson) {
        console.warn(`⚠️ [ClaudeCredentialManager] No credentials found in macOS Keychain`);
        throw new Error('No credentials found in macOS Keychain');
      }

      // Parse the credentials to validate JSON
      const credentialsObj = JSON.parse(credentialsJson);
      console.log(`✅ [ClaudeCredentialManager] Extracted credentials from macOS Keychain`);

      // Create directories in container
      const mkdirCmd = `${runtime} exec ${containerId} mkdir -p /root`;
      execSync(mkdirCmd, { stdio: 'pipe' });

      // Create a minimal .claude.json with just the OAuth data
      // Claude CLI 2.x reads this file for authentication
      const claudeJsonPath = path.join(os.homedir(), '.claude.json');
      const containerClaudeJson: any = credentialsObj; // Start with just the OAuth data from keychain

      // Add oauthAccount if available from host
      if (fs.existsSync(claudeJsonPath)) {
        try {
          const hostClaudeJson = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf8'));
          if (hostClaudeJson.oauthAccount) {
            containerClaudeJson.oauthAccount = hostClaudeJson.oauthAccount;
          }
        } catch (error) {
          console.warn(`⚠️ [ClaudeCredentialManager] Failed to read host .claude.json:`, error);
        }
      }

      // Write the credentials to container
      const writeClaudeJsonCmd = `${runtime} exec -i ${containerId} sh -c 'cat > /root/.claude.json'`;
      execSync(writeClaudeJsonCmd, {
        input: JSON.stringify(containerClaudeJson, null, 2),
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      console.log(
        `✅ [ClaudeCredentialManager] Created .claude.json in container with OAuth credentials`
      );
    } catch (error) {
      console.error(
        `❌ [ClaudeCredentialManager] Failed to extract/copy macOS Keychain credentials:`,
        error
      );
      throw error;
    }
  }

  /**
   * Copy credentials from macOS Keychain or Linux credential managers
   */
  private async copyLinuxCredentials(
    runtime: 'podman' | 'docker',
    containerId: string
  ): Promise<void> {
    console.log(`🔑 [ClaudeCredentialManager] Copying credentials to container ${containerId}`);

    if (this.platform === 'darwin') {
      // On macOS, copy from Keychain
      try {
        const keychainResult = execSync(
          'security find-generic-password -s "Claude Code-credentials" -w',
          { stdio: 'pipe', encoding: 'utf8' }
        );
        const credentials = keychainResult.trim();

        if (credentials) {
          // Create .claude.json in container with the credentials
          const createDirCmd = `${runtime} exec ${containerId} mkdir -p /root`;
          const writeCredCmd = `echo '${credentials}' | ${runtime} exec -i ${containerId} sh -c 'cat > /root/.claude-credentials.json'`;

          execSync(createDirCmd, { stdio: 'pipe' });
          execSync(writeCredCmd, { stdio: 'pipe' });
          console.log(
            `✅ [ClaudeCredentialManager] Copied macOS Keychain credentials to container`
          );
          return;
        }
      } catch (error) {
        console.warn(
          `⚠️ [ClaudeCredentialManager] Failed to copy macOS Keychain credentials:`,
          error
        );
      }
    }

    // For Linux, check if secret-tool is available
    try {
      execSync('which secret-tool', { stdio: 'pipe' });

      // Search for Claude/Anthropic credentials
      const credentialServices = ['Claude Code-credentials', 'claude-code', 'anthropic', 'claude'];
      const foundCredentials: Array<{ service: string; account: string; value: string }> = [];

      for (const service of credentialServices) {
        try {
          const searchCmd = `secret-tool search service ${service}`;
          const searchResult = execSync(searchCmd, { stdio: 'pipe', encoding: 'utf8' });

          // Parse search results to find accounts
          const lines = searchResult.split('\n');
          for (const line of lines) {
            if (line.includes('account =')) {
              const account = line.split('=')[1]?.trim();
              if (account) {
                try {
                  const lookupCmd = `secret-tool lookup service ${service} account ${account}`;
                  const value = execSync(lookupCmd, { stdio: 'pipe', encoding: 'utf8' }).trim();
                  foundCredentials.push({ service, account, value });
                } catch {
                  // Ignore individual lookup failures
                }
              }
            }
          }
        } catch {
          // Service not found in credential store
        }
      }

      if (foundCredentials.length > 0) {
        // Install secret-tool in container if not present
        const installCmd = `${runtime} exec ${containerId} sh -c 'command -v secret-tool || (apt-get update && apt-get install -y libsecret-tools)'`;
        try {
          execSync(installCmd, { stdio: 'pipe' });
        } catch {
          console.warn(
            '⚠️ [ClaudeCredentialManager] Failed to install secret-tool in container, using fallback'
          );
          return;
        }

        // Store credentials in container
        for (const cred of foundCredentials) {
          const storeCmd = `echo "${cred.value}" | ${runtime} exec -i ${containerId} secret-tool store --label="Claude Code: ${cred.service}/${cred.account}" service ${cred.service} account ${cred.account}`;
          try {
            execSync(storeCmd, { stdio: 'pipe' });
            console.log(
              `✅ [ClaudeCredentialManager] Copied credential ${cred.service}/${cred.account} to container`
            );
          } catch (error) {
            console.warn(
              `⚠️ [ClaudeCredentialManager] Failed to store credential ${cred.service}/${cred.account}:`,
              error
            );
          }
        }
      } else {
        console.log('📝 [ClaudeCredentialManager] No Linux credentials found in secret-tool');
      }
    } catch {
      console.log(
        '📝 [ClaudeCredentialManager] secret-tool not available, checking for alternative credential managers'
      );

      // Try alternative credential managers
      await this.tryAlternativeLinuxCredentialManagers(runtime, containerId);
    }
  }

  /**
   * Try alternative Linux credential managers
   */
  private async tryAlternativeLinuxCredentialManagers(
    runtime: 'podman' | 'docker',
    containerId: string
  ): Promise<void> {
    // Check for KDE Wallet (kwallet)
    try {
      execSync('which kwalletcli', { stdio: 'pipe' });
      console.log('📝 [ClaudeCredentialManager] Found KDE Wallet, attempting credential export');

      // KDE Wallet credential export would go here
      // This is more complex and would require wallet interaction
    } catch {
      // KDE Wallet not available
    }

    // Check for other credential managers
    const credentialFiles = [
      path.join(os.homedir(), '.config', 'claude-code', 'credentials'),
      path.join(os.homedir(), '.anthropic', 'credentials'),
      path.join(os.homedir(), '.claude', 'auth'),
    ];

    for (const credFile of credentialFiles) {
      if (fs.existsSync(credFile)) {
        try {
          const copyCmd = `${runtime} cp "${credFile}" ${containerId}:/root/.claude/`;
          execSync(copyCmd, { stdio: 'pipe' });
          console.log(
            `✅ [ClaudeCredentialManager] Copied credential file ${credFile} to container`
          );
        } catch (error) {
          console.warn(`⚠️ [ClaudeCredentialManager] Failed to copy ${credFile}:`, error);
        }
      }
    }
  }

  /**
   * Copy configuration files (for Claude 1.x which stores credentials in ~/.claude.json)
   */
  private async copyConfigFiles(runtime: 'podman' | 'docker', containerId: string): Promise<void> {
    console.log(
      `📁 [ClaudeCredentialManager] Copying Claude config files to container ${containerId}`
    );

    // First, clean up any old corrupted .claude.json from previous runs
    try {
      execSync(`${runtime} exec ${containerId} rm -f /root/.claude.json`, { stdio: 'pipe' });
      console.log(`🧹 [ClaudeCredentialManager] Cleaned up old .claude.json from container`);
    } catch (error) {
      // Ignore errors - file might not exist
    }

    // Check if ~/.claude.json has Claude CLI 1.0.128 OAuth credentials
    const claudeJsonPath = path.join(os.homedir(), '.claude.json');
    let hasOAuthCredentials = false;

    if (fs.existsSync(claudeJsonPath)) {
      try {
        const content = fs.readFileSync(claudeJsonPath, 'utf8');
        const config = JSON.parse(content);
        hasOAuthCredentials =
          config.claudeAiOauth &&
          typeof config.claudeAiOauth === 'object' &&
          (config.claudeAiOauth.access_token || config.claudeAiOauth.refresh_token);

        if (!hasOAuthCredentials) {
          console.log(
            `ℹ️ [ClaudeCredentialManager] Skipping ~/.claude.json - no OAuth credentials found (contains Claude Code session data only)`
          );
        }
      } catch (error) {
        console.warn(`⚠️ [ClaudeCredentialManager] Failed to parse ~/.claude.json:`, error);
      }
    }

    // Only include ~/.claude.json if it has OAuth credentials
    const configFiles: Array<{ host: string; container: string; isDirectory?: boolean }> = [
      {
        host: path.join(os.homedir(), '.anthropic'),
        container: '/root/.anthropic',
        isDirectory: true,
      },
      {
        host: path.join(os.homedir(), '.config', 'claude'),
        container: '/root/.config/claude',
        isDirectory: true,
      },
    ];

    if (hasOAuthCredentials) {
      configFiles.unshift({ host: claudeJsonPath, container: '/root/.claude.json' });
    }

    for (const mapping of configFiles) {
      if (fs.existsSync(mapping.host)) {
        try {
          if (mapping.isDirectory) {
            // Copy entire directory - podman/docker cp automatically handles directories recursively
            const mkdirCmd = `${runtime} exec ${containerId} mkdir -p "${path.dirname(mapping.container)}"`;
            const copyCmd = `${runtime} cp "${mapping.host}" ${containerId}:${path.dirname(mapping.container)}/`;

            execSync(mkdirCmd, { stdio: 'pipe' });
            execSync(copyCmd, { stdio: 'pipe' });
            console.log(
              `✅ [ClaudeCredentialManager] Copied directory ${mapping.host} to container`
            );
          } else {
            // Copy single file using base64 to avoid podman cp timing issues
            const fileContent = fs.readFileSync(mapping.host, 'utf8');
            const parentDir = path.dirname(mapping.container);
            const createDirCmd = `${runtime} exec ${containerId} mkdir -p "${parentDir}"`;
            const writeFileCmd = `${runtime} exec -i ${containerId} sh -c 'base64 -d > ${mapping.container}'`;

            execSync(createDirCmd, { stdio: 'pipe' });
            execSync(writeFileCmd, {
              input: Buffer.from(fileContent, 'utf8').toString('base64'),
              stdio: ['pipe', 'pipe', 'pipe'],
            });
            console.log(`✅ [ClaudeCredentialManager] Copied file ${mapping.host} to container`);
          }
        } catch (error) {
          console.warn(
            `⚠️ [ClaudeCredentialManager] Failed to copy ${mapping.host}:`,
            error instanceof Error ? error.message : error
          );
        }
      }
    }
  }

  /**
   * Setup credential copying for folder replication
   */
  async setupCredentialReplication(
    sourceHost: string,
    targetHost: string,
    user: string
  ): Promise<void> {
    console.log(
      `🔄 [ClaudeCredentialManager] Setting up credential replication from ${sourceHost} to ${targetHost}`
    );

    if (this.platform === 'linux') {
      // Export credentials from source
      const exportCmd = `ssh ${user}@${sourceHost} "secret-tool search service claude-code || secret-tool search service anthropic"`;
      try {
        const credentials = execSync(exportCmd, { stdio: 'pipe', encoding: 'utf8' });

        if (credentials.trim()) {
          // Import credentials to target
          const importScript = `
            #!/bin/bash
            while IFS= read -r line; do
              if [[ $line == *"service ="* ]]; then
                service=$(echo "$line" | cut -d'=' -f2 | xargs)
              elif [[ $line == *"account ="* ]]; then
                account=$(echo "$line" | cut -d'=' -f2 | xargs)
              elif [[ $line == *"password ="* ]]; then
                password=$(echo "$line" | cut -d'=' -f2 | xargs)
                echo "$password" | secret-tool store --label="Claude Code: $service/$account" service "$service" account "$account"
              fi
            done
          `;

          const tempScript = '/tmp/claude-credential-import.sh';
          const setupCmd = `ssh ${user}@${targetHost} "echo '${importScript}' > ${tempScript} && chmod +x ${tempScript}"`;
          const runCmd = `echo '${credentials}' | ssh ${user}@${targetHost} "${tempScript}"`;

          execSync(setupCmd, { stdio: 'pipe' });
          execSync(runCmd, { stdio: 'pipe' });

          console.log(
            `✅ [ClaudeCredentialManager] Successfully replicated credentials to ${targetHost}`
          );
        }
      } catch (error) {
        console.warn(
          `⚠️ [ClaudeCredentialManager] Credential replication failed:`,
          error instanceof Error ? error.message : error
        );
      }
    } else {
      console.log(
        `📝 [ClaudeCredentialManager] Credential replication not needed for ${this.platform} (using native credential storage)`
      );
    }
  }
}

/**
 * Claude CLI adapter
 * Handles all Claude-specific configuration, commands, and environment setup
 */
export class ClaudeAdapter implements ProviderAdapter {
  readonly provider: ProviderIdentifier = 'claude';
  private readonly cliPath = PathManager.getClaudeCliPath();
  private readonly credentialManager = new ClaudeCredentialManager();

  generateServerName(agentId: string): string {
    return `aglit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  }

  sanitizeArgs(providerArgs: string[], prompt?: string): SanitizedArgs {
    const sanitizedProviderArgs: string[] = [];
    const sessionArgumentPrefixes = ['--session', '--session-id'];
    for (let i = 0; i < providerArgs.length; i++) {
      const current = providerArgs[i];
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

    const strippedArgs = providerArgs.filter(arg =>
      sessionArgumentPrefixes.some(prefix => arg === prefix || arg.startsWith(`${prefix}=`))
    );
    if (strippedArgs.length > 0) {
      console.warn(
        '[ClaudeAdapter] Stripping session arguments from Claude provider args:',
        strippedArgs
      );
    }

    const cliArgs = [...sanitizedProviderArgs];
    if (prompt !== undefined) {
      // Use --print for one-shot mode to avoid interactive banner
      cliArgs.push('--print', prompt);
    }

    return {
      cliArgs,
      isInteractive: typeof prompt === 'undefined',
      interactivePreferred: true,
    };
  }

  getCommandSpec(
    useContainer: boolean,
    nodeExecutable: string,
    sanitized: SanitizedArgs
  ): CommandSpec {
    // Use bundled Claude CLI v2.0.14 instead of global installation
    return {
      commandExecutable: nodeExecutable,
      commandArgs: [this.cliPath, ...sanitized.cliArgs],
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

  async copyCredentials(runtime: 'podman' | 'docker', containerId: string): Promise<void> {
    // Claude authentication is handled via bind mount of ~/.claude.json (for macOS)
    // For Linux, copy credentials from system credential managers
    console.log(`✅ [ClaudeAdapter] Copying Claude credentials to container`);
    try {
      await this.credentialManager.copyCredentialsToContainer(runtime, containerId);
    } catch (error) {
      console.warn(
        `⚠️ [ClaudeAdapter] Failed to copy credentials to container:`,
        error instanceof Error ? error.message : error
      );
    }
  }

  async setupMCP(
    runtime: 'podman' | 'docker',
    containerId: string,
    params: ContainerConfigParams
  ): Promise<void> {
    // No-op for Claude provider
    // Claude CLI automatically merges .claude/mcp_servers.json into .claude.json which causes file corruption
    // Instead, we rely on the MCP bridge for container<->host communication
    console.log(
      `📝 [ClaudeAdapter] Skipping MCP config write - using MCP bridge for agent communication`
    );
  }

  async writeConfigToContainer(
    runtime: 'podman' | 'docker',
    containerId: string,
    params: ContainerConfigParams
  ): Promise<void> {
    // For provider invocations, set up credentials (MCP is no-op for Claude)
    await this.copyCredentials(runtime, containerId);
    await this.setupMCP(runtime, containerId, params);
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

  prepareSession(
    agentId: string,
    sessionId: string,
    sessionPath: string,
    workingDirectory: string
  ): void {
    // Claude session preparation is minimal
    console.log(`[ClaudeAdapter] Preparing session for agent ${agentId}`);
  }

  /**
   * Setup credential replication for folder/environment replication
   */
  async setupCredentialReplication(
    sourceHost: string,
    targetHost: string,
    user: string
  ): Promise<void> {
    return await this.credentialManager.setupCredentialReplication(sourceHost, targetHost, user);
  }
}
