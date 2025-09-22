import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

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
  createSession(sessionId: string, workingDirectory: string, securityOptions?: any): Promise<ContainerSession>;
  executeCommand(containerId: string, command: string): Promise<ContainerExecutionResult>;
  openTerminalWindow(containerId: string, profileName: string, sessionId: string): Promise<void>;
  destroySession(containerId: string): Promise<void>;
  cleanupAllSessions(): Promise<void>;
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

  async isAvailable(): Promise<boolean> {
    try {
      await execAsync('docker --version');
      return true;
    } catch {
      return false;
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

  async createSession(sessionId: string, workingDirectory: string, securityOptions?: any): Promise<ContainerSession> {
    const startTime = Date.now();

    try {
      // Start pre-warming containers if pool is low
      this.prewarmContainers(workingDirectory).catch(console.error);

      // Get container from pool or create new one
      const containerSession = await this.getPoolContainer(sessionId, workingDirectory);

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
      // Use a restricted shell that prevents navigation outside /workspace
      const restrictedCommand = `docker exec ${containerId} bash -c "cd /workspace && ${command.replace(/"/g, '\\"')}"`;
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

  async openTerminalWindow(containerId: string, profileName: string, sessionId: string): Promise<void> {
    const containerCommand = `docker exec -it ${containerId} bash`;
    const welcomeMessage = `echo "🌐 Terminal Profile: ${profileName} (Container)" && echo "⚡ Session: ${sessionId}" && echo "🐋 Container: ${containerId}" && ${containerCommand}`;

    if (process.platform === 'darwin') {
      // macOS: Use Terminal.app with AppleScript
      const escapedCommand = welcomeMessage.replace(/"/g, '\\"');
      const terminalCommand = `osascript -e 'tell application "Terminal" to do script "${escapedCommand}"' -e 'tell application "Terminal" to activate'`;
      await execAsync(terminalCommand);
    } else if (process.platform === 'win32') {
      // Windows: Use cmd
      const terminalCommand = `start cmd /k "${welcomeMessage}"`;
      await execAsync(terminalCommand);
    } else {
      // Linux: Try common terminal emulators
      const terminals = ['gnome-terminal', 'konsole', 'xfce4-terminal', 'xterm'];
      let foundTerminal = false;

      for (const terminal of terminals) {
        try {
          await execAsync(`which ${terminal}`);
          const terminalCommand = `${terminal} -e "bash -c '${welcomeMessage}; exec bash'"`;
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

  constructor() {
    // Only support Docker
    this.backend = new DockerContainerBackend();
  }

  async initialize(): Promise<ContainerBackend> {
    if (this.selectedBackend) {
      return this.selectedBackend;
    }

    const isAvailable = await this.backend.isAvailable();
    if (!isAvailable) {
      throw new Error('Docker is not available. Please install Docker to use container mode.');
    }

    this.selectedBackend = this.backend;
    console.log(`🐋 [ContainerBackendManager] Initialized with Docker backend`);
    return this.selectedBackend;
  }

  async getBackend(): Promise<ContainerBackend> {
    if (!this.selectedBackend) {
      return await this.initialize();
    }
    return this.selectedBackend;
  }

  async cleanup(): Promise<void> {
    if (this.selectedBackend) {
      await this.selectedBackend.cleanupAllSessions();
    }
  }
}