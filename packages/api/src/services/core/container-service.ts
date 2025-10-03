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
  openTerminalWindow(containerId: string, profileName: string, sessionId: string, securityOptions?: ContainerSecurityOptions): Promise<void>;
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
  private readonly sandboxBinDir = '/workspace/.aglit-sandbox/bin';
  private startPromise: Promise<void> | null = null;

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
      const dockerCommand = [
        'docker run -d',
        '--name', containerId,
        '-v', `${workingDirectory}:/workspace:rw`,
        '-v', `${homeDir}/.claude.json:/root/.claude.json:ro`,
        '-v', `${homeDir}/.anthropic:/root/.anthropic:ro`,
        '--tmpfs', '/tmp:rw,size=50m',
        '-w /workspace',
        '--cap-drop=ALL',
        'alpine:latest',
        'sh -c "apk add --no-cache bash nodejs npm curl > /dev/null 2>&1 && npm install -g @anthropic-ai/claude-cli > /dev/null 2>&1 && cd /workspace && exec tail -f /dev/null"'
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
   * Get a container from the pool or create a new one
   */
  private async getPoolContainer(sessionId: string, workingDirectory: string): Promise<ContainerSession> {
    // Try to get from pool first
    const availableContainers = Array.from(this.containerPool.values()).filter(c => !c.isActive);

    if (availableContainers.length > 0) {
      const container = availableContainers[0];
      container.sessionId = sessionId;
      container.isActive = true;

      this.assignedContainers.set(sessionId, container.containerId);
      this.containerPool.delete(container.containerId);

      console.log(`♻️ [DockerBackend] Reused pool container ${container.containerId} for session ${sessionId}`);

      // Start pre-warming replacement containers
      this.prewarmContainers(workingDirectory).catch(console.error);

      return container;
    }

    // Pool is empty, create new container immediately
    console.log(`🚀 [DockerBackend] Pool empty, creating new container for session ${sessionId}`);
    return await this.createNewContainer(sessionId, workingDirectory);
  }

  /**
   * Create a new container (fallback when pool is empty)
   */
  private async createNewContainer(sessionId: string, workingDirectory: string): Promise<ContainerSession> {
    const containerId = `terminal-${sessionId}-${Date.now()}`;

    const homeDir = require('os').homedir();
    const dockerCommand = [
      'docker run -d',
      '--name', containerId,
      '-v', `${workingDirectory}:/workspace:rw`,
      '-v', `${homeDir}/.claude.json:/root/.claude.json:ro`,
      '-v', `${homeDir}/.anthropic:/root/.anthropic:ro`,
      '--tmpfs', '/tmp:rw,size=50m',
      '-w /workspace',
      '--cap-drop=ALL',
      'alpine:latest',
      'sh -c "apk add --no-cache bash nodejs npm curl > /dev/null 2>&1 && npm install -g @anthropic-ai/claude-cli > /dev/null 2>&1 && cd /workspace && exec tail -f /dev/null"'
    ];

    await execAsync(dockerCommand.join(' '));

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
        await execAsync(`docker exec ${containerId} bash -c 'rm -rf ${this.sandboxBinDir}'`);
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
          .concat('bash')
      )
    );

    const commandList = commands.join('\n');
    const script = `
set -e
SANDBOX_DIR=${this.sandboxBinDir}
mkdir -p "$SANDBOX_DIR"
rm -f "$SANDBOX_DIR"/*
while read -r cmd; do
  [ -z "$cmd" ] && continue
  path=$(command -v "$cmd" 2>/dev/null)
  if [ -n "$path" ]; then
    ln -sf "$path" "$SANDBOX_DIR/$cmd"
  fi
done <<'EOF'
${commandList}
EOF
`; // newline intentionally left for readability

    try {
      await execAsync(`docker exec ${containerId} bash -lc ${JSON.stringify(script)}`);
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
      // Start pre-warming containers if pool is low
      this.prewarmContainers(workingDirectory).catch(console.error);

      // Get container from pool or create new one
      const containerSession = await this.getPoolContainer(sessionId, workingDirectory);

      await this.configureCommandAllowlist(containerSession.containerId, securityOptions);

      const duration = Date.now() - startTime;
      console.log(`⚡ [DockerBackend] Session created in ${duration}ms using container: ${containerSession.containerId}`);

      return containerSession;
    } catch (error) {
      console.error(`❌ [DockerBackend] Failed to create session: ${error}`);
      throw new Error(`Failed to create Docker container: ${error}`);
    }
  }

  async executeCommand(containerId: string, command: string): Promise<ContainerExecutionResult> {
    const startTime = Date.now();

    try {
      const escapedCommand = command.replace(/"/g, '\\"');
      const pathPrefix = this.restrictedContainers.has(containerId)
        ? `export PATH=${this.sandboxBinDir} && `
        : '';
      const restrictedCommand = `docker exec ${containerId} bash -c "cd /workspace && ${pathPrefix}${escapedCommand}"`;
      const result = await execAsync(restrictedCommand);
      const duration = Date.now() - startTime;

      return {
        output: result.stdout || '',
        error: result.stderr,
        exitCode: 0,
        duration
      };
    } catch (error: any) {
      const duration = Date.now() - startTime;
      return {
        output: '',
        error: error.message,
        exitCode: error.code || 1,
        duration
      };
    }
  }

  async openTerminalWindow(
    containerId: string,
    profileName: string,
    sessionId: string,
    securityOptions?: ContainerSecurityOptions
  ): Promise<void> {
    const restricted = this.isRestricted(securityOptions);
    const pathExport = restricted ? `export PATH=${this.sandboxBinDir}; ` : '';
    const innerCommand = `${pathExport}cd /workspace; ${pathExport}echo \"🌐 Terminal Profile: ${profileName} (Container)\"; ${pathExport}echo \"⚡ Session: ${sessionId}\"; ${pathExport}echo \"🐋 Container: ${containerId}\"; ${pathExport}exec bash`;
    const dockerExecCommand = `docker exec -it ${containerId} bash -lc ${JSON.stringify(innerCommand)}`;

    if (process.platform === 'darwin') {
      const escapedCommand = dockerExecCommand.replace(/"/g, '\\"');
      const terminalCommand = `osascript -e 'tell application "Terminal" to do script "${escapedCommand}"' -e 'tell application "Terminal" to activate'`;
      await execAsync(terminalCommand);
    } else if (process.platform === 'win32') {
      const terminalCommand = `start cmd /k "${dockerExecCommand}"`;
      await execAsync(terminalCommand);
    } else {
      const terminals = ['gnome-terminal', 'konsole', 'xfce4-terminal', 'xterm'];
      let foundTerminal = false;

      for (const terminal of terminals) {
        try {
          await execAsync(`which ${terminal}`);
          const terminalCommand = `${terminal} -e "${dockerExecCommand}"`;
          await execAsync(terminalCommand);
          foundTerminal = true;
          break;
        } catch {
          // Terminal not found, try next
        }
      }

      if (!foundTerminal) {
        throw new Error('No suitable terminal emulator found');
      }
    }

    console.log(`🐋 [DockerBackend] Opened terminal window for container: ${containerId}`);
  }

  async destroySession(containerId: string): Promise<void> {
    // Find session and mark as inactive
    const sessionId = Array.from(this.assignedContainers.entries())
      .find(([, cId]) => cId === containerId)?.[0];

    if (sessionId) {
      // Remove from assigned containers
      this.assignedContainers.delete(sessionId);

      // Schedule delayed cleanup
      this.scheduleContainerCleanup(containerId);
      console.log(`⏰ [DockerBackend] Scheduled cleanup for container ${containerId} in ${this.cleanupTimeout / 1000}s`);
    } else {
      // Immediate cleanup for unknown containers
      await this.immediateCleanup(containerId);
    }
  }

  /**
   * Schedule container cleanup with timeout
   */
  private scheduleContainerCleanup(containerId: string): void {
    // Clear existing timer if any
    const existingTimer = this.cleanupTimers.get(containerId);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }

    // Set new cleanup timer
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
      // Clear all cleanup timers
      for (const timer of this.cleanupTimers.values()) {
        clearTimeout(timer);
      }
      this.cleanupTimers.clear();

      // Stop and remove all terminal containers (including pool containers)
      const { stdout } = await execAsync('docker ps -a --filter "name=terminal-" --format "{{.Names}}"');
      const containerNames = stdout.trim().split('\n').filter(name => name);

      const cleanupPromises = containerNames.map(containerName => this.immediateCleanup(containerName));
      await Promise.all(cleanupPromises);

      // Clear all tracking maps
      this.containerPool.clear();
      this.assignedContainers.clear();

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
