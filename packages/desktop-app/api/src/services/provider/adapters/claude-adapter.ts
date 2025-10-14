import { PathManager } from '@aglit-ai/types';
import { execFileSync, execSync } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  CONTAINER_ANTHROPIC_DIR,
  CONTAINER_CLAUDE_CONFIG_DIR,
  CONTAINER_CLAUDE_CONFIG_PATH,
  CONTAINER_CLAUDE_HOME_DIR,
  CONTAINER_CLAUDE_USER,
  CONTAINER_CLAUDE_USER_HOME_DIR,
} from '../../core/container-paths';

import type { ProviderIdentifier } from '../provider-invocation-service';
import type {
  CommandSpec,
  ConfigParams,
  ContainerConfigParams,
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

const CLAUDE_OWNER = `${CONTAINER_CLAUDE_USER}:${CONTAINER_CLAUDE_USER}`;

const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\''`)}'`;

function runRootScript(
  runtime: 'podman' | 'docker',
  containerId: string,
  script: string,
  input?: string | Buffer
): void {
  execFileSync(runtime, ['exec', '--user', '0:0', containerId, '/bin/sh', '-lc', script], {
    input,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function writeSecureClaudeFile(
  runtime: 'podman' | 'docker',
  containerId: string,
  targetPath: string,
  content: string | Buffer,
  mode: string = '600'
): void {
  const dir = path.posix.dirname(targetPath);
  const buffer = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
  const base64Content = Buffer.from(`${buffer.toString('base64')}\n`, 'utf8');

  const prepareDirScript = [
    'set -e',
    'umask 077',
    `mkdir -p ${shellQuote(dir)}`,
    `chown ${CLAUDE_OWNER} ${shellQuote(dir)} || true`,
    `chmod 700 ${shellQuote(dir)} || true`,
  ].join(' && ');

  runRootScript(runtime, containerId, prepareDirScript);

  const writeCmd = `${runtime} exec -i ${containerId} sh -c 'umask 077; base64 -d > ${shellQuote(
    `${targetPath}.tmp`
  )}'`;
  execSync(writeCmd, {
    input: base64Content,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const finalizeScript = [
    `chown ${CLAUDE_OWNER} ${shellQuote(`${targetPath}.tmp`)} || true`,
    `chmod ${mode} ${shellQuote(`${targetPath}.tmp`)}`,
    `mv ${shellQuote(`${targetPath}.tmp`)} ${shellQuote(targetPath)}`,
  ].join(' && ');
  runRootScript(runtime, containerId, finalizeScript);
}

function secureClaudeDirectory(
  runtime: 'podman' | 'docker',
  containerId: string,
  directory: string
): void {
  const quotedDir = shellQuote(directory);
  const script = `if [ -d ${quotedDir} ]; then chown -R ${CLAUDE_OWNER} ${quotedDir} || true; find ${quotedDir} -type d -exec chmod 700 {} +; find ${quotedDir} -type f -exec chmod 600 {} +; fi`;
  runRootScript(runtime, containerId, script);
}

function ensureValidClaudeConfig(runtime: 'podman' | 'docker', containerId: string): void {
  try {
    const content = execSync(`${runtime} exec ${containerId} cat ${CONTAINER_CLAUDE_CONFIG_PATH}`, {
      encoding: 'utf8',
    });
    if (!content || !content.trim()) {
      throw new Error('Empty Claude config');
    }
    JSON.parse(content);
  } catch (error) {
    console.warn(
      `⚠️ [ClaudeCredentialManager] Detected invalid .claude.json inside container, regenerating:`,
      error instanceof Error ? error.message : error
    );
    const fallbackConfig = JSON.stringify({ projects: {} }, null, 2);
    writeSecureClaudeFile(
      runtime,
      containerId,
      CONTAINER_CLAUDE_CONFIG_PATH,
      fallbackConfig,
      '600'
    );
  }
}

/**
 * Cross-platform credential management for Claude Code authentication
 */
class ClaudeCredentialManager {
  private platform = os.platform();
  private credentialFingerprints = new Map<string, string>();

  /**
   * Copy Claude credentials to container from host credential stores
   */
  async copyCredentialsToContainer(
    runtime: 'podman' | 'docker',
    containerId: string
  ): Promise<void> {
    const cacheKey = `${runtime}:${containerId}`;
    const alreadyInstalled = this.credentialsAlreadyInstalled(runtime, containerId);

    let hostCredentialJson: string | null = null;
    let exportedCredentials: Record<string, any> | null = null;
    let computedFingerprint: string | null = null;

    if (this.platform === 'darwin') {
      try {
        const macData = await this.extractMacOSKeychainCredentials();
        if (macData) {
          hostCredentialJson = macData.json;
          exportedCredentials = macData.parsed;
          computedFingerprint = this.computeFingerprint(macData.json);
        }
      } catch (error) {
        console.warn(
          `⚠️ [ClaudeCredentialManager] Failed to read macOS Keychain credentials: ${error instanceof Error ? error.message : error}`
        );
      }
    }

    const previousFingerprint = this.credentialFingerprints.get(cacheKey);
    if (alreadyInstalled && computedFingerprint && computedFingerprint === previousFingerprint) {
      console.log(
        `♻️ [ClaudeCredentialManager] Credentials unchanged for ${containerId}, skipping copy`
      );
      this.credentialFingerprints.set(cacheKey, computedFingerprint);
      return;
    }

    console.log(
      computedFingerprint && computedFingerprint === previousFingerprint
        ? `♻️ [ClaudeCredentialManager] Refreshing credentials in container ${containerId} from ${this.platform}`
        : `🔑 [ClaudeCredentialManager] Copying credentials to container ${containerId} from ${this.platform}`
    );

    this.ensureSupportDirectories(runtime, containerId);

    if (this.platform === 'darwin') {
      if (hostCredentialJson) {
        await this.writeMacOSCredentials(runtime, containerId, hostCredentialJson);
      }

      await this.copyConfigFiles(runtime, containerId, exportedCredentials);
    } else {
      try {
        exportedCredentials = await this.copyLinuxCredentials(runtime, containerId);
        await this.copyConfigFiles(runtime, containerId, exportedCredentials);
      } catch (error) {
        console.warn(
          `⚠️ [ClaudeCredentialManager] Failed to copy Linux credentials: ${error instanceof Error ? error.message : error}`
        );
        await this.copyConfigFiles(runtime, containerId, exportedCredentials);
      }
    }

    if (computedFingerprint) {
      this.credentialFingerprints.set(cacheKey, computedFingerprint);
    } else {
      this.credentialFingerprints.delete(cacheKey);
    }
  }

  /**
   * Extract credentials from macOS Keychain and create .claude.json in container
   * This handles Claude CLI 2.x which stores credentials in macOS Keychain on the host
   */
  private ensureSupportDirectories(runtime: 'podman' | 'docker', containerId: string): void {
    const supportDirs = [
      {
        path: path.posix.join(CONTAINER_CLAUDE_USER_HOME_DIR, '.aglit-ai'),
        owner: CLAUDE_OWNER,
        mode: '700'
      },
      {
        path: path.posix.join(CONTAINER_CLAUDE_USER_HOME_DIR, '.aglit-ai', 'agent-versions'),
        owner: CLAUDE_OWNER,
        mode: '700'
      },
      {
        path: path.posix.join(CONTAINER_CLAUDE_USER_HOME_DIR, '.aglit-ai', 'python-venvs'),
        owner: CLAUDE_OWNER,
        mode: '700'
      },
      {
        path: '/opt/homebrew/Cellar/python@3.13/3.13.7/Frameworks/Python.framework/Versions/3.13/bin',
        owner: 'root:root',
        mode: '755'
      }
    ];

    const scriptParts: string[] = [
      'set -e',
      'umask 077'
    ];

    for (const entry of supportDirs) {
      const commands = [
        `mkdir -p ${shellQuote(entry.path)}`
      ];
      if (entry.owner) {
        commands.push(`chown ${entry.owner} ${shellQuote(entry.path)} || true`);
      }
      if (entry.mode) {
        commands.push(`chmod ${entry.mode} ${shellQuote(entry.path)} || true`);
      }
      scriptParts.push(commands.join(' && '));
    }

    runRootScript(runtime, containerId, scriptParts.join(' && '));
  }

  private computeFingerprint(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }
  private async extractMacOSKeychainCredentials(): Promise<{ json: string; parsed: Record<string, any> } | null> {
    console.log(`🔐 [ClaudeCredentialManager] Extracting credentials from macOS Keychain`);

    try {
      const keychainCmd = 'security find-generic-password -s "Claude Code-credentials" -w';
      const credentialsJson = execSync(keychainCmd, { stdio: 'pipe', encoding: 'utf8' }).trim();

      if (!credentialsJson) {
        console.warn(`⚠️ [ClaudeCredentialManager] No credentials found in macOS Keychain`);
        return null;
      }

      const credentials = JSON.parse(credentialsJson);
      return { json: credentialsJson, parsed: credentials };
    } catch (error) {
      console.warn(`⚠️ [ClaudeCredentialManager] Failed to extract macOS credentials:`, error);
      return null;
    }
  }

  private async writeMacOSCredentials(
    runtime: 'podman' | 'docker',
    containerId: string,
    credentialsJson: string
  ): Promise<void> {
    writeSecureClaudeFile(
      runtime,
      containerId,
      path.posix.join(CONTAINER_CLAUDE_HOME_DIR, '.credentials.json'),
      credentialsJson,
      '400'
    );

    console.log(
      `✅ [ClaudeCredentialManager] Created ${path.posix.join(CONTAINER_CLAUDE_HOME_DIR, '.credentials.json')} with OAuth credentials`
    );
  }

  /**
   * Copy credentials from macOS Keychain or Linux credential managers
   */
  private async copyLinuxCredentials(
    runtime: 'podman' | 'docker',
    containerId: string
  ): Promise<Record<string, any> | null> {
    console.log(`🔑 [ClaudeCredentialManager] Attempting to copy Linux credentials`);

    try {
      execSync('which secret-tool', { stdio: 'pipe' });

      const credentialServices = ['Claude Code-credentials', 'claude-code', 'anthropic', 'claude'];
      const foundCredentials: Array<{ service: string; account: string; value: string }> = [];

      for (const service of credentialServices) {
        try {
          const searchCmd = `secret-tool search service ${shellQuote(service)}`;
          const searchResult = execSync(searchCmd, { stdio: 'pipe', encoding: 'utf8' });
          if (!searchResult.trim()) {
            continue;
          }
          const lines = searchResult.split('\n');
          for (const line of lines) {
            if (!line.includes('account =')) {
              continue;
            }
            const account = line.split('=')[1]?.trim();
            if (!account) {
              continue;
            }
            try {
              const lookupCmd = `secret-tool lookup service ${shellQuote(service)} account ${shellQuote(account)}`;
              const value = execSync(lookupCmd, { stdio: 'pipe', encoding: 'utf8' }).trim();
              if (value) {
                foundCredentials.push({ service, account, value });
              }
            } catch {
              // Ignore lookup failures for individual accounts
            }
          }
        } catch {
          // Service not found in credential store
        }
      }

      if (foundCredentials.length > 0) {
        const installCmd = `${runtime} exec ${containerId} sh -c 'command -v secret-tool || (apt-get update && apt-get install -y libsecret-tools)'`;
        try {
          execSync(installCmd, { stdio: 'pipe' });
        } catch {
          console.warn(
            '⚠️ [ClaudeCredentialManager] Failed to install secret-tool in container, using fallback'
          );
          return null;
        }

        let primaryCredentials: Record<string, any> | null = null;

        for (const cred of foundCredentials) {
          const storeCmd = `echo "${cred.value.replace(/"/g, '\\"')}" | ${runtime} exec -i ${containerId} secret-tool store --label="Claude Code: ${cred.service}/${cred.account}" service ${shellQuote(cred.service)} account ${shellQuote(cred.account)}`;
          try {
            execSync(storeCmd, { stdio: 'pipe' });
            if (!primaryCredentials) {
              try {
                primaryCredentials = JSON.parse(cred.value);
              } catch {
                // value might not be JSON; ignore
              }
            }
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

        return primaryCredentials;
      }
    } catch {
      console.log(
        '📝 [ClaudeCredentialManager] secret-tool not available, checking for alternative credential managers'
      );
    }

    await this.tryAlternativeLinuxCredentialManagers(runtime, containerId);
    return null;
  }

  private credentialsAlreadyInstalled(runtime: 'podman' | 'docker', containerId: string): boolean {
    const credentialPath = path.posix.join(CONTAINER_CLAUDE_HOME_DIR, '.credentials.json');
    const configPath = CONTAINER_CLAUDE_CONFIG_PATH;
    try {
      execSync(`${runtime} exec ${containerId} test -f ${shellQuote(credentialPath)}`, {
        stdio: 'ignore',
      });
      execSync(`${runtime} exec ${containerId} test -f ${shellQuote(configPath)}`, {
        stdio: 'ignore',
      });
      return true;
    } catch {
      return false;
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
          const fileBuffer = fs.readFileSync(credFile);
          const target = path.posix.join(CONTAINER_CLAUDE_HOME_DIR, path.basename(credFile));
          writeSecureClaudeFile(runtime, containerId, target, fileBuffer, '600');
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
  private async copyConfigFiles(
    runtime: 'podman' | 'docker',
    containerId: string,
    exportedCredentials?: Record<string, any> | null
  ): Promise<void> {
    console.log(
      `📁 [ClaudeCredentialManager] Copying Claude config files to container ${containerId}`
    );

    // First, clean up any old corrupted .claude.json from previous runs
    try {
      execSync(`${runtime} exec ${containerId} rm -f ${CONTAINER_CLAUDE_CONFIG_PATH}`, {
        stdio: 'pipe',
      });
      console.log(`🧹 [ClaudeCredentialManager] Cleaned up old .claude.json from container`);
    } catch (error) {
      // Ignore errors - file might not exist
    }

    const claudeJsonPath = path.join(os.homedir(), '.claude.json');

    // Always copy ~/.claude.json as it contains important config (projects, history, mcpServers, etc.)
    // OAuth credentials are handled separately via Keychain -> .credentials.json
    const configFiles: Array<{ host: string; container: string; isDirectory?: boolean }> = [
      {
        host: path.join(os.homedir(), '.anthropic'),
        container: CONTAINER_ANTHROPIC_DIR,
        isDirectory: true,
      },
      {
        host: path.join(os.homedir(), '.config', 'claude'),
        container: CONTAINER_CLAUDE_CONFIG_DIR,
        isDirectory: true,
      },
    ];

    // Always copy full .claude.json to get projects, history, and other config
    if (fs.existsSync(claudeJsonPath)) {
      try {
        const fileContent = fs.readFileSync(claudeJsonPath, 'utf8');
        writeSecureClaudeFile(
          runtime,
          containerId,
          CONTAINER_CLAUDE_CONFIG_PATH,
          fileContent,
          '600'
        );
        console.log(
          `📋 [ClaudeCredentialManager] Copied host .claude.json to container with secure permissions`
        );
      } catch (error) {
        console.warn(
          `⚠️ [ClaudeCredentialManager] Failed to copy host .claude.json:`,
          error instanceof Error ? error.message : error
        );
      }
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
            secureClaudeDirectory(runtime, containerId, mapping.container);
            console.log(
              `✅ [ClaudeCredentialManager] Copied directory ${mapping.host} to container`
            );
          } else {
            const fileBuffer = fs.readFileSync(mapping.host);
            writeSecureClaudeFile(runtime, containerId, mapping.container, fileBuffer, '600');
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

    ensureValidClaudeConfig(runtime, containerId);

    if (exportedCredentials && Object.keys(exportedCredentials).length > 0) {
      await this.injectCredentialsIntoConfig(runtime, containerId, exportedCredentials);
    } else {
      await this.injectCredentialsFromContainer(runtime, containerId);
    }
  }

  private async injectCredentialsFromContainer(
    runtime: 'podman' | 'docker',
    containerId: string
  ): Promise<void> {
    try {
      const credentialsPath = path.posix.join(CONTAINER_CLAUDE_HOME_DIR, '.credentials.json');
      const credentialsJson = execSync(
        `${runtime} exec ${containerId} cat ${shellQuote(credentialsPath)}`,
        { encoding: 'utf8' }
      );
      if (!credentialsJson.trim()) {
        return;
      }
      const credentials = JSON.parse(credentialsJson);
      await this.injectCredentialsIntoConfig(runtime, containerId, credentials);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/No such file or directory/i.test(message)) {
        console.warn(
          `⚠️ [ClaudeCredentialManager] Failed to read container credentials for injection: ${message}`
        );
      }
    }
  }

  private async injectCredentialsIntoConfig(
    runtime: 'podman' | 'docker',
    containerId: string,
    credentials: Record<string, any>
  ): Promise<void> {
    if (!credentials || typeof credentials !== 'object') {
      return;
    }

    const sourceOauth =
      typeof credentials.claudeAiOauth === 'object' && credentials.claudeAiOauth !== null
        ? credentials.claudeAiOauth
        : credentials;

    try {
      const configPath = CONTAINER_CLAUDE_CONFIG_PATH;
      let config: Record<string, any> = {};
      try {
        const rawConfig = execSync(`${runtime} exec ${containerId} cat ${shellQuote(configPath)}`, {
          encoding: 'utf8',
        });
        if (rawConfig.trim()) {
          config = JSON.parse(rawConfig);
        }
      } catch (readError) {
        console.warn(
          `⚠️ [ClaudeCredentialManager] Unable to read existing container config: ${
            readError instanceof Error ? readError.message : readError
          }`
        );
      }

      const oauth: Record<string, any> =
        typeof config.claudeAiOauth === 'object' && config.claudeAiOauth !== null
          ? { ...config.claudeAiOauth }
          : {};

      let updated = false;
      const keyMapping: Record<string, string[]> = {
        access_token: ['access_token', 'accessToken', 'token', 'access-token'],
        refresh_token: ['refresh_token', 'refreshToken', 'refresh-token'],
        id_token: ['id_token', 'idToken'],
        token_type: ['token_type', 'tokenType', 'token-type'],
        expires_at: ['expires_at', 'expiresAt'],
      };

      for (const [targetKey, aliases] of Object.entries(keyMapping)) {
        const value = aliases.reduce<any>((acc, alias) => {
          if (acc !== undefined && acc !== null && acc !== '') {
            return acc;
          }
          return sourceOauth[alias as keyof typeof sourceOauth];
        }, undefined);

        if (value !== undefined && value !== null && value !== '') {
          oauth[targetKey] = value;
          updated = true;
        }
      }

      // Anthropic CLI 2.x includes scopes + subscription info; preserve if present.
      if (
        Array.isArray(sourceOauth.scopes) &&
        (oauth.scopes === undefined || oauth.scopes === null)
      ) {
        oauth.scopes = sourceOauth.scopes;
        updated = true;
      }
      if (
        typeof sourceOauth.subscriptionType === 'string' &&
        (oauth.subscriptionType === undefined || oauth.subscriptionType === null)
      ) {
        oauth.subscriptionType = sourceOauth.subscriptionType;
        updated = true;
      }

      // Default token type when missing – Claude CLI expects Bearer.
      if (!oauth.token_type) {
        oauth.token_type = 'Bearer';
      }

      if (!updated) {
        return;
      }

      config.claudeAiOauth = oauth;
      const serialized = JSON.stringify(config, null, 2);
      writeSecureClaudeFile(runtime, containerId, configPath, serialized, '600');
      console.log('✅ [ClaudeCredentialManager] Injected OAuth credentials into container config');
    } catch (error) {
      console.warn(
        `⚠️ [ClaudeCredentialManager] Failed to inject credentials into container config: ${
          error instanceof Error ? error.message : error
        }`
      );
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
              if [[ \$line == *"service ="* ]]; then
                service=\$(echo "\$line" | cut -d'=' -f2 | xargs)
              elif [[ \$line == *"account ="* ]]; then
                account=\$(echo "\$line" | cut -d'=' -f2 | xargs)
              elif [[ \$line == *"password ="* ]]; then
                password=\$(echo "\$line" | cut -d'=' -f2 | xargs)
                echo "\$password" | secret-tool store --label="Claude Code: \$service/\$account" service "\$service" account "\$account"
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
  private readonly streamSessions = new Map<
    string,
    {
      messageId: string | null;
      text: string;
      logged: boolean;
    }
  >();
  private readonly containerPreparationState = new Map<
    string,
    {
      credentialsCopied: boolean;
      bridgeEntryCopied: boolean;
      lastSessionId?: string;
      claudeConfig?: any;
      lastBridgeEnvSignature?: string;
      lastContainerSessionPath?: string;
    }
  >();

  generateServerName(agentId: string): string {
    return `aglit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  }

  private normalizeBridgeEnv(
    env?: Record<string, string | undefined>
  ): Record<string, string> | undefined {
    if (!env) {
      return undefined;
    }
    const entries = Object.entries(env).filter(
      ([, value]) => value !== undefined && value !== null
    ) as Array<[string, string]>;
    if (entries.length === 0) {
      return {};
    }
    return Object.fromEntries(entries);
  }

  private serializeBridgeEnv(env?: Record<string, string>): string {
    if (!env) {
      return '';
    }
    const normalized = Object.entries(env)
      .filter(([, value]) => value !== undefined && value !== null && value !== '')
      .sort(([a], [b]) => {
        if (a === b) {
          return 0;
        }
        return a > b ? 1 : -1;
      });
    return JSON.stringify(normalized);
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
      const normalizedPrompt = prompt.endsWith('\n') ? prompt : `${prompt}\n`;

      const hasPrint = cliArgs.includes('--print');
      if (!hasPrint) {
        cliArgs.push('--print');
      }

      const hasOutputFormat = cliArgs.some(arg => arg.startsWith('--output-format'));
      if (!hasOutputFormat) {
        cliArgs.push('--output-format', 'stream-json');
      }

      const hasPartialFlag = cliArgs.includes('--include-partial-messages');
      if (!hasPartialFlag) {
        cliArgs.push('--include-partial-messages');
      }

      const hasVerbose = cliArgs.includes('--verbose');
      if (!hasVerbose) {
        cliArgs.push('--verbose');
      }

      // Automatically bypass tool permission prompts in non-interactive mode
      const hasPermissionArg = cliArgs.some(
        arg => arg === '--permission-mode' || arg.startsWith('--permission-mode=')
      );
      if (!hasPermissionArg) {
        cliArgs.push('--permission-mode', 'bypassPermissions');
      }

      cliArgs.push(normalizedPrompt);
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
    const cliEntry = useContainer
      ? path.posix.join('/usr/local/claude-cli', path.posix.basename(this.cliPath))
      : this.cliPath;

    return {
      commandExecutable: useContainer ? 'node' : nodeExecutable,
      commandArgs: [cliEntry, ...sanitized.cliArgs],
    };
  }

  buildConfig(params: ConfigParams): object {
    const serverName = this.generateServerName(params.agentId);

    const existingConfig = this.readExistingConfig();
    const projects = existingConfig.projects ?? {};
    const projectEntry = projects[params.projectPath] ?? {
      mcpServers: {},
      // allowedTools: [],
      hasTrustDialogAccepted: true,
      bypassPermissionsModeAccepted: true,
    };

    const env: Record<string, string> = {
      AGLIT_SESSION_PATH: params.projectPath,
    };

    if (params.bridgeEnv) {
      for (const [key, value] of Object.entries(params.bridgeEnv)) {
        if (value !== undefined && value !== null && value !== '') {
          env[key] = value;
        }
      }
    }

    projectEntry.mcpServers = projectEntry.mcpServers ?? {};
    projectEntry.mcpServers[serverName] = {
      type: 'stdio',
      command: 'node',
      args: [params.commandPath, '--agent-id', params.agentId, '--session-id', params.sessionId],
      env,
    };

    projects[params.projectPath] = projectEntry;

    return {
      ...existingConfig,
      projects,
    };
  }

  private readExistingConfig(): any {
    try {
      const configPath = path.join(os.homedir(), '.claude.json');
      if (fs.existsSync(configPath)) {
        const raw = fs.readFileSync(configPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          return parsed;
        }
      }
    } catch (error) {
      console.warn(`⚠️ [ClaudeAdapter] Failed to read existing host Claude config:`, error);
    }
    return {};
  }

  writeConfigToHost(params: HostConfigParams): void {
    try {
      const mergedConfig = this.buildConfig({
        agentId: params.agentId,
        sessionId: params.sessionId,
        commandPath: params.mcpBridgeEntryPath,
        projectPath: params.sessionPath,
        bridgeEnv: params.bridgeEnv,
      });

      const configPath = path.join(os.homedir(), '.claude.json');
      ensureFileWithContent(configPath, JSON.stringify(mergedConfig, null, 2));
      console.log(`[ClaudeAdapter] Updated host .claude.json with merged MCP config for session ${params.sessionId}`);
    } catch (error) {
      console.warn(`⚠️ [ClaudeAdapter] Failed to write host Claude config:`, error);
    }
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
    console.log(`📝 [ClaudeAdapter] Writing Claude MCP bridge config to container ${containerId}`);
    console.log(`🔍 [ClaudeAdapter] Bridge entry path for container: ${params.bridgeEntryPath}`);

    // Copy MCP bridge files from host to container if they're staged outside the workspace
    if (params.hostBridgePaths) {
      console.log(`📦 [ClaudeAdapter] Copying MCP bridge files to container...`);
      try {
        // Extract directory paths from the container bridge entry path
        const containerBridgeDir = path.posix.dirname(params.bridgeEntryPath);

        // Create the directory in the container
        const mkdirBridgeCmd = `${runtime} exec ${containerId} mkdir -p "${containerBridgeDir}"`;
        execSync(mkdirBridgeCmd, { encoding: 'utf8' });

        // Copy the bridge entry file
        const copyBridgeCmd = `${runtime} cp "${params.hostBridgePaths.hostBridgeEntryPath}" "${containerId}:${params.bridgeEntryPath}"`;
        execSync(copyBridgeCmd, { encoding: 'utf8' });
        console.log(
          `✅ [ClaudeAdapter] Copied MCP bridge entry to container: ${params.bridgeEntryPath}`
        );

        // Note: We don't need to copy the standalone path here since it's only used on the host
      } catch (error) {
        console.warn(`⚠️  [ClaudeAdapter] Failed to copy MCP bridge files to container:`, error);
        // Continue anyway - the verification step below will catch this
      }
    } else {
      console.log(`ℹ️  [ClaudeAdapter] Using workspace-relative MCP bridge files (no copy needed)`);
    }

    try {
      // Read existing .claude.json from container
      const readCmd = `${runtime} exec ${containerId} cat ${CONTAINER_CLAUDE_CONFIG_PATH}`;
      let existingConfig: any;

      try {
        const configJson = execSync(readCmd, { encoding: 'utf8' });
        existingConfig = JSON.parse(configJson);
        console.log(`✅ [ClaudeAdapter] Read existing .claude.json from container`);
      } catch (error) {
        console.warn(
          `⚠️ [ClaudeAdapter] Could not read existing .claude.json, creating new config:`,
          error
        );
        existingConfig = {};
      }

      // Build bridge MCP server configuration
      const serverName = this.generateServerName(params.agentId);
      const mcpServer: any = {
        type: 'stdio',
        command: 'node',
        args: [
          params.bridgeEntryPath,
          '--agent-id',
          params.agentId,
          '--session-id',
          params.sessionId,
        ],
      };

      // Add bridge environment variables
      const env: Record<string, string> = {};
      Object.entries(params.bridgeEnv).forEach(([key, value]) => {
        if (value !== undefined && value !== null && value !== '') {
          env[key] = value;
        }
      });
      mcpServer.env = env;

      // Ensure projects section exists
      if (!existingConfig.projects) {
        existingConfig.projects = {};
      }

      // Use container session path as project path (this matches the container working directory)
      const projectPath = params.containerSessionPath;
      console.log(
        `📂 [ClaudeAdapter] Using container session path as project path: ${projectPath}`
      );

      // Ensure project exists for the container session path
      if (!existingConfig.projects[projectPath]) {
        existingConfig.projects[projectPath] = {
          // allowedTools: [],
          hasTrustDialogAccepted: true,
          bypassPermissionsModeAccepted: true,
          enabledMcpjsonServers: [],
          disabledMcpjsonServers: [],
        };
      }

      // Ensure enabled/disabled MCP server lists exist
      if (!existingConfig.projects[projectPath].enabledMcpjsonServers) {
        existingConfig.projects[projectPath].enabledMcpjsonServers = [];
      }
      if (!existingConfig.projects[projectPath].disabledMcpjsonServers) {
        existingConfig.projects[projectPath].disabledMcpjsonServers = [];
      }

      const projectConfig = existingConfig.projects[projectPath];

      // REPLACE mcpServers completely with bridge configuration
      projectConfig.mcpServers = {
        [serverName]: mcpServer,
      };

      const ensureArray = (key: string): string[] => {
        const current = projectConfig[key];
        if (Array.isArray(current)) {
          return current;
        }
        projectConfig[key] = [];
        return projectConfig[key] as string[];
      };

      const addToEnabledList = (key: string) => {
        const list = ensureArray(key);
        if (!list.includes(serverName)) {
          list.push(serverName);
        }
      };

      const removeFromDisabledList = (key: string) => {
        if (!Array.isArray(projectConfig[key])) {
          return;
        }
        const list = projectConfig[key] as string[];
        const index = list.indexOf(serverName);
        if (index !== -1) {
          list.splice(index, 1);
        }
      };

      addToEnabledList('enabledMcpjsonServers');
      addToEnabledList('enabledMcpServers');
      removeFromDisabledList('disabledMcpjsonServers');
      removeFromDisabledList('disabledMcpServers');

      console.log(`📄 [ClaudeAdapter] Updated config with bridge MCP server: ${serverName}`);
      if (process.env.AGLIT_DEBUG_CLI === '1') {
        console.log(
          `📄 [ClaudeAdapter] Bridge MCP server config:`,
          JSON.stringify(mcpServer, null, 2)
        );
      }

      // Write updated config back to container with secure permissions
      const updatedConfigJson = JSON.stringify(existingConfig, null, 2);
      writeSecureClaudeFile(
        runtime,
        containerId,
        CONTAINER_CLAUDE_CONFIG_PATH,
        updatedConfigJson,
        '600'
      );

      console.log(`✅ [ClaudeAdapter] Successfully wrote Claude MCP bridge config to container`);
      ensureValidClaudeConfig(runtime, containerId);

      // Verify the bridge entry file exists in the container
      const verifyCmd = `${runtime} exec ${containerId} test -f "${params.bridgeEntryPath}" && echo "EXISTS" || echo "MISSING"`;
      try {
        const result = execSync(verifyCmd, { encoding: 'utf8' }).trim();
        if (result === 'MISSING') {
          console.warn(
            `⚠️ [ClaudeAdapter] Bridge entry file MISSING in container: ${params.bridgeEntryPath}`
          );
          console.warn(`⚠️ [ClaudeAdapter] This will cause MCP connection failures!`);
        } else {
          console.log(
            `✅ [ClaudeAdapter] Bridge entry file exists in container: ${params.bridgeEntryPath}`
          );
        }
      } catch (verifyError) {
        console.warn(
          `⚠️ [ClaudeAdapter] Could not verify bridge entry file in container:`,
          verifyError
        );
      }
    } catch (error) {
      console.error(
        `❌ [ClaudeAdapter] Failed to write Claude MCP bridge config to container:`,
        error
      );
      throw error;
    }
  }

  async writeConfigToContainer(
    runtime: 'podman' | 'docker',
    containerId: string,
    params: ContainerConfigParams
  ): Promise<void> {
    const cacheKey = `${runtime}:${containerId}`;
    const state = this.containerPreparationState.get(cacheKey) ?? {
      credentialsCopied: false,
      bridgeEntryCopied: false,
      lastSessionId: undefined,
      claudeConfig: undefined,
      lastBridgeEnvSignature: undefined,
      lastContainerSessionPath: undefined,
    };

    if (!state.credentialsCopied) {
      await this.copyCredentials(runtime, containerId);
      state.credentialsCopied = true;
    } else {
      console.log(
        `🔁 [ClaudeAdapter] Credentials already present in container ${containerId}, skipping copy`
      );
    }

    const normalizedBridgeEnv = this.normalizeBridgeEnv(params.bridgeEnv);
    const bridgeEnvSignature = this.serializeBridgeEnv(normalizedBridgeEnv);
    const resolvedContainerPath = params.containerSessionPath ?? '';
    const hasHostBridgeOverrides =
      params.hostBridgePaths && Object.keys(params.hostBridgePaths).length > 0;
    const canReuseExistingConfig =
      state.bridgeEntryCopied &&
      state.lastSessionId === params.sessionId &&
      state.lastContainerSessionPath === resolvedContainerPath &&
      state.lastBridgeEnvSignature === bridgeEnvSignature &&
      !hasHostBridgeOverrides;

    if (canReuseExistingConfig) {
      console.log(
        `♻️ [ClaudeAdapter] Reusing existing MCP configuration for container ${containerId}`
      );
    }

    const bridgeEnvForConfig: Record<string, string | undefined> =
      normalizedBridgeEnv ?? params.bridgeEnv ?? {};

    const bridgeParams: ContainerConfigParams = {
      ...params,
      bridgeEnv: bridgeEnvForConfig,
      hostBridgePaths: state.bridgeEntryCopied ? undefined : params.hostBridgePaths,
    };

    await this.setupMCP(runtime, containerId, bridgeParams);
    state.bridgeEntryCopied = true;
    state.lastSessionId = params.sessionId;
    state.lastBridgeEnvSignature = bridgeEnvSignature;
    state.lastContainerSessionPath = resolvedContainerPath;
    this.containerPreparationState.set(cacheKey, state);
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

  handleStreamEvent(event: any, context: StreamEventContext): StreamEventResult | null {
    if (!event || typeof event !== 'object') {
      return null;
    }

    const { sessionId, safeWrite, logAssistantMessage, appendAssistantOutput } = context;

    const ensureState = () => {
      let state = this.streamSessions.get(sessionId);
      if (!state) {
        state = { messageId: null, text: '', logged: false };
        this.streamSessions.set(sessionId, state);
      }
      return state;
    };

    const finalizeState = (state: { text: string; logged: boolean }) => {
      const trimmed = state.text.trim();
      if (!trimmed) {
        state.logged = false;
        state.text = '';
        return;
      }

      logAssistantMessage(trimmed);
      appendAssistantOutput(trimmed.endsWith('\n') ? trimmed : `${trimmed}\n`);
      safeWrite({
        type: 'message_added',
        message: {
          role: 'assistant',
          content: trimmed,
          timestamp: new Date(),
        },
      });
      state.logged = true;
      state.text = trimmed;
    };

    if (event.type === 'stream_event' && event.event && typeof event.event === 'object') {
      const inner = event.event as Record<string, any>;

      if (inner.type === 'message_start') {
        const state = ensureState();
        state.messageId = typeof inner.message?.id === 'string' ? inner.message.id : null;
        state.text = '';
        state.logged = false;
        return { handled: true, suppressDefault: true };
      }

      if (
        inner.type === 'content_block_delta' &&
        inner.delta &&
        inner.delta.type === 'text_delta' &&
        typeof inner.delta.text === 'string'
      ) {
        const state = ensureState();
        state.text += inner.delta.text;
        appendAssistantOutput(inner.delta.text);
        safeWrite({ type: 'output', data: inner.delta.text });
        return { handled: true, suppressDefault: true };
      }

      if (
        inner.type === 'content_block_delta' &&
        inner.delta &&
        inner.delta.type === 'input_json_delta'
      ) {
        return { handled: true, suppressDefault: true };
      }

      if (inner.type === 'message_delta' && inner.delta && typeof inner.delta === 'object') {
        return { handled: true, suppressDefault: true };
      }

      if (inner.type === 'message_stop') {
        const state = ensureState();
        finalizeState(state);
        return { handled: true, suppressDefault: true };
      }

      return { handled: true, suppressDefault: true };
    }

    if (event.type === 'assistant' && event.message?.content) {
      let state = this.streamSessions.get(sessionId);
      if (!state) {
        state = ensureState();
      }

      const messageId = typeof event.message?.id === 'string' ? event.message.id : null;
      if (state.messageId && messageId && state.messageId !== messageId) {
        this.streamSessions.delete(sessionId);
        return null;
      }

      let extractedText = '';
      if (Array.isArray(event.message.content)) {
        event.message.content = event.message.content.filter((item: any) => {
          if (item && item.type === 'text' && typeof item.text === 'string') {
            extractedText += item.text;
            return false;
          }
          return true;
        });
      }

      if (extractedText) {
        const normalizedExisting = state.text.trim();
        const normalizedIncoming = extractedText.trim();
        if (!normalizedExisting || normalizedExisting !== normalizedIncoming) {
          state.text = extractedText;
        }
      }

      if (!state.logged) {
        finalizeState(state);
      }

      if (!event.message.content || event.message.content.length === 0) {
        this.streamSessions.delete(sessionId);
        return { handled: true, suppressDefault: true };
      }

      this.streamSessions.delete(sessionId);
      return { handled: true, suppressDefault: false };
    }

    if (
      event.type === 'message_delta' &&
      event.delta &&
      typeof event.delta === 'object' &&
      event.delta.stop_reason === 'end_turn'
    ) {
      const state = this.streamSessions.get(sessionId);
      if (state && !state.logged) {
        finalizeState(state);
      }
      return { handled: true, suppressDefault: true };
    }

    if (event.type === 'message_stop') {
      const state = this.streamSessions.get(sessionId);
      if (state && !state.logged) {
        finalizeState(state);
      }
      this.streamSessions.delete(sessionId);
      return { handled: true, suppressDefault: true };
    }

    return null;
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
