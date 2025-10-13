import { exec } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { singleton } from 'tsyringe';

import { resolveSharedCliPaths } from './container-paths';
import { TerminalSecurityOptions } from './terminal-service';

const execAsync = promisify(exec);
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

type ContainerSecurityOptions = Partial<TerminalSecurityOptions>;

export type ContainerRuntime = 'podman' | 'docker';

// Bump this version whenever the container mount/config layout changes so pooled
// containers are recycled automatically.
const TERMINAL_CONTAINER_CONFIG_VERSION = '2025-01-10-aglit-writable-cli';

export interface ContainerSession {
  sessionId: string;
  containerId: string;
  workingDirectory: string;
  isActive: boolean;
  createdAt: Date;
  runtime: ContainerRuntime;
  configVersion?: string;
}

export interface ContainerExecutionResult {
  output: string;
  error?: string;
  exitCode: number;
  duration: number;
}

export interface ContainerBackend {
  name: ContainerRuntime;
  isAvailable(): Promise<boolean>;
  configurePooling?(config: ContainerPoolingConfig): void;
  createSession(
    sessionId: string,
    workingDirectory: string,
    securityOptions?: ContainerSecurityOptions,
    profileId?: string,
    profileVersion?: number
  ): Promise<ContainerSession>;
  executeCommand(containerId: string, command: string): Promise<ContainerExecutionResult>;
  openTerminalWindow(
    containerId: string,
    profileName: string,
    sessionId: string,
    securityOptions?: ContainerSecurityOptions,
    autoRunCommand?: string
  ): Promise<void>;
  destroySession(containerId: string): Promise<void>;
  cleanupAllSessions(): Promise<void>;
  primeContainers(workingDirectory: string): Promise<void>;
  start?(): Promise<void>;
}

export interface ContainerPoolingConfig {
  enabled: boolean;
  globalPoolSize: number;
  maxGlobalWarmContainers: number;
  idleTtlMs: number;
  memoryLimitMb: number;
  cpuLimit: number;
}

/**
 * Podman backend implementation
 * Provides container isolation using Podman
 */
export class PodmanContainerBackend implements ContainerBackend {
  public readonly name: ContainerRuntime = 'podman';
  private containerPool: Map<string, ContainerSession> = new Map(); // Available containers
  private assignedContainers: Map<string, string> = new Map(); // sessionId -> containerId
  private poolSize = 0;
  private cleanupTimeout = 300000; // 5 minutes
  private retentionLimit = 5; // Maximum number of inactive containers to keep around
  private cleanupTimers: Map<string, NodeJS.Timeout> = new Map();
  private restrictedContainers: Set<string> = new Set();
  private destroyingContainers: Set<string> = new Set();
  // Sandbox directory inside container (mounted from ~/.aglit-ai/container-sandboxes)
  private readonly sandboxBinDir = '/root/.aglit-sandbox/bin';
  private startPromise: Promise<void> | null = null;
  private readonly codexHomeDir = path.join(os.homedir(), '.codex');
  private readonly customImage = 'aglit-alpine:latest';
  private containerMemoryLimitMb = 256;
  private containerCpuLimit = 0.5;

  private getSessionsRoot(): string {
    const { userDataDir } = resolveSharedCliPaths();
    const sessionsRoot = path.join(userDataDir, 'sessions');
    try {
      fs.mkdirSync(sessionsRoot, { recursive: true });
    } catch {
      // ignore mkdir errors (directory may already exist)
    }
    return sessionsRoot;
  }

  /**
   * Generate pool key for profile-specific container pools
   */
  private generatePoolKey(profileId: string, version: number): string {
    return `${profileId}-v${version}`;
  }

  private ensureCodexHome(): void {
    try {
      fs.mkdirSync(this.codexHomeDir, { recursive: true });
    } catch {
      // ignore errors ensuring codex dir
    }
  }

  private async ensureCustomImage(): Promise<void> {
    try {
      // Check if image already exists
      await execAsync(`podman image exists ${this.customImage}`);
      return; // Image exists, nothing to do
    } catch {
      // Image doesn't exist, build it
      console.log(`🏗️  [PodmanBackend] Building custom image ${this.customImage}...`);
      const buildStart = Date.now();

      // Build image using inline Dockerfile
      const buildCmd = `printf 'FROM alpine:latest\\nRUN apk add --no-cache bash coreutils findutils grep util-linux file nodejs npm\\nCMD ["tail", "-f", "/dev/null"]' | podman build -t ${this.customImage} -`;
      await execAsync(buildCmd);
      console.log(`✅ [PodmanBackend] Built custom image in ${Date.now() - buildStart}ms`);
    }
  }

  private getSandboxHostPath(): string {
    return path.join(os.homedir(), '.aglit-ai', 'container-sandboxes');
  }

  private async waitForBinaries(containerId: string, binaries: string[]): Promise<void> {
    const maxAttempts = 60;
    const delayMs = 1000;
    const missing = new Set(binaries);

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      for (const bin of Array.from(missing)) {
        try {
          await execAsync(
            `podman exec ${containerId} /bin/sh -lc 'command -v ${bin} >/dev/null 2>&1'`
          );
          missing.delete(bin);
        } catch {
          // Keep in missing set and retry.
        }
      }

      if (missing.size === 0) {
        return;
      }

      await sleep(delayMs);
    }

    console.warn(
      `⚠️ [PodmanBackend] Timed out waiting for binaries in ${containerId}: ${Array.from(missing).join(', ')}`
    );
  }

  private async ensureSandboxSymlink(containerId: string, bin: string): Promise<void> {
    const attempts = 20;
    const delayMs = 500;
    const fallbackPaths = ['/usr/local/bin', '/usr/bin', '/bin'].map(dir => `${dir}/${bin}`);

    let lastError: unknown = null;
    let lastCandidates: string[] = [];

    for (let attempt = 1; attempt <= attempts; attempt++) {
      const candidatePaths = new Set<string>();

      try {
        const { stdout } = await execAsync(
          `podman exec ${containerId} /bin/sh -lc ${JSON.stringify(`command -v ${bin} 2>/dev/null || true`)}`
        );
        const resolved = stdout.trim();
        if (resolved) {
          candidatePaths.add(resolved);
        }
      } catch {
        // ignore lookup errors, will fall back to default paths
      }

      fallbackPaths.forEach(pathCandidate => candidatePaths.add(pathCandidate));
      lastCandidates = Array.from(candidatePaths);

      for (const candidate of candidatePaths) {
        // Use a single-line script to avoid newline escaping issues when passing through JSON.stringify.
        const script =
          `if [ -x "${candidate}" ]; then ` +
          `mkdir -p "${this.sandboxBinDir}" && ` +
          `ln -sf "${candidate}" "${this.sandboxBinDir}/${bin}" && ` +
          `exit 0; ` +
          `fi; ` +
          `exit 1`;

        try {
          await execAsync(`podman exec ${containerId} /bin/sh -lc ${JSON.stringify(script)}`);
          await execAsync(
            `podman exec ${containerId} /bin/sh -lc ${JSON.stringify(`test -x "${this.sandboxBinDir}/${bin}"`)}`
          );
          return;
        } catch (error) {
          lastError = error;
          // Try next candidate path
        }
      }

      await sleep(delayMs);
    }

    if (lastError) {
      console.warn(
        `⚠️ [PodmanBackend] Failed to create ${bin} symlink in ${containerId} after ${attempts * delayMs}ms. ` +
          `Candidates: ${lastCandidates.join(', ') || 'none'}. ` +
          `Last error: ${lastError instanceof Error ? lastError.message : String(lastError)}`
      );
    }

    throw new Error(`Timed out creating ${bin} symlink inside container sandbox`);
  }

  /**
   * Remove an existing container if it is already present.
   * This prevents podman name conflicts when retrying failed starts.
   */
  private async removeExistingContainer(containerId: string): Promise<void> {
    try {
      await execAsync(`podman rm -f ${containerId}`);
      console.log(`♻️ [PodmanBackend] Removed stale container ${containerId} before recreation`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (
        !message.includes('no such container') &&
        !message.includes('No such container') &&
        !message.includes('exist')
      ) {
        console.warn(
          `⚠️ [PodmanBackend] Failed to remove existing container ${containerId}:`,
          error
        );
      }
    }
  }

  async isAvailable(): Promise<boolean> {
    try {
      await execAsync('podman info --format "{{json .}}"');
      return true;
    } catch {
      return false;
    }
  }

  private async performStart(): Promise<void> {
    const platform = process.platform;
    try {
      if (platform === 'darwin' || platform === 'win32') {
        console.log('🫙 [PodmanBackend] Ensuring Podman machine is running…');
        const commands = ['podman machine start'];

        let started = false;
        for (const command of commands) {
          try {
            await execAsync(command);
            started = true;
            break;
          } catch {
            // Try next fallback command
          }
        }

        if (!started) {
          console.warn(
            '⚠️ [PodmanBackend] Unable to auto-start Podman machine—run `podman machine start` manually.'
          );
        }
      } else {
        console.log('🫙 [PodmanBackend] Ensuring Podman socket is active…');
        const commands = [
          'systemctl --user start podman.socket',
          'systemctl start podman',
          'service podman start',
        ];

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
          console.warn(
            '⚠️ [PodmanBackend] Unable to auto-start Podman service—manual start may be required.'
          );
        }
      }

      // Ensure custom image exists
      await this.ensureCustomImage();
    } catch (error) {
      console.warn('⚠️ [PodmanBackend] Failed to initiate Podman startup:', error);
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

  configurePooling(config: ContainerPoolingConfig): void {
    this.containerMemoryLimitMb = Math.max(64, config.memoryLimitMb);
    this.containerCpuLimit = Math.max(0.1, config.cpuLimit);

    if (!config.enabled) {
      this.poolSize = 0;
      return;
    }

    this.poolSize = Math.max(0, Math.min(config.globalPoolSize, config.maxGlobalWarmContainers));
    this.cleanupTimeout = Math.max(60_000, config.idleTtlMs);
    this.retentionLimit = Math.max(this.retentionLimit, this.poolSize);
  }

  /**
   * Prime containers for the pool
   */
  public async primeContainers(workingDirectory: string): Promise<void> {
    // Ensure backend is started and custom image is built
    await this.start();

    const currentPoolSize = this.containerPool.size;
    const containersToCreate = Math.max(0, this.poolSize - currentPoolSize);

    if (containersToCreate === 0) return;

    console.log(`🔥 [PodmanBackend] Priming ${containersToCreate} containers for pool`);

    const createPromises = [];
    for (let i = 0; i < containersToCreate; i++) {
      createPromises.push(this.createPoolContainer(workingDirectory));
    }

    await Promise.all(createPromises);
    console.log(`✅ [PodmanBackend] Pool now has ${this.containerPool.size} ready containers`);
  }

  /**
   * Create a single container for the pool
   */
  private async createPoolContainer(workingDirectory: string): Promise<void> {
    const poolId = `pool-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;
    const containerId = `terminal-pool-${poolId}`;

    try {
      await this.removeExistingContainer(containerId);

      const shared = resolveSharedCliPaths();
      const {
        homeDir,
        codexHomeDir,
        codexConfigDir,
        claudeCliDir,
        codexCliDir,
        codexVendorDir,
        claudeConfigPath,
        anthropicDir,
        claudeCliPath,
        codexCliPath,
        userDataDir,
      } = shared;

      if (!fs.existsSync(claudeCliPath)) {
        throw new Error(`Claude CLI not found at ${claudeCliPath}`);
      }
      if (!fs.existsSync(codexCliPath)) {
        throw new Error(`Codex CLI not found at ${codexCliPath}`);
      }
      if (!fs.existsSync(claudeCliDir)) {
        throw new Error(`Claude CLI directory not found at ${claudeCliDir}`);
      }
      if (!fs.existsSync(codexCliDir)) {
        throw new Error(`Codex CLI directory not found at ${codexCliDir}`);
      }

      if (!fs.existsSync(claudeCliPath)) {
        throw new Error(`Claude CLI not found at ${claudeCliPath}`);
      }
      if (!fs.existsSync(codexCliPath)) {
        throw new Error(`Codex CLI not found at ${codexCliPath}`);
      }
      if (!fs.existsSync(claudeCliDir)) {
        throw new Error(`Claude CLI directory not found at ${claudeCliDir}`);
      }
      if (!fs.existsSync(codexCliDir)) {
        throw new Error(`Codex CLI directory not found at ${codexCliDir}`);
      }

      this.ensureCodexHome();

      const claudeCliBasename = path.basename(claudeCliPath);
      const codexCliBasename = path.basename(codexCliPath);

      const sessionsRoot = this.getSessionsRoot();

      // Pool containers should have minimal mounts for security
      const podmanCommand = [
        'podman run -d',
        '--name',
        containerId,
        '--memory',
        `${this.containerMemoryLimitMb}m`,
        '--cpus',
        `${this.containerCpuLimit}`,
        '-v',
        `${anthropicDir}:/root/.anthropic:rw`,
        // Don't mount Codex config dirs - containers should have isolated Codex configs
        // The MCP bridge writes container-specific config via writeCodexConfigToContainer
        // '-v', `${codexHomeDir}:/root/.codex:rw`,
        // '-v', `${codexConfigDir}:/root/.config/codex:rw`,
        '-v',
        `${claudeCliDir}:/usr/local/claude-cli:rw`,
        '-v',
        `${codexCliDir}:/usr/local/codex-cli:rw`,
        '-v',
        `${sessionsRoot}:/root/.aglit-ai/sessions:rw`,
        '--tmpfs',
        '/tmp:rw,size=50m',
        '-w /root',
        this.customImage,
      ];

      if (codexVendorDir && fs.existsSync(codexVendorDir)) {
        const tmpfsIndex = podmanCommand.indexOf('--tmpfs');
        const vendorMount = `${codexVendorDir}:/usr/local/vendor:ro`;
        if (tmpfsIndex !== -1) {
          podmanCommand.splice(tmpfsIndex, 0, '-v', vendorMount);
        } else {
          podmanCommand.push('-v', vendorMount);
        }
      }

      await execAsync(podmanCommand.join(' '));

      // Create CLI symlinks in pool container
      const symlinkCommands = [
        `[ -f /usr/local/claude-cli/${claudeCliBasename} ] && ln -sf /usr/local/claude-cli/${claudeCliBasename} /usr/local/bin/claude`,
        `[ -f /usr/local/codex-cli/${codexCliBasename} ] && ln -sf /usr/local/codex-cli/${codexCliBasename} /usr/local/bin/codex`,
      ].join(' && ');

      try {
        await execAsync(
          `podman exec ${containerId} /bin/sh -lc ${JSON.stringify(symlinkCommands)}`
        );
        console.log(`🔗 [PodmanBackend] Created CLI symlinks in pool container ${containerId}`);
      } catch (error) {
        console.warn(
          `⚠️ [PodmanBackend] Failed to create CLI symlinks for pool container ${containerId}:`,
          error
        );
      }

      const containerSession: ContainerSession = {
        sessionId: '', // Will be assigned when used
        containerId,
        workingDirectory,
        isActive: false,
        createdAt: new Date(),
        runtime: this.name,
        configVersion: TERMINAL_CONTAINER_CONFIG_VERSION,
      };

      this.containerPool.set(containerId, containerSession);
      console.log(`🫙 [PodmanBackend] Created pool container: ${containerId}`);
    } catch (error) {
      console.error(`❌ [PodmanBackend] Failed to create pool container: ${error}`);
    }
  }

  /**
   * Check if a container is actually running
   */
  private async isContainerRunning(containerId: string): Promise<boolean> {
    try {
      const { stdout } = await execAsync(`podman inspect -f '{{.State.Running}}' ${containerId}`);
      return stdout.trim() === 'true';
    } catch {
      return false;
    }
  }

  /**
   * Get a container from the pool or create a new one
   */
  private async getPoolContainer(
    sessionId: string,
    workingDirectory: string,
    requireIsolatedWorkspace: boolean = false
  ): Promise<ContainerSession> {
    // Try to get from pool first, but verify containers are actually running
    const availableContainers = Array.from(this.containerPool.values()).filter(c => !c.isActive);

    for (const container of availableContainers) {
      if (container.configVersion !== TERMINAL_CONTAINER_CONFIG_VERSION) {
        console.log(
          `♻️ [PodmanBackend] Discarding pool container ${container.containerId} due to config mismatch`
        );
        this.containerPool.delete(container.containerId);
        this.immediateCleanup(container.containerId).catch(console.error);
        continue;
      }

      // Verify container is actually running before using it
      const isRunning = await this.isContainerRunning(container.containerId);

      if (!isRunning) {
        console.warn(
          `⚠️ [PodmanBackend] Pool container ${container.containerId} is not running, removing from pool`
        );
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

      console.log(
        `♻️ [PodmanBackend] Reused pool container ${container.containerId} for session ${sessionId}`
      );

      // Start pre-warming replacement containers
      this.primeContainers(workingDirectory).catch(console.error);

      return container;
    }

    // Pool is empty or all containers were dead, create new container immediately
    console.log(
      `🚀 [PodmanBackend] Pool empty or unhealthy, creating new container for session ${sessionId}`
    );
    return await this.createNewContainer(sessionId, workingDirectory);
  }

  /**
   * Create a new container (fallback when pool is empty)
   */
  private async createNewContainer(
    sessionId: string,
    workingDirectory: string
  ): Promise<ContainerSession> {
    const containerId = `terminal-${sessionId}`;

    await this.removeExistingContainer(containerId);

    const shared = resolveSharedCliPaths();
    const {
      homeDir,
      codexHomeDir,
      codexConfigDir,
      claudeCliDir,
      codexCliDir,
      codexVendorDir,
      claudeConfigPath,
      anthropicDir,
      claudeCliPath,
      codexCliPath,
      userDataDir,
    } = shared;
    this.ensureCodexHome();

    const claudeCliBasename = path.basename(claudeCliPath);
    const codexCliBasename = path.basename(codexCliPath);

    const resolveApiUrlForContainer = () => {
      const rawUrl = process.env.AGLIT_API_URL || 'http://localhost:49117';
      try {
        const parsed = new URL(rawUrl);
        if (['localhost', '127.0.0.1', '0.0.0.0'].includes(parsed.hostname)) {
          parsed.hostname = 'host.containers.internal';
          return parsed.toString();
        }
        return rawUrl;
      } catch {
        return rawUrl;
      }
    };

    const resolvedApiUrl = resolveApiUrlForContainer();

    const sessionsRoot = this.getSessionsRoot();
    const hostSessionPath = path.join(sessionsRoot, sessionId);
    const containerSessionPath = `/root/.aglit-ai/sessions/${sessionId}`;
    try {
      await fs.promises.mkdir(hostSessionPath, { recursive: true });
    } catch (error) {
      console.warn(`⚠️ [PodmanBackend] Failed to create session directory: ${error}`);
    }

    const podmanCommand = [
      'podman run -d',
      '--name',
      containerId,
      '--memory',
      `${this.containerMemoryLimitMb}m`,
      '--cpus',
      `${this.containerCpuLimit}`,
      '--add-host',
      'host.containers.internal:host-gateway',
      '-e',
      `AGLIT_API_URL=${resolvedApiUrl}`,
      '-v',
      `${anthropicDir}:/root/.anthropic:rw`,
      // Don't mount Codex config dirs - containers should have isolated Codex configs
      // The MCP bridge writes container-specific config via writeCodexConfigToContainer
      // '-v', `${codexHomeDir}:/root/.codex:rw`,
      // '-v', `${codexConfigDir}:/root/.config/codex:rw`,
      '-v',
      `${hostSessionPath}:${containerSessionPath}:rw`,
      '-v',
      `${claudeCliDir}:/usr/local/claude-cli:rw`,
      '-v',
      `${codexCliDir}:/usr/local/codex-cli:rw`,
      '--tmpfs',
      '/tmp:rw,size=50m',
      `-w ${containerSessionPath}`,
      this.customImage,
    ];

    if (codexVendorDir && fs.existsSync(codexVendorDir)) {
      const tmpfsIndex = podmanCommand.indexOf('--tmpfs');
      const vendorMount = `${codexVendorDir}:/usr/local/vendor:ro`;
      if (tmpfsIndex !== -1) {
        podmanCommand.splice(tmpfsIndex, 0, '-v', vendorMount);
      } else {
        podmanCommand.push('-v', vendorMount);
      }
    }

    const runPodman = async () => {
      await execAsync(podmanCommand.join(' '));
    };

    let attempts = 0;
    const maxAttempts = 3;
    while (true) {
      try {
        await runPodman();
        break;
      } catch (error) {
        attempts += 1;
        const message = error instanceof Error ? error.message : String(error);
        if (!/quota|disk/i.test(message) || attempts >= maxAttempts) {
          throw new Error(`Failed to create Podman container: ${message}`);
        }

        console.warn(
          `⚠️ [PodmanBackend] Container creation failed due to quota limits: ${message}`
        );
        const reclaimed = await this.reclaimContainerDiskSpace();

        if (!reclaimed) {
          console.warn(
            '⚠️ [PodmanBackend] No leftover containers reclaimed, running podman system prune'
          );
          try {
            await execAsync('podman system prune -f --volumes');
          } catch (pruneError) {
            console.warn('⚠️ [PodmanBackend] podman system prune failed:', pruneError);
          }
        }

        if (!reclaimed && attempts >= maxAttempts) {
          throw new Error(`Failed to create Podman container after cleanup attempts: ${message}`);
        }

        console.log('🧹 [PodmanBackend] Retrying container creation after reclaiming disk space');
      }
    }

    const symlinkCommands = [
      `[ -f /usr/local/claude-cli/${claudeCliBasename} ] && ln -sf /usr/local/claude-cli/${claudeCliBasename} /usr/local/bin/claude`,
      `[ -f /usr/local/codex-cli/${codexCliBasename} ] && ln -sf /usr/local/codex-cli/${codexCliBasename} /usr/local/bin/codex`,
    ].join(' && ');

    try {
      await execAsync(`podman exec ${containerId} /bin/sh -lc ${JSON.stringify(symlinkCommands)}`);
      console.log(`🔗 [PodmanBackend] Created CLI symlinks inside container ${containerId}`);
    } catch (error) {
      console.warn(`⚠️ [PodmanBackend] Failed to create CLI symlinks for ${containerId}:`, error);
    }

    const containerSession: ContainerSession = {
      sessionId,
      containerId,
      workingDirectory,
      isActive: true,
      createdAt: new Date(),
      runtime: this.name,
      configVersion: TERMINAL_CONTAINER_CONFIG_VERSION,
    };

    this.assignedContainers.set(sessionId, containerId);
    console.log(`🫙 [PodmanBackend] Created new container: ${containerId}`);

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
        await execAsync(`podman exec ${containerId} /bin/sh -c 'rm -rf ${this.sandboxBinDir}'`);
      } catch (error) {
        console.warn(
          `⚠️ [PodmanBackend] Failed to reset sandbox PATH for ${containerId}: ${error}`
        );
      }
      this.restrictedContainers.delete(containerId);
      return;
    }

    const criticalBins = ['node', 'npm', 'bash'];
    await this.waitForBinaries(containerId, criticalBins);

    const commands = Array.from(
      new Set(
        (securityOptions?.allowedCommands || [])
          .map(cmd => cmd.trim())
          .filter(Boolean)
          .concat('bash', 'node', 'npm') // Only include system binaries, CLIs are in /usr/local/bin
      )
    );

    const commandList = commands.join(' ');
    // Build script - use single quotes to preserve shell variables like $cmd and $path
    // We need to escape single quotes in the path if any exist
    const safeSandboxPath = this.sandboxBinDir.replace(/'/g, "'\\''");
    const script =
      `mkdir -p '${safeSandboxPath}' && rm -f '${safeSandboxPath}'/* && ` +
      `for cmd in ${commandList}; do ` +
      `path=$(command -v "$cmd" 2>/dev/null); ` +
      `if [ -z "$path" ]; then continue; fi; ` +
      `ln -sf "$path" '${safeSandboxPath}'/"$cmd"; ` +
      `done && chmod -R 755 '${safeSandboxPath}'`;

    try {
      // Use single quotes for the script to prevent host shell from expanding variables
      await execAsync(`podman exec ${containerId} /bin/sh -c '${script.replace(/'/g, "'\\''")}'`);
      this.restrictedContainers.add(containerId);
      console.log(
        `🛡️ [PodmanBackend] Applied command allowlist to ${containerId}: ${commands.join(', ')}`
      );

      for (const bin of criticalBins) {
        try {
          await this.ensureSandboxSymlink(containerId, bin);
        } catch (binError) {
          console.error(
            `❌ [PodmanBackend] Failed to ensure ${bin} symlink for ${containerId}:`,
            binError
          );
          throw new Error(`Failed to prepare ${bin} command inside container sandbox`);
        }
      }
    } catch (error) {
      console.error(
        `❌ [PodmanBackend] Failed to configure command allowlist for ${containerId}: ${error}`
      );
      throw new Error('Failed to configure container command allowlist');
    }
  }

  private async reclaimContainerDiskSpace(limit: number = 100): Promise<boolean> {
    try {
      const assigned = new Set(this.assignedContainers.values());
      const { stdout } = await execAsync(
        'podman ps -a --filter "name=terminal-" --format "{{.Names}}|{{.Created}}"'
      );
      const lines = stdout
        ? stdout
            .split('\n')
            .map(line => line.trim())
            .filter(Boolean)
        : [];

      const seen = new Set<string>();
      const parsed = lines
        .map(line => {
          const [name, createdRaw] = line.split('|');
          const trimmedName = (name || '').trim();
          if (!trimmedName || seen.has(trimmedName)) {
            return null;
          }
          seen.add(trimmedName);
          return {
            name: trimmedName,
            createdTs: createdRaw ? Date.parse(createdRaw) : Date.now(),
          };
        })
        .filter(Boolean) as Array<{ name: string; createdTs: number }>;

      if (parsed.length === 0) {
        return false;
      }

      parsed.sort((a, b) => a.createdTs - b.createdTs);

      let removed = 0;
      for (const { name } of parsed) {
        if (assigned.has(name)) {
          continue;
        }
        try {
          await execAsync(`podman rm -f ${name}`);
          this.containerPool.delete(name);
          this.restrictedContainers.delete(name);
          removed += 1;
          console.log(`🧹 [PodmanBackend] Removed leftover container ${name} to reclaim space`);
        } catch (cleanupError) {
          console.warn(`⚠️ [PodmanBackend] Failed to remove container ${name}:`, cleanupError);
        }
        if (removed >= limit) {
          break;
        }
      }

      if (removed < limit && this.assignedContainers.size > 0) {
        for (const [sessionId, containerId] of Array.from(this.assignedContainers.entries())) {
          if (removed >= limit) {
            break;
          }
          try {
            console.warn(
              `⚠️ [PodmanBackend] Reclaiming active container ${containerId} (session ${sessionId}) to free space`
            );
            await this.destroySession(containerId);
            removed += 1;
          } catch (destroyError) {
            console.warn(
              `⚠️ [PodmanBackend] Failed to destroy active container ${containerId}:`,
              destroyError
            );
          }
        }
      }

      if (removed > 0) {
        console.log(`🧹 [PodmanBackend] Reclaimed ${removed} container(s) to free disk space`);
        return true;
      }
    } catch (error) {
      console.warn('⚠️ [PodmanBackend] Failed to reclaim container disk space:', error);
    }

    return false;
  }

  async createSession(
    sessionId: string,
    workingDirectory: string,
    securityOptions?: ContainerSecurityOptions,
    profileId?: string,
    profileVersion?: number
  ): Promise<ContainerSession> {
    const startTime = Date.now();

    try {
      // Always create new containers for security (no pooling/caching)
      console.log(
        `🔒 [PodmanBackend] Creating fresh container for session ${sessionId} to ensure isolation`
      );
      const containerSession = await this.createNewContainer(sessionId, workingDirectory);
      await this.configureCommandAllowlist(containerSession.containerId, securityOptions);

      const duration = Date.now() - startTime;
      console.log(
        `⚡ [PodmanBackend] Session created in ${duration}ms using new container: ${containerSession.containerId}`
      );
      this.enforceContainerRetentionLimit().catch(() => {});
      return containerSession;
    } catch (error) {
      console.error(`❌ [PodmanBackend] Failed to create session: ${error}`);
      throw new Error(
        `Failed to create Podman container: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  async executeCommand(containerId: string, command: string): Promise<ContainerExecutionResult> {
    const startTime = Date.now();

    try {
      const pathExport = this.restrictedContainers.has(containerId)
        ? `export PATH=${this.sandboxBinDir}`
        : '';
      // Working directory is already set to the session path via -w flag, no need to cd
      const shellSteps = [pathExport, command].filter(Boolean).join(' && ');
      const execCommand = `podman exec ${containerId} /bin/sh -lc ${JSON.stringify(shellSteps)}`;

      const result = await execAsync(execCommand);
      const duration = Date.now() - startTime;

      return {
        output: result.stdout || '',
        error: result.stderr,
        exitCode: 0,
        duration,
      };
    } catch (error: any) {
      const duration = Date.now() - startTime;
      const stderr = error?.stderr || error?.message || String(error);
      const code = typeof error?.code === 'number' ? error.code : 1;

      return {
        output: error?.stdout || '',
        error: stderr,
        exitCode: code,
        duration,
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
      ? `export PATH=${this.sandboxBinDir}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`
      : '';

    // If autoRunCommand is provided, translate host paths to container paths
    let shellCommand = autoRunCommand || 'exec bash';
    if (autoRunCommand) {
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

      console.log(`🔄 [PodmanBackend] Translated command for container:`);
      console.log(`   Host: ${autoRunCommand}`);
      console.log(`   Container: ${shellCommand}`);
    }

    // If there's a command to run, run it then drop into shell. Otherwise just start the shell.
    // The 'exec /bin/sh' at the end ensures that after the command exits (or Ctrl+C), you stay in the container
    // Working directory is already set to the session path via -w flag
    const innerParts = [pathExport, shellCommand, 'exec /bin/sh'].filter(Boolean);
    const innerCommand = innerParts.join(' && ');
    const attachCommand = `podman exec -it ${containerId} /bin/sh -lc ${JSON.stringify(innerCommand)}`;

    const banner = [
      `echo "🌐 Terminal Profile: ${profileName} (Container)"`,
      `echo "⚡ Session: ${sessionId}"`,
      `echo "🫙 Container: ${containerId}"`,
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

    console.log(`🫙 [PodmanBackend] Opened terminal window for container: ${containerId}`);
  }

  async destroySession(containerId: string): Promise<void> {
    // Find session mapping for reference
    const sessionEntry = Array.from(this.assignedContainers.entries()).find(
      ([, id]) => id === containerId
    );

    if (sessionEntry) {
      const [sessionId] = sessionEntry;
      this.assignedContainers.delete(sessionId);
      this.restrictedContainers.delete(containerId);
      this.containerPool.delete(containerId);
    }

    // Always immediately cleanup containers for security (no delayed cleanup)
    console.log(`🗑️ [PodmanBackend] Immediately cleaning up container ${containerId} for security`);
    await this.immediateCleanup(containerId);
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
  private async immediateCleanup(containerId: string): Promise<boolean> {
    if (this.destroyingContainers.has(containerId)) {
      return false;
    }
    this.destroyingContainers.add(containerId);
    let cleaned = false;
    try {
      const timer = this.cleanupTimers.get(containerId);
      if (timer) {
        clearTimeout(timer);
        this.cleanupTimers.delete(containerId);
      }

      this.containerPool.delete(containerId);
      for (const [sessionId, assignedId] of Array.from(this.assignedContainers.entries())) {
        if (assignedId === containerId) {
          this.assignedContainers.delete(sessionId);
        }
      }

      await this.execIgnoringMissing(`podman stop ${containerId}`);
      await this.execIgnoringMissing(`podman rm ${containerId}`);
      console.error(`🗑️ [PodmanBackend] Destroyed container: ${containerId}`);
      cleaned = true;
    } catch (error) {
      console.warn(`⚠️ [PodmanBackend] Failed to cleanup container ${containerId}:`, error);
    } finally {
      this.restrictedContainers.delete(containerId);
      this.destroyingContainers.delete(containerId);
    }
    return cleaned;
  }

  private async execIgnoringMissing(command: string): Promise<void> {
    try {
      await execAsync(command);
    } catch (error) {
      if (!this.isMissingContainerError(error)) {
        throw error;
      }
    }
  }

  private isMissingContainerError(error: unknown): boolean {
    if (!error) {
      return false;
    }
    const message =
      (error instanceof Error ? error.message : String(error)) +
      ((error as any)?.stderr ? ` ${(error as any).stderr}` : '');
    return (
      message.includes('no such container') || message.includes('no container with ID or name')
    );
  }

  private async enforceContainerRetentionLimit(): Promise<void> {
    const limit = Math.max(this.poolSize, this.retentionLimit);
    if (limit <= 0) {
      return;
    }

    try {
      const { stdout } = await execAsync(
        'podman ps -a --filter "name=terminal-" --sort created --format "{{.Names}}"'
      );
      const containerNames = stdout.trim().split('\n').filter(Boolean);

      if (containerNames.length === 0) {
        return;
      }

      const activeContainers = new Set(this.assignedContainers.values());
      const removable = containerNames.filter(name => !activeContainers.has(name));
      const excess = removable.length - limit;

      if (excess <= 0) {
        return;
      }

      const toRemove = removable.slice(0, excess);
      const evicted: string[] = [];
      for (const containerName of toRemove) {
        const removed = await this.immediateCleanup(containerName);
        if (removed) {
          evicted.push(containerName);
        }
      }
      if (evicted.length > 0) {
        console.error(
          `♻️ [PodmanBackend] Evicted ${evicted.length} container(s) to maintain retention limit (${limit}): ${evicted.join(', ')}`
        );
      }
    } catch (error) {
      console.warn(`⚠️ [PodmanBackend] Failed to enforce container retention limit:`, error);
    }
  }

  async cleanupAllSessions(): Promise<void> {
    try {
      for (const timer of this.cleanupTimers.values()) {
        clearTimeout(timer);
      }
      this.cleanupTimers.clear();

      const { stdout } = await execAsync(
        'podman ps -a --filter "name=terminal-" --format "{{.Names}}"'
      );
      const containerNames = stdout.trim().split('\n').filter(Boolean);

      await Promise.all(
        containerNames.map(async name => {
          await this.immediateCleanup(name);
        })
      );

      this.containerPool.clear();
      this.assignedContainers.clear();
      this.restrictedContainers.clear();

      console.log(
        `🫙 [PodmanBackend] Cleaned up ${containerNames.length} containers and cleared pool`
      );
    } catch (error) {
      console.warn(`⚠️ [PodmanBackend] Failed to cleanup all sessions:`, error);
    }
  }
}

/**
 * Docker backend implementation
 * Provides container isolation using Docker Desktop / Docker Engine
 */
export class DockerContainerBackend implements ContainerBackend {
  public readonly name: ContainerRuntime = 'docker';
  private containerPool: Map<string, ContainerSession> = new Map();
  private assignedContainers: Map<string, string> = new Map();
  private poolSize = 0; // Disabled container pooling for security
  private cleanupTimeout = 300000; // 5 minutes
  private retentionLimit = 5;
  private cleanupTimers: Map<string, NodeJS.Timeout> = new Map();
  private restrictedContainers: Set<string> = new Set();
  private destroyingContainers: Set<string> = new Set();
  private readonly sandboxBinDir = '/root/.aglit-sandbox/bin';
  private startPromise: Promise<void> | null = null;
  private readonly codexHomeDir = path.join(os.homedir(), '.codex');
  private readonly customImage = 'aglit-alpine:latest';
  private containerMemoryLimitMb = 256;
  private containerCpuLimit = 0.5;

  private ensureCodexHome(): void {
    try {
      fs.mkdirSync(this.codexHomeDir, { recursive: true });
    } catch {
      // ignore errors ensuring codex dir
    }
  }

  private async ensureCustomImage(): Promise<void> {
    try {
      // Check if image already exists
      await execAsync(`docker image inspect ${this.customImage}`);
      return; // Image exists, nothing to do
    } catch {
      // Image doesn't exist, build it
      console.log(`🏗️  [DockerBackend] Building custom image ${this.customImage}...`);
      const buildStart = Date.now();

      // Build image using inline Dockerfile
      const buildCmd = `printf 'FROM alpine:latest\\nRUN apk add --no-cache bash coreutils findutils grep util-linux file nodejs npm\\nCMD ["tail", "-f", "/dev/null"]' | docker build -t ${this.customImage} -`;
      await execAsync(buildCmd);
      console.log(`✅ [DockerBackend] Built custom image in ${Date.now() - buildStart}ms`);
    }
  }

  private async waitForBinaries(containerId: string, binaries: string[]): Promise<void> {
    const maxAttempts = 60;
    const delayMs = 1000;
    const missing = new Set(binaries);

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      for (const bin of Array.from(missing)) {
        try {
          await execAsync(
            `docker exec ${containerId} /bin/sh -lc 'command -v ${bin} >/dev/null 2>&1'`
          );
          missing.delete(bin);
        } catch {
          // Keep missing for next attempt
        }
      }

      if (missing.size === 0) {
        return;
      }

      await sleep(delayMs);
    }

    console.warn(
      `⚠️ [DockerBackend] Timed out waiting for binaries in ${containerId}: ${Array.from(missing).join(', ')}`
    );
  }

  private async ensureSandboxSymlink(containerId: string, bin: string): Promise<void> {
    const attempts = 20;
    const delayMs = 500;
    const fallbackPaths = ['/usr/local/bin', '/usr/bin', '/bin'].map(dir => `${dir}/${bin}`);

    let lastError: unknown = null;
    let lastCandidates: string[] = [];

    for (let attempt = 1; attempt <= attempts; attempt++) {
      const candidatePaths = new Set<string>();

      try {
        const { stdout } = await execAsync(
          `docker exec ${containerId} /bin/sh -lc ${JSON.stringify(`command -v ${bin} 2>/dev/null || true`)}`
        );
        const resolved = stdout.trim();
        if (resolved) {
          candidatePaths.add(resolved);
        }
      } catch {
        // ignore lookup errors, will fall back to default paths
      }

      fallbackPaths.forEach(pathCandidate => candidatePaths.add(pathCandidate));
      lastCandidates = Array.from(candidatePaths);

      for (const candidate of candidatePaths) {
        // Use a single-line script to avoid newline escaping issues when passing through JSON.stringify.
        const script =
          `if [ -x "${candidate}" ]; then ` +
          `mkdir -p "${this.sandboxBinDir}" && ` +
          `ln -sf "${candidate}" "${this.sandboxBinDir}/${bin}" && ` +
          `exit 0; ` +
          `fi; ` +
          `exit 1`;

        try {
          await execAsync(`docker exec ${containerId} /bin/sh -lc ${JSON.stringify(script)}`);
          await execAsync(
            `docker exec ${containerId} /bin/sh -lc ${JSON.stringify(`test -x "${this.sandboxBinDir}/${bin}"`)}`
          );
          return;
        } catch (error) {
          lastError = error;
          // Try next candidate path
        }
      }

      await sleep(delayMs);
    }

    if (lastError) {
      console.warn(
        `⚠️ [DockerBackend] Failed to create ${bin} symlink in ${containerId} after ${attempts * delayMs}ms. ` +
          `Candidates: ${lastCandidates.join(', ') || 'none'}. ` +
          `Last error: ${lastError instanceof Error ? lastError.message : String(lastError)}`
      );
    }

    throw new Error(`Timed out creating ${bin} symlink inside container sandbox`);
  }

  /**
   * Remove an existing container if present to avoid Docker name collisions.
   */
  private async removeExistingContainer(containerId: string): Promise<void> {
    try {
      await execAsync(`docker rm -f ${containerId}`);
      console.log(`♻️ [DockerBackend] Removed stale container ${containerId} before recreation`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (
        !message.includes('No such container') &&
        !message.includes('no such container') &&
        !message.includes('exist')
      ) {
        console.warn(
          `⚠️ [DockerBackend] Failed to remove existing container ${containerId}:`,
          error
        );
      }
    }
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
        await execAsync('open -a Docker || true');
      } else if (platform === 'win32') {
        console.log('🐋 [DockerBackend] Attempting to launch Docker Desktop on Windows…');
        const commands = [
          'powershell -Command "Start-Process -FilePath \'Docker Desktop\'"',
          'powershell -Command "Start-Process -FilePath \'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe\'"',
        ];
        for (const command of commands) {
          try {
            await execAsync(command);
            break;
          } catch {
            // Try next path
          }
        }
      } else {
        console.log('🐋 [DockerBackend] Attempting to start docker service…');
        const commands = ['systemctl start docker', 'service docker start'];
        for (const command of commands) {
          try {
            await execAsync(command);
            break;
          } catch {
            // Try next service start command
          }
        }
      }

      // Ensure custom image exists
      await this.ensureCustomImage();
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

  configurePooling(config: ContainerPoolingConfig): void {
    this.containerMemoryLimitMb = Math.max(64, config.memoryLimitMb);
    this.containerCpuLimit = Math.max(0.1, config.cpuLimit);

    if (!config.enabled) {
      this.poolSize = 0;
      return;
    }

    this.poolSize = Math.max(0, Math.min(config.globalPoolSize, config.maxGlobalWarmContainers));
    this.cleanupTimeout = Math.max(60_000, config.idleTtlMs);
    this.retentionLimit = Math.max(this.retentionLimit, this.poolSize);
  }

  public async primeContainers(workingDirectory: string): Promise<void> {
    // Ensure backend is started and custom image is built
    await this.start();

    const currentPoolSize = this.containerPool.size;
    const containersToCreate = Math.max(0, this.poolSize - currentPoolSize);
    if (containersToCreate === 0) return;

    console.log(`🔥 [DockerBackend] Priming ${containersToCreate} containers for pool`);
    await Promise.all(
      new Array(containersToCreate).fill(0).map(() => this.createPoolContainer(workingDirectory))
    );
    console.log(`✅ [DockerBackend] Pool now has ${this.containerPool.size} ready containers`);
  }

  private async createPoolContainer(workingDirectory: string): Promise<void> {
    const poolId = `pool-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const containerId = `terminal-pool-${poolId}`;

    try {
      await this.removeExistingContainer(containerId);

      const shared = resolveSharedCliPaths();
      const {
        homeDir,
        codexHomeDir,
        codexConfigDir,
        claudeCliDir,
        codexCliDir,
        codexVendorDir,
        claudeConfigPath,
        anthropicDir,
        claudeCliPath,
        codexCliPath,
        userDataDir,
      } = shared;

      if (!fs.existsSync(claudeCliPath)) {
        throw new Error(`Claude CLI not found at ${claudeCliPath}`);
      }
      if (!fs.existsSync(codexCliPath)) {
        throw new Error(`Codex CLI not found at ${codexCliPath}`);
      }
      if (!fs.existsSync(claudeCliDir)) {
        throw new Error(`Claude CLI directory not found at ${claudeCliDir}`);
      }
      if (!fs.existsSync(codexCliDir)) {
        throw new Error(`Codex CLI directory not found at ${codexCliDir}`);
      }
      this.ensureCodexHome();

      // Pool containers should have minimal mounts for security
      // Sessions will be mounted individually when containers are assigned
      const dockerCommand = [
        'docker run -d',
        '--name',
        containerId,
        '-v',
        `${anthropicDir}:/root/.anthropic:rw`,
        // Don't mount Codex config dirs - containers should have isolated Codex configs
        // The MCP bridge writes container-specific config via writeCodexConfigToContainer
        // '-v', `${codexHomeDir}:/root/.codex:rw`,
        // '-v', `${codexConfigDir}:/root/.config/codex:rw`,
        '-v',
        `${claudeCliDir}:/usr/local/claude-cli:ro`,
        '-v',
        `${codexCliDir}:/usr/local/codex-cli:ro`,
        '--tmpfs',
        '/tmp:rw,size=50m',
        '-w /root',
        this.customImage,
      ];

      if (codexVendorDir && fs.existsSync(codexVendorDir)) {
        const tmpfsIndex = dockerCommand.indexOf('--tmpfs');
        const vendorMount = `${codexVendorDir}:/usr/local/vendor:ro`;
        if (tmpfsIndex !== -1) {
          dockerCommand.splice(tmpfsIndex, 0, '-v', vendorMount);
        } else {
          dockerCommand.push('-v', vendorMount);
        }
      }

      await execAsync(dockerCommand.join(' '));

      // Create CLI symlinks in pool container
      const claudeCliBasename = path.basename(claudeCliPath);
      const codexCliBasename = path.basename(codexCliPath);
      const symlinkCommands = [
        `[ -f /usr/local/claude-cli/${claudeCliBasename} ] && ln -sf /usr/local/claude-cli/${claudeCliBasename} /usr/local/bin/claude`,
        `[ -f /usr/local/codex-cli/${codexCliBasename} ] && ln -sf /usr/local/codex-cli/${codexCliBasename} /usr/local/bin/codex`,
      ].join(' && ');

      try {
        await execAsync(
          `docker exec ${containerId} /bin/sh -lc ${JSON.stringify(symlinkCommands)}`
        );
        console.log(`🔗 [DockerBackend] Created CLI symlinks in pool container ${containerId}`);
      } catch (error) {
        console.warn(
          `⚠️ [DockerBackend] Failed to create CLI symlinks for pool container ${containerId}:`,
          error
        );
      }

      const containerSession: ContainerSession = {
        sessionId: '',
        containerId,
        workingDirectory,
        isActive: false,
        createdAt: new Date(),
        runtime: this.name,
        configVersion: TERMINAL_CONTAINER_CONFIG_VERSION,
      };

      this.containerPool.set(containerId, containerSession);
      console.log(`🐋 [DockerBackend] Created pool container: ${containerId}`);
    } catch (error) {
      console.error(`❌ [DockerBackend] Failed to create pool container: ${error}`);
    }
  }

  private async isContainerRunning(containerId: string): Promise<boolean> {
    try {
      const { stdout } = await execAsync(`docker inspect -f '{{.State.Running}}' ${containerId}`);
      return stdout.trim() === 'true';
    } catch {
      return false;
    }
  }

  private async getPoolContainer(
    sessionId: string,
    workingDirectory: string
  ): Promise<ContainerSession> {
    const availableContainers = Array.from(this.containerPool.values()).filter(
      container => !container.isActive
    );

    for (const container of availableContainers) {
      if (container.configVersion !== TERMINAL_CONTAINER_CONFIG_VERSION) {
        console.log(
          `♻️ [DockerBackend] Discarding pool container ${container.containerId} due to config mismatch`
        );
        this.containerPool.delete(container.containerId);
        this.immediateCleanup(container.containerId).catch(console.error);
        continue;
      }

      const isRunning = await this.isContainerRunning(container.containerId);

      if (!isRunning) {
        console.warn(
          `⚠️ [DockerBackend] Pool container ${container.containerId} is not running, removing from pool`
        );
        this.containerPool.delete(container.containerId);
        this.immediateCleanup(container.containerId).catch(console.error);
        continue;
      }

      container.sessionId = sessionId;
      container.isActive = true;

      this.assignedContainers.set(sessionId, container.containerId);
      this.containerPool.delete(container.containerId);

      console.log(
        `♻️ [DockerBackend] Reused pool container ${container.containerId} for session ${sessionId}`
      );
      this.primeContainers(workingDirectory).catch(console.error);

      return container;
    }

    console.log(
      `🚀 [DockerBackend] Pool empty or unhealthy, creating new container for session ${sessionId}`
    );
    return this.createNewContainer(sessionId, workingDirectory);
  }

  private async createNewContainer(
    sessionId: string,
    workingDirectory: string
  ): Promise<ContainerSession> {
    const containerId = `terminal-${sessionId}`;
    await this.removeExistingContainer(containerId);
    const shared = resolveSharedCliPaths();
    const {
      homeDir,
      codexHomeDir,
      codexConfigDir,
      claudeCliDir,
      codexCliDir,
      codexVendorDir,
      claudeConfigPath,
      anthropicDir,
      claudeCliPath,
      codexCliPath,
      userDataDir,
    } = shared;

    if (!fs.existsSync(claudeCliPath)) {
      throw new Error(`Claude CLI not found at ${claudeCliPath}`);
    }
    if (!fs.existsSync(codexCliPath)) {
      throw new Error(`Codex CLI not found at ${codexCliPath}`);
    }
    if (!fs.existsSync(claudeCliDir)) {
      throw new Error(`Claude CLI directory not found at ${claudeCliDir}`);
    }
    if (!fs.existsSync(codexCliDir)) {
      throw new Error(`Codex CLI directory not found at ${codexCliDir}`);
    }

    this.ensureCodexHome();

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

    // Mount ONLY the specific session directory for security isolation
    const hostSessionPath = path.join(userDataDir, 'sessions', sessionId);
    const containerSessionPath = `/root/.aglit-ai/sessions/${sessionId}`;

    // Ensure the session directory exists on the host
    try {
      await fs.promises.mkdir(hostSessionPath, { recursive: true });
    } catch (error) {
      console.warn(`⚠️ [DockerBackend] Failed to create session directory: ${error}`);
    }

    const dockerCommand = [
      'docker run -d',
      '--name',
      containerId,
      '--memory',
      `${this.containerMemoryLimitMb}m`,
      '--cpus',
      `${this.containerCpuLimit}`,
      '--add-host',
      'host.docker.internal:host-gateway',
      '-e',
      `AGLIT_API_URL=${resolveApiUrlForContainer()}`,
      '-v',
      `${anthropicDir}:/root/.anthropic:rw`,
      // Don't mount Codex config dirs - containers should have isolated Codex configs
      // The MCP bridge writes container-specific config via writeCodexConfigToContainer
      // '-v', `${codexHomeDir}:/root/.codex:rw`,
      // '-v', `${codexConfigDir}:/root/.config/codex:rw`,
      '-v',
      `${hostSessionPath}:${containerSessionPath}:rw`,
      '-v',
      `${claudeCliDir}:/usr/local/claude-cli:ro`,
      '-v',
      `${codexCliDir}:/usr/local/codex-cli:ro`,
      '--tmpfs',
      '/tmp:rw,size=50m',
      `-w ${containerSessionPath}`,
      this.customImage,
    ];

    if (codexVendorDir && fs.existsSync(codexVendorDir)) {
      const tmpfsIndex = dockerCommand.indexOf('--tmpfs');
      const vendorMount = `${codexVendorDir}:/usr/local/vendor:ro`;
      if (tmpfsIndex !== -1) {
        dockerCommand.splice(tmpfsIndex, 0, '-v', vendorMount);
      } else {
        dockerCommand.push('-v', vendorMount);
      }
    }

    await execAsync(dockerCommand.join(' '));

    const symlinkCommands = [
      `[ -f /usr/local/claude-cli/${claudeCliBasename} ] && ln -sf /usr/local/claude-cli/${claudeCliBasename} /usr/local/bin/claude`,
      `[ -f /usr/local/codex-cli/${codexCliBasename} ] && ln -sf /usr/local/codex-cli/${codexCliBasename} /usr/local/bin/codex`,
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
      createdAt: new Date(),
      runtime: this.name,
      configVersion: TERMINAL_CONTAINER_CONFIG_VERSION,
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
      try {
        await execAsync(`docker exec ${containerId} /bin/sh -c 'rm -rf ${this.sandboxBinDir}'`);
      } catch (error) {
        console.warn(
          `⚠️ [DockerBackend] Failed to reset sandbox PATH for ${containerId}: ${error}`
        );
      }
      this.restrictedContainers.delete(containerId);
      return;
    }

    const criticalBins = ['node', 'npm', 'bash'];
    await this.waitForBinaries(containerId, criticalBins);

    const commands = Array.from(
      new Set(
        (securityOptions?.allowedCommands || [])
          .map(cmd => cmd.trim())
          .filter(Boolean)
          .concat(['bash', 'node', 'npm'])
      )
    );
    const commandList = commands.join(' ');
    const safeSandboxPath = this.sandboxBinDir.replace(/'/g, "'\\''");
    const script = `mkdir -p '${safeSandboxPath}' && rm -f '${safeSandboxPath}'/* && for cmd in ${commandList}; do path=$(command -v "$cmd" 2>/dev/null) || continue; ln -sf "$path" '${safeSandboxPath}'/"$cmd"; done && chmod -R 755 '${safeSandboxPath}'`;

    try {
      await execAsync(`docker exec ${containerId} /bin/sh -c '${script.replace(/'/g, "'\\''")}'`);
      this.restrictedContainers.add(containerId);
      console.log(
        `🛡️ [DockerBackend] Applied command allowlist to ${containerId}: ${commands.join(', ')}`
      );

      for (const bin of criticalBins) {
        try {
          await this.ensureSandboxSymlink(containerId, bin);
        } catch (binError) {
          console.error(
            `❌ [DockerBackend] Failed to ensure ${bin} symlink for ${containerId}:`,
            binError
          );
          throw new Error(`Failed to prepare ${bin} command inside container sandbox`);
        }
      }
    } catch (error) {
      console.error(
        `❌ [DockerBackend] Failed to configure command allowlist for ${containerId}: ${error}`
      );
      throw new Error('Failed to configure container command allowlist');
    }
  }

  async createSession(
    sessionId: string,
    workingDirectory: string,
    securityOptions?: ContainerSecurityOptions,
    profileId?: string,
    profileVersion?: number
  ): Promise<ContainerSession> {
    const startTime = Date.now();

    try {
      // Always create new containers for security (no pooling/caching)
      console.log(
        `🔒 [DockerBackend] Creating fresh container for session ${sessionId} to ensure isolation`
      );
      const containerSession = await this.createNewContainer(sessionId, workingDirectory);
      await this.configureCommandAllowlist(containerSession.containerId, securityOptions);

      const duration = Date.now() - startTime;
      console.log(
        `⚡ [DockerBackend] Session created in ${duration}ms using new container: ${containerSession.containerId}`
      );
      this.enforceContainerRetentionLimit().catch(() => {});

      return containerSession;
    } catch (error) {
      console.error(`❌ [DockerBackend] Failed to create session: ${error}`);
      throw new Error(
        `Failed to create Docker container: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  async executeCommand(containerId: string, command: string): Promise<ContainerExecutionResult> {
    const startTime = Date.now();

    try {
      const pathExport = this.restrictedContainers.has(containerId)
        ? `export PATH=${this.sandboxBinDir}`
        : '';
      // Working directory is already set to the session path via -w flag, no need to cd
      const shellSteps = [pathExport, command].filter(Boolean).join(' && ');
      const execCommand = `docker exec ${containerId} /bin/sh -lc ${JSON.stringify(shellSteps)}`;

      const result = await execAsync(execCommand);
      const duration = Date.now() - startTime;

      return {
        output: result.stdout || '',
        error: result.stderr,
        exitCode: 0,
        duration,
      };
    } catch (error: any) {
      const duration = Date.now() - startTime;
      return {
        output: error?.stdout || '',
        error: error?.stderr || error?.message || String(error),
        exitCode: typeof error?.code === 'number' ? error.code : 1,
        duration,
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
    await this.configureCommandAllowlist(containerId, securityOptions);

    const pathExport = this.restrictedContainers.has(containerId)
      ? `export PATH=${this.sandboxBinDir}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`
      : '';

    let shellCommand = autoRunCommand || 'exec bash';
    if (autoRunCommand) {
      const { PathManager } = require('@aglit-ai/types');
      const nodeExecutable = PathManager.getNodeExecutablePath();
      const claudeCliPath = PathManager.getClaudeCliPath();
      const codexCliPath = PathManager.getCodexCliPath();
      const claudeCliBasename = path.basename(claudeCliPath);
      const codexCliBasename = path.basename(codexCliPath);

      shellCommand = autoRunCommand
        .replace(nodeExecutable, 'node')
        .replace(claudeCliPath, `/usr/local/claude-cli/${claudeCliBasename}`)
        .replace(codexCliPath, `/usr/local/codex-cli/${codexCliBasename}`);

      console.log(`🔄 [DockerBackend] Translated command for container:`);
      console.log(`   Host: ${autoRunCommand}`);
      console.log(`   Container: ${shellCommand}`);
    }

    // If there's a command to run, run it then drop into shell. Otherwise just start the shell.
    // The 'exec /bin/sh' at the end ensures that after the command exits (or Ctrl+C), you stay in the container
    // Working directory is already set to the session path via -w flag
    const innerParts = [pathExport, shellCommand, 'exec /bin/sh'].filter(Boolean);
    const innerCommand = innerParts.join(' && ');
    const attachCommand = `docker exec -it ${containerId} /bin/sh -lc ${JSON.stringify(innerCommand)}`;

    const banner = [
      `echo "🌐 Terminal Profile: ${profileName} (Container)"`,
      `echo "⚡ Session: ${sessionId}"`,
      `echo "🐋 Container: ${containerId}"`,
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
      for (const terminal of terminals) {
        try {
          await execAsync(`which ${terminal}`);
          const terminalCommand = `${terminal} -e bash -lc ${JSON.stringify(`${hostCommand}; exec bash`)}`;
          await execAsync(terminalCommand);
          console.log(`🐋 [DockerBackend] Opened terminal window for container: ${containerId}`);
          return;
        } catch {
          // Try next terminal
        }
      }

      throw new Error('No suitable terminal emulator found');
    }

    console.log(`🐋 [DockerBackend] Opened terminal window for container: ${containerId}`);
  }

  async destroySession(containerId: string): Promise<void> {
    const sessionEntry = Array.from(this.assignedContainers.entries()).find(
      ([, id]) => id === containerId
    );

    if (sessionEntry) {
      const [sessionId] = sessionEntry;
      this.assignedContainers.delete(sessionId);
      this.restrictedContainers.delete(containerId);
      this.containerPool.delete(containerId);
    }

    // Always immediately cleanup containers for security (no delayed cleanup)
    console.log(`🗑️ [DockerBackend] Immediately cleaning up container ${containerId} for security`);
    await this.immediateCleanup(containerId);
  }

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

  private async immediateCleanup(containerId: string): Promise<boolean> {
    if (this.destroyingContainers.has(containerId)) {
      return false;
    }
    this.destroyingContainers.add(containerId);
    let cleaned = false;
    try {
      const timer = this.cleanupTimers.get(containerId);
      if (timer) {
        clearTimeout(timer);
        this.cleanupTimers.delete(containerId);
      }

      this.containerPool.delete(containerId);
      for (const [sessionId, assignedId] of Array.from(this.assignedContainers.entries())) {
        if (assignedId === containerId) {
          this.assignedContainers.delete(sessionId);
        }
      }

      await this.execIgnoringMissingDocker(`docker stop ${containerId}`);
      await this.execIgnoringMissingDocker(`docker rm ${containerId}`);
      console.log(`🗑️ [DockerBackend] Destroyed container: ${containerId}`);
      cleaned = true;
    } catch (error) {
      console.warn(`⚠️ [DockerBackend] Failed to cleanup container ${containerId}:`, error);
    } finally {
      this.restrictedContainers.delete(containerId);
      this.destroyingContainers.delete(containerId);
    }
    return cleaned;
  }

  private async execIgnoringMissingDocker(command: string): Promise<void> {
    try {
      await execAsync(command);
    } catch (error) {
      if (!this.isMissingDockerContainerError(error)) {
        throw error;
      }
    }
  }

  private isMissingDockerContainerError(error: unknown): boolean {
    if (!error) {
      return false;
    }
    const message =
      (error instanceof Error ? error.message : String(error)) +
      ((error as any)?.stderr ? ` ${(error as any).stderr}` : '');
    return (
      message.includes('No such container') ||
      message.includes('no such container') ||
      message.includes('is not running')
    );
  }

  private async enforceContainerRetentionLimit(): Promise<void> {
    // Skip retention limit enforcement when pooling is disabled for security
    if (this.poolSize === 0) {
      console.log(
        '🔒 [Backend] Skipping retention limit enforcement - pooling disabled for security'
      );
      return;
    }

    const limit = Math.max(this.poolSize, this.retentionLimit);
    if (limit <= 0) {
      return;
    }

    try {
      const { stdout } = await execAsync(
        'docker ps -a --filter "name=terminal-" --sort created --format "{{.Names}}"'
      );
      const containerNames = stdout.trim().split('\n').filter(Boolean);

      if (containerNames.length === 0) {
        return;
      }

      const activeContainers = new Set(this.assignedContainers.values());
      const removable = containerNames.filter(name => !activeContainers.has(name));
      const excess = removable.length - limit;

      if (excess <= 0) {
        return;
      }

      const toRemove = removable.slice(0, excess);
      const evicted: string[] = [];
      for (const containerName of toRemove) {
        const removed = await this.immediateCleanup(containerName);
        if (removed) {
          evicted.push(containerName);
        }
      }
      if (evicted.length > 0) {
        console.log(
          `♻️ [DockerBackend] Evicted ${evicted.length} container(s) to maintain retention limit (${limit}): ${evicted.join(', ')}`
        );
      }
    } catch (error) {
      console.warn(`⚠️ [DockerBackend] Failed to enforce container retention limit:`, error);
    }
  }

  async cleanupAllSessions(): Promise<void> {
    try {
      for (const timer of this.cleanupTimers.values()) {
        clearTimeout(timer);
      }
      this.cleanupTimers.clear();

      const { stdout } = await execAsync(
        'docker ps -a --filter "name=terminal-" --format "{{.Names}}"'
      );
      const containerNames = stdout.trim().split('\n').filter(Boolean);

      await Promise.all(
        containerNames.map(async name => {
          await this.immediateCleanup(name);
        })
      );

      this.containerPool.clear();
      this.assignedContainers.clear();
      this.restrictedContainers.clear();

      console.log(
        `🐋 [DockerBackend] Cleaned up ${containerNames.length} containers and cleared pool`
      );
    } catch (error) {
      console.warn(`⚠️ [DockerBackend] Failed to cleanup all sessions:`, error);
    }
  }
}

/**
 * Container backend manager supporting multiple runtimes (Podman & Docker)
 */
@singleton()
export class ContainerBackendManager {
  private readonly backends: Record<ContainerRuntime, ContainerBackend> = {
    podman: new PodmanContainerBackend(),
    docker: new DockerContainerBackend(),
  };

  private readonly readyBackends = new Map<ContainerRuntime, ContainerBackend>();
  private readonly availabilityPromises = new Map<ContainerRuntime, Promise<ContainerBackend>>();
  private poolingConfig: ContainerPoolingConfig | null = null;

  private emojiFor(runtime: ContainerRuntime): string {
    return runtime === 'podman' ? '🫙' : '🐋';
  }

  private buildPreferenceOrder(preferred?: ContainerRuntime): ContainerRuntime[] {
    const order: ContainerRuntime[] = [];
    const pushUnique = (runtime: ContainerRuntime | undefined) => {
      if (!runtime) return;
      if (!order.includes(runtime)) {
        order.push(runtime);
      }
    };

    pushUnique(preferred);

    const envPreference = (process.env.AGLIT_CONTAINER_RUNTIME || '').toLowerCase();
    if (envPreference === 'podman' || envPreference === 'docker') {
      pushUnique(envPreference as ContainerRuntime);
    }

    pushUnique('podman');
    pushUnique('docker');

    return order;
  }

  configurePooling(config: ContainerPoolingConfig): void {
    this.poolingConfig = config;
    Object.values(this.backends).forEach(backend => {
      backend.configurePooling?.(config);
    });
  }

  private async tryEnsureBackend(runtime: ContainerRuntime): Promise<ContainerBackend> {
    const backend = this.backends[runtime];
    const emoji = this.emojiFor(runtime);

    if (await backend.isAvailable()) {
      this.readyBackends.set(runtime, backend);
      console.log(`${emoji} [ContainerBackendManager] ${runtime} backend is available.`);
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
        this.readyBackends.set(runtime, backend);
        console.log(`${emoji} [ContainerBackendManager] ${runtime} backend became available.`);
        return backend;
      }
      console.log(`${emoji} [ContainerBackendManager] Waiting for ${runtime} service to start…`);
      await sleep(pollInterval);
    }

    const runtimeName = runtime === 'podman' ? 'Podman service' : 'Docker daemon';
    throw new Error(`${runtimeName} is not running. Please start it and try again.`);
  }

  private async ensureBackend(runtime: ContainerRuntime): Promise<ContainerBackend> {
    const existing = this.readyBackends.get(runtime);
    if (existing && (await existing.isAvailable())) {
      return existing;
    }

    if (!this.availabilityPromises.has(runtime)) {
      const promise = this.tryEnsureBackend(runtime).finally(() => {
        this.availabilityPromises.delete(runtime);
      });
      this.availabilityPromises.set(runtime, promise);
    }

    return this.availabilityPromises.get(runtime)!;
  }

  async getBackend(preferred?: ContainerRuntime): Promise<ContainerBackend> {
    let lastError: unknown = null;
    for (const runtime of this.buildPreferenceOrder(preferred)) {
      try {
        return await this.ensureBackend(runtime);
      } catch (error) {
        lastError = error;
      }
    }

    throw lastError ?? new Error('No container runtime is available.');
  }

  getBackendSync(runtime: ContainerRuntime): ContainerBackend | null {
    const backend = this.readyBackends.get(runtime);
    if (backend) {
      return backend;
    }
    return null;
  }

  async primeContainers(workingDirectory: string, runtime?: ContainerRuntime): Promise<void> {
    const backend = await this.getBackend(runtime);
    await backend.primeContainers(workingDirectory);
  }

  async cleanup(): Promise<void> {
    await Promise.all(
      Object.values(this.backends).map(async backend => {
        try {
          await backend.cleanupAllSessions();
        } catch (error) {
          console.warn(
            `${this.emojiFor(backend.name)} [ContainerBackendManager] Cleanup failed for ${backend.name}:`,
            error
          );
        }
      })
    );
  }
}
