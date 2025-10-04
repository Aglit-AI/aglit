import { exec } from 'child_process';
import { promisify } from 'util';

import { TerminalSecurityOptions } from './terminal-service';

const execAsync = promisify(exec);
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

type ContainerSecurityOptions = Partial<TerminalSecurityOptions>;

export interface ContainerSession {
  sessionId: string;
  containerId: string;
  workingDirectory: string;
  isActive: boolean;
  createdAt: Date;
}

export interface ContainerExecutionResult {
  output: string;
  error?: string;
  exitCode: number;
  duration: number;
}

export interface ContainerBackend {
  name: string;
  isAvailable(): Promise<boolean>;
  createSession(sessionId: string, workingDirectory: string, securityOptions?: ContainerSecurityOptions): Promise<ContainerSession>;
  executeCommand(containerId: string, command: string): Promise<ContainerExecutionResult>;
  openTerminalWindow(containerId: string, profileName: string, sessionId: string, securityOptions?: ContainerSecurityOptions, autoRunCommand?: string): Promise<void>;
  destroySession(containerId: string): Promise<void>;
  cleanupAllSessions(): Promise<void>;
  start?(): Promise<void>;
}

/**
 * Docker backend implementation
 * Provides container isolation using Docker
 */
export class DockerContainerBackend implements ContainerBackend {
  name = 'docker';
  private containerPool: Map<string, ContainerSession> = new Map(); // Available containers
  private assignedContainers: Map<string, string> = new Map(); // sessionId -> containerId
  private poolSize = 3; // Number of pre-warmed containers
  private cleanupTimeout = 300000; // 5 minutes
  private cleanupTimers: Map<string, NodeJS.Timeout> = new Map();
  private restrictedContainers: Set<string> = new Set();
  // Sandbox directory inside container (mounted from ~/.aglit-ai/container-sandboxes)
  private readonly sandboxBinDir = '/root/.aglit-sandbox/bin';
  private startPromise: Promise<void> | null = null;

  private getSandboxHostPath(): string {
    const os = require('os');
    const path = require('path');
    return path.join(os.homedir(), '.aglit-ai', 'container-sandboxes');
  }

  async isAvailable(): Promise<boolean> {
    try {
      await execAsync('docker info --format "{{json .}}"');
      return true;
    } catch {
      return false;
    }
  }

  private async performStart(): Promise<void> {
    const platform = process.platform;
    try {
      if (platform === 'darwin') {
        console.log('🐋 [DockerBackend] Attempting to launch Docker Desktop…');
        await execAsync('open -a Docker');
      } else if (platform === 'win32') {
        console.log('🐋 [DockerBackend] Attempting to launch Docker Desktop on Windows…');
        const commands = [
          'powershell -Command "Start-Process -FilePath \'Docker Desktop\'"',
          'powershell -Command "Start-Process -FilePath \'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe\'"'
        ];
        let started = false;
        for (const command of commands) {
          try {
            await execAsync(command);
            started = true;
            break;
          } catch {
            // Try the next command path
          }
        }
        if (!started) {
          console.warn('⚠️ [DockerBackend] Unable to auto-start Docker Desktop on Windows.');
        }
      } else {
        console.log('🐋 [DockerBackend] Attempting to start docker service…');
        const commands = ['systemctl start docker', 'service docker start'];
        let started = false;
        for (const command of commands) {
          try {
            await execAsync(command);
            started = true;
            break;
          } catch {
            // Try next service start command
          }
        }
        if (!started) {
          console.warn('⚠️ [DockerBackend] Unable to auto-start docker service—manual start may be required.');
        }
      }
    } catch (error) {
      console.warn('⚠️ [DockerBackend] Failed to initiate Docker startup:', error);
    }
  }

  async start(): Promise<void> {
    if (this.startPromise) {
      await this.startPromise;
      return;
    }

    this.startPromise = this.performStart();
    try {
      await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  /**
   * Pre-warm containers for the pool
   */
  private async prewarmContainers(workingDirectory: string): Promise<void> {
    const currentPoolSize = this.containerPool.size;
    const containersToCreate = Math.max(0, this.poolSize - currentPoolSize);

    if (containersToCreate === 0) return;

    console.log(`🔥 [DockerBackend] Pre-warming ${containersToCreate} containers for pool`);

    const createPromises = [];
    for (let i = 0; i < containersToCreate; i++) {
      createPromises.push(this.createPoolContainer(workingDirectory));
    }

    await Promise.all(createPromises);
    console.log(`✅ [DockerBackend] Pool now has ${this.containerPool.size} ready containers`);
  }

  /**
   * Create a single container for the pool
   */
  private async createPoolContainer(workingDirectory: string): Promise<void> {
    const poolId = `pool-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;
    const containerId = `terminal-pool-${poolId}`;

    try {
      const homeDir = require('os').homedir();
      const path = require('path');

      // Import PathManager to get Node.js and CLI paths
      const { PathManager } = require('@aglit-ai/types');
      const nodeExecutable = PathManager.getNodeExecutablePath();
      const claudeCliPath = PathManager.getClaudeCliPath();
      const codexCliPath = PathManager.getCodexCliPath();

      // Get directories containing the executables
      const nodeDir = path.dirname(nodeExecutable);
      const claudeCliDir = path.dirname(claudeCliPath);
      const codexCliDir = path.dirname(codexCliPath);

      const dockerCommand = [
        'docker run -d',
        '--name', containerId,
        '-v', `${workingDirectory}:/workspace:rw`,
        '-v', `${homeDir}/.claude.json:/root/.claude.json:rw`,
        '-v', `${homeDir}/.anthropic:/root/.anthropic:rw`,
        '-v', `${homeDir}/.config/codex:/root/.config/codex:rw`,
        '-v', `${claudeCliDir}:/usr/local/claude-cli:ro`,
        '-v', `${codexCliDir}:/usr/local/codex-cli:ro`,
        '--tmpfs', '/tmp:rw,size=50m',
        '-w /workspace',
        'alpine:latest',
        'sh -c "apk add --no-cache bash coreutils findutils grep util-linux file nodejs npm >/dev/null 2>&1 && exec tail -f /dev/null"'
      ];

      await execAsync(dockerCommand.join(' '));

      const containerSession: ContainerSession = {
        sessionId: '', // Will be assigned when used
        containerId,
        workingDirectory,
        isActive: false,
        createdAt: new Date()
      };

      this.containerPool.set(containerId, containerSession);
      console.log(`🐋 [DockerBackend] Created pool container: ${containerId}`);
    } catch (error) {
      console.error(`❌ [DockerBackend] Failed to create pool container: ${error}`);
    }
  }

  /**
   * Check if a container is actually running
   */
  private async isContainerRunning(containerId: string): Promise<boolean> {
    try {
      const { stdout } = await execAsync(`docker inspect -f '{{.State.Running}}' ${containerId}`);
      return stdout.trim() === 'true';
    } catch {
      return false;
    }
  }

  /**
   * Get a container from the pool or create a new one
   */
  private async getPoolContainer(sessionId: string, workingDirectory: string): Promise<ContainerSession> {
    // Try to get from pool first, but verify containers are actually running
    const availableContainers = Array.from(this.containerPool.values()).filter(c => !c.isActive);

    for (const container of availableContainers) {
      // Verify container is actually running before using it
      const isRunning = await this.isContainerRunning(container.containerId);

      if (!isRunning) {
        console.warn(`⚠️ [DockerBackend] Pool container ${container.containerId} is not running, removing from pool`);
        this.containerPool.delete(container.containerId);
        // Try to clean up the dead container
        this.immediateCleanup(container.containerId).catch(console.error);
        continue;
      }

      // Container is healthy, use it
      container.sessionId = sessionId;
      container.isActive = true;

      this.assignedContainers.set(sessionId, container.containerId);
      this.containerPool.delete(container.containerId);

      console.log(`♻️ [DockerBackend] Reused pool container ${container.containerId} for session ${sessionId}`);

      // Start pre-warming replacement containers
      this.prewarmContainers(workingDirectory).catch(console.error);

      return container;
    }

    // Pool is empty or all containers were dead, create new container immediately
    console.log(`🚀 [DockerBackend] Pool empty or unhealthy, creating new container for session ${sessionId}`);
    return await this.createNewContainer(sessionId, workingDirectory);
  }

  /**
   * Create a new container (fallback when pool is empty)
   */
  private async createNewContainer(sessionId: string, workingDirectory: string): Promise<ContainerSession> {
    const containerId = `terminal-${sessionId}-${Date.now()}`;

    const homeDir = require('os').homedir();
    const path = require('path');

    // Import PathManager to get Node.js and CLI paths
    const { PathManager } = require('@aglit-ai/types');
    const nodeExecutable = PathManager.getNodeExecutablePath();
    const claudeCliPath = PathManager.getClaudeCliPath();
    const codexCliPath = PathManager.getCodexCliPath();

    // Get directories containing the executables
    const nodeDir = path.dirname(nodeExecutable);
    const claudeCliDir = path.dirname(claudeCliPath);
    const codexCliDir = path.dirname(codexCliPath);
    const claudeCliBasename = path.basename(claudeCliPath);
    const codexCliBasename = path.basename(codexCliPath);

    const resolveApiUrlForContainer = () => {
      const rawUrl = process.env.AGLIT_API_URL || 'http://localhost:49117';
      try {
        const parsed = new URL(rawUrl);
        if (['localhost', '127.0.0.1', '0.0.0.0'].includes(parsed.hostname)) {
          parsed.hostname = 'host.docker.internal';
          return parsed.toString();
        }
        return rawUrl;
      } catch {
        return rawUrl;
      }
    };

    const resolvedApiUrl = resolveApiUrlForContainer();

    const dockerCommand = [
      'docker run -d',
      '--name', containerId,
      '--add-host', 'host.docker.internal:host-gateway',
      '-e', `AGLIT_API_URL=${resolvedApiUrl}`,
      '-v', `${workingDirectory}:/workspace:rw`,
      '-v', `${homeDir}/.claude.json:/root/.claude.json:rw`,
      '-v', `${homeDir}/.anthropic:/root/.anthropic:rw`,
      '-v', `${homeDir}/.config/codex:/root/.config/codex:rw`,
      '-v', `${claudeCliDir}:/usr/local/claude-cli:ro`,
      '-v', `${codexCliDir}:/usr/local/codex-cli:ro`,
      '--tmpfs', '/tmp:rw,size=50m',
      '-w /workspace',
      'alpine:latest',
      'sh -c "apk add --no-cache bash coreutils findutils grep util-linux file nodejs npm >/dev/null 2>&1 && exec tail -f /dev/null"'
    ];

    await execAsync(dockerCommand.join(' '));

    const symlinkCommands = [
      `[ -f /usr/local/claude-cli/${claudeCliBasename} ] && ln -sf /usr/local/claude-cli/${claudeCliBasename} /usr/local/bin/claude`,
      `[ -f /usr/local/codex-cli/${codexCliBasename} ] && ln -sf /usr/local/codex-cli/${codexCliBasename} /usr/local/bin/codex`
    ].join(' && ');

    try {
      await execAsync(`docker exec ${containerId} /bin/sh -lc ${JSON.stringify(symlinkCommands)}`);
      console.log(`🔗 [DockerBackend] Created CLI symlinks inside container ${containerId}`);
    } catch (error) {
      console.warn(`⚠️ [DockerBackend] Failed to create CLI symlinks for ${containerId}:`, error);
    }

    const containerSession: ContainerSession = {
      sessionId,
      containerId,
      workingDirectory,
      isActive: true,
      createdAt: new Date()
    };

    this.assignedContainers.set(sessionId, containerId);
    console.log(`🐋 [DockerBackend] Created new container: ${containerId}`);

    return containerSession;
  }

  private isRestricted(securityOptions?: ContainerSecurityOptions): boolean {
    if (!securityOptions?.allowedCommands || securityOptions.allowedCommands.length === 0) {
      return false;
    }
    return !securityOptions.allowedCommands.includes('*');
  }

  private async configureCommandAllowlist(
    containerId: string,
    securityOptions?: ContainerSecurityOptions
  ): Promise<void> {
    const restricted = this.isRestricted(securityOptions);

    if (!restricted) {
      // Remove sandbox directory to restore default PATH behaviour
      try {
        await execAsync(`docker exec ${containerId} /bin/sh -c 'rm -rf ${this.sandboxBinDir}'`);
      } catch (error) {
        console.warn(`⚠️ [DockerBackend] Failed to reset sandbox PATH for ${containerId}: ${error}`);
      }
      this.restrictedContainers.delete(containerId);
      return;
    }

    const commands = Array.from(
      new Set(
        (securityOptions?.allowedCommands || [])
          .map(cmd => cmd.trim())
          .filter(Boolean)
          .concat('bash', 'node', 'npm', 'claude', 'codex', 'aglit')  // Ensure core CLI entrypoints are always available
      )
    );

    const commandList = commands.join(' ');
    // Build script - use single quotes to preserve shell variables like $cmd and $path
    // We need to escape single quotes in the path if any exist
    const safeSandboxPath = this.sandboxBinDir.replace(/'/g, "'\\''");
    const script = `mkdir -p '${safeSandboxPath}' && rm -f '${safeSandboxPath}'/* && for cmd in ${commandList}; do path=$(command -v "$cmd" 2>/dev/null) || continue; ln -sf "$path" '${safeSandboxPath}'/"$cmd"; done && chmod -R 755 '${safeSandboxPath}'`;

    try {
      // Use single quotes for the script to prevent host shell from expanding variables
      await execAsync(`docker exec ${containerId} /bin/sh -c '${script.replace(/'/g, "'\\''")}'`);
      this.restrictedContainers.add(containerId);
      console.log(`🛡️ [DockerBackend] Applied command allowlist to ${containerId}: ${commands.join(', ')}`);
    } catch (error) {
      console.error(`❌ [DockerBackend] Failed to configure command allowlist for ${containerId}: ${error}`);
      throw new Error('Failed to configure container command allowlist');
    }
  }

  async createSession(sessionId: string, workingDirectory: string, securityOptions?: ContainerSecurityOptions): Promise<ContainerSession> {
    const startTime = Date.now();

    try {
      // Start pre-warming containers; don't await to keep creation fast
      this.prewarmContainers(workingDirectory).catch(console.error);

      // Get container from pool or create a new one immediately
      const containerSession = await this.getPoolContainer(sessionId, workingDirectory);

      // Apply allowlist if needed (noop for unrestricted sessions)
      await this.configureCommandAllowlist(containerSession.containerId, securityOptions);

      const duration = Date.now() - startTime;
      console.log(`⚡ [DockerBackend] Session created in ${duration}ms using container: ${containerSession.containerId}`);

      return containerSession;
    } catch (error) {
      console.error(`❌ [DockerBackend] Failed to create session: ${error}`);
      throw new Error(`Failed to create Docker container: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async executeCommand(containerId: string, command: string): Promise<ContainerExecutionResult> {
    const startTime = Date.now();

    try {
      const pathExport = this.restrictedContainers.has(containerId)
        ? `export PATH=${this.sandboxBinDir}`
        : '';
      const shellSteps = [pathExport, 'cd /workspace', command].filter(Boolean).join(' && ');
      const execCommand = `docker exec ${containerId} /bin/sh -lc ${JSON.stringify(shellSteps)}`;

      const result = await execAsync(execCommand);
      const duration = Date.now() - startTime;

      return {
        output: result.stdout || '',
        error: result.stderr,
        exitCode: 0,
        duration
      };
    } catch (error: any) {
      const duration = Date.now() - startTime;
      const stderr = error?.stderr || error?.message || String(error);
      const code = typeof error?.code === 'number' ? error.code : 1;

      return {
        output: error?.stdout || '',
        error: stderr,
        exitCode: code,
        duration
      };
    }
  }

  async openTerminalWindow(
    containerId: string,
    profileName: string,
    sessionId: string,
    securityOptions?: ContainerSecurityOptions,
    autoRunCommand?: string
  ): Promise<void> {
    // Ensure allowlist is applied before opening interactive shell
    await this.configureCommandAllowlist(containerId, securityOptions);

    const pathExport = this.restrictedContainers.has(containerId)
      ? `export PATH=${this.sandboxBinDir}`
      : '';

    // If autoRunCommand is provided, translate host paths to container paths
    let shellCommand = autoRunCommand || 'exec bash';
    if (autoRunCommand) {
      const path = require('path');
      const { PathManager } = require('@aglit-ai/types');

      // Get host paths
      const nodeExecutable = PathManager.getNodeExecutablePath();
      const claudeCliPath = PathManager.getClaudeCliPath();
      const codexCliPath = PathManager.getCodexCliPath();

      // Get basenames
      const claudeCliBasename = path.basename(claudeCliPath);
      const codexCliBasename = path.basename(codexCliPath);

      // Replace host paths with container paths
      // Node.js is installed in the container, so use 'node' from PATH
      // Claude CLI and Codex CLI are mounted at /usr/local/{cli-name}/
      shellCommand = autoRunCommand
        .replace(nodeExecutable, 'node')
        .replace(claudeCliPath, `/usr/local/claude-cli/${claudeCliBasename}`)
        .replace(codexCliPath, `/usr/local/codex-cli/${codexCliBasename}`);

      console.log(`🔄 [DockerBackend] Translated command for container:`);
      console.log(`   Host: ${autoRunCommand}`);
      console.log(`   Container: ${shellCommand}`);
    }

    const innerParts = [pathExport, 'cd /workspace', shellCommand].filter(Boolean);
    const innerCommand = innerParts.join(' && ');
    const attachCommand = `docker exec -it ${containerId} /bin/sh -lc ${JSON.stringify(innerCommand)}`;

    const banner = [
      `echo "🌐 Terminal Profile: ${profileName} (Container)"`,
      `echo "⚡ Session: ${sessionId}"`,
      `echo "🐋 Container: ${containerId}"`
    ].join(' && ');

    const hostCommand = `${banner} && ${attachCommand}`;

    if (process.platform === 'darwin') {
      const terminalCommand = `osascript -e 'tell application "Terminal" to do script ${JSON.stringify(hostCommand)}' -e 'tell application "Terminal" to activate'`;
      await execAsync(terminalCommand);
    } else if (process.platform === 'win32') {
      const terminalCommand = `start cmd /k "${hostCommand.replace(/"/g, '""')}"`;
      await execAsync(terminalCommand);
    } else {
      const terminals = ['gnome-terminal', 'konsole', 'xfce4-terminal', 'xterm'];
      let launched = false;

      for (const terminal of terminals) {
        try {
          await execAsync(`which ${terminal}`);
          const terminalCommand = `${terminal} -e bash -lc ${JSON.stringify(`${hostCommand}; exec bash`)}`;
          await execAsync(terminalCommand);
          launched = true;
          break;
        } catch {
          // Try the next available terminal
        }
      }

      if (!launched) {
        throw new Error('No suitable terminal emulator found');
      }
    }

    console.log(`🐋 [DockerBackend] Opened terminal window for container: ${containerId}`);
  }

  async destroySession(containerId: string): Promise<void> {
    // Find session mapping for reference
    const sessionEntry = Array.from(this.assignedContainers.entries()).find(([, id]) => id === containerId);

    if (sessionEntry) {
      const [sessionId] = sessionEntry;
      this.assignedContainers.delete(sessionId);
      this.restrictedContainers.delete(containerId);

      this.scheduleContainerCleanup(containerId);
      console.log(`⏰ [DockerBackend] Scheduled cleanup for container ${containerId} in ${this.cleanupTimeout / 1000}s`);
    } else {
      await this.immediateCleanup(containerId);
    }
  }

  /**
   * Schedule container cleanup with timeout
   */
  private scheduleContainerCleanup(containerId: string): void {
    const existingTimer = this.cleanupTimers.get(containerId);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }

    const timer = setTimeout(async () => {
      await this.immediateCleanup(containerId);
      this.cleanupTimers.delete(containerId);
    }, this.cleanupTimeout);

    this.cleanupTimers.set(containerId, timer);
  }

  /**
   * Immediately cleanup a container
   */
  private async immediateCleanup(containerId: string): Promise<void> {
    try {
      await execAsync(`docker stop ${containerId}`);
      await execAsync(`docker rm ${containerId}`);
      this.restrictedContainers.delete(containerId);
      console.log(`🗑️ [DockerBackend] Destroyed container: ${containerId}`);
    } catch (error) {
      console.warn(`⚠️ [DockerBackend] Failed to cleanup container ${containerId}:`, error);
    }
  }

  async cleanupAllSessions(): Promise<void> {
    try {
      for (const timer of this.cleanupTimers.values()) {
        clearTimeout(timer);
      }
      this.cleanupTimers.clear();

      const { stdout } = await execAsync('docker ps -a --filter "name=terminal-" --format "{{.Names}}"');
      const containerNames = stdout.trim().split('\n').filter(Boolean);

      await Promise.all(containerNames.map(name => this.immediateCleanup(name)));

      this.containerPool.clear();
      this.assignedContainers.clear();
      this.restrictedContainers.clear();

      console.log(`🐋 [DockerBackend] Cleaned up ${containerNames.length} containers and cleared pool`);
    } catch (error) {
      console.warn(`⚠️ [DockerBackend] Failed to cleanup all sessions:`, error);
    }
  }
}

/**
 * Container backend manager that only supports Docker
 */
export class ContainerBackendManager {
  private backend: ContainerBackend;
  private selectedBackend: ContainerBackend | null = null;
  private availabilityPromise: Promise<ContainerBackend> | null = null;

  constructor() {
    this.backend = new DockerContainerBackend();
  }

  private async tryEnsureBackend(): Promise<ContainerBackend> {
    const backend = this.backend;

    if (await backend.isAvailable()) {
      this.selectedBackend = backend;
      console.log('🐋 [ContainerBackendManager] Docker backend is available.');
      return backend;
    }

    if (backend.start) {
      await backend.start();
    }

    const timeoutMs = 60000;
    const pollInterval = 3000;
    const start = Date.now();

    while (Date.now() - start < timeoutMs) {
      if (await backend.isAvailable()) {
        this.selectedBackend = backend;
        console.log('🐋 [ContainerBackendManager] Docker backend became available.');
        return backend;
      }
      console.log('🐋 [ContainerBackendManager] Waiting for Docker daemon to start…');
      await sleep(pollInterval);
    }

    throw new Error('Docker daemon is not running. Please start Docker Desktop and try again.');
  }

  async getBackend(): Promise<ContainerBackend> {
    if (this.selectedBackend) {
      if (await this.selectedBackend.isAvailable()) {
        return this.selectedBackend;
      }
      this.selectedBackend = null;
    }

    if (!this.availabilityPromise) {
      this.availabilityPromise = this.tryEnsureBackend().finally(() => {
        this.availabilityPromise = null;
      });
    }

    return this.availabilityPromise;
  }

  async cleanup(): Promise<void> {
    if (this.selectedBackend) {
      await this.selectedBackend.cleanupAllSessions();
    }
  }
}
