import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import { spawn, spawnSync, type ChildProcess } from 'child_process';

import { PathManager } from '../../utils/path-manager';
import { TryCloudflareTunnelProvider } from '../remote/tunnel-providers/try-cloudflare-tunnel-provider';

type GenerationStatus = 'starting' | 'ready' | 'draining' | 'stopped' | 'failed';

type RuntimeGeneration = {
  id: string;
  appPath: string;
  mainPort: number;
  remotePort: number;
  pid?: number;
  status: GenerationStatus;
  startedAt: number;
  promotedAt?: number;
  drainingSince?: number;
  stoppedAt?: number;
  lastHealth?: RuntimeHealth;
  lastError?: string;
};

type RuntimeHealth = {
  ok: boolean;
  mainOk: boolean;
  remoteOk: boolean;
  checkedAt: number;
  error?: string;
};

type RuntimeDrainStatus = {
  activeProviderInvocations: number;
  activeTerminalSessions: number;
  activeWebRtcSessions: number;
  activeSessionIds: string[];
};

type SupervisorState = {
  activeGenerationId: string | null;
  generations: Record<string, RuntimeGeneration>;
  sessionPins: Record<string, string>;
  updatedAt: number;
};

type SupervisorOptions = {
  host?: string;
  stableRemotePort?: number;
  firstGenerationMainPort?: number;
  firstGenerationRemotePort?: number;
  appPath?: string;
  autostartGeneration?: boolean;
  startTunnel?: boolean;
};

type PreparedGenerationApp = {
  appPath: string;
  commit: () => void;
  rollback: () => void;
};

const CONTROL_PREFIX = '/__aglit/deploy';
const DEFAULT_MAIN_PORT = 49217;
const DEFAULT_REMOTE_PORT = 49218;
const GENERATION_PORT_STRIDE = 20;
const HEALTH_TIMEOUT_MS = 5_000;
const SUPERVISOR_HEALTH_REFRESH_MS = 15_000;
const PROMOTE_TIMEOUT_MS = 180_000;
const CANDIDATE_VERIFY_TIMEOUT_MS = 120_000;
const ROUTED_VERIFY_TIMEOUT_MS = 120_000;
const DRAIN_IDLE_TTL_MS = 30_000;
const DRAIN_MAX_TTL_MS = 30 * 60_000;
const ACTIVE_GENERATION_RESTART_DELAY_MS = 2_000;
const ACTIVE_GENERATION_RESTART_LIMIT = 3;
const ACTIVE_GENERATION_RESTART_WINDOW_MS = 5 * 60_000;
const ROUTING_PIN_KEY_PREFIXES = [
  'sessionId',
  'chatSessionId',
  'streamId',
  'webrtcSessionId',
  'windowId',
] as const;
export const buildRuntimeGenerationPinKeys = (rawId: string): string[] => {
  const trimmed = rawId.trim();
  if (!trimmed) {
    return [];
  }

  const ids = new Set<string>([trimmed]);
  const prefixed = trimmed.match(/^[A-Za-z][A-Za-z0-9_-]*:(.+)$/);
  if (prefixed?.[1]?.trim()) {
    ids.add(prefixed[1].trim());
  }

  const keys = new Set<string>();
  for (const id of ids) {
    for (const prefix of ROUTING_PIN_KEY_PREFIXES) {
      keys.add(`${prefix}:${id}`);
    }
  }
  return [...keys];
};

const readIntEnv = (name: string, fallback: number): number => {
  const parsed = Number.parseInt((process.env[name] || '').trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const readBoolEnv = (name: string, fallback = false): boolean => {
  const value = (process.env[name] || '').trim().toLowerCase();
  if (!value) {
    return fallback;
  }
  return ['1', 'true', 'yes', 'on'].includes(value);
};

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const isAddressInUseError = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  (error as { code?: unknown }).code === 'EADDRINUSE';

const getCommandForPid = (pid: number): string => {
  if (!Number.isFinite(pid) || pid <= 0) {
    return '';
  }
  const result = spawnSync('/bin/ps', ['-p', String(pid), '-o', 'command='], {
    encoding: 'utf8',
  });
  return result.status === 0 ? String(result.stdout || '').trim() : '';
};

const listListeningPidsForPort = (port: number): number[] => {
  const lsofPath = fs.existsSync('/usr/sbin/lsof') ? '/usr/sbin/lsof' : 'lsof';
  const result = spawnSync(lsofPath, ['-nP', '-t', `-iTCP:${port}`, '-sTCP:LISTEN'], {
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    return [];
  }
  return String(result.stdout || '')
    .split(/\r?\n/)
    .map(line => Number.parseInt(line.trim(), 10))
    .filter(pid => Number.isFinite(pid) && pid > 0);
};

const isAglitRuntimeSupervisorCommand = (command: string): boolean => {
  const normalized = command.toLowerCase();
  return normalized.includes('aglit') && normalized.includes('--aglit-runtime-supervisor');
};

const isRecoveryGenerationId = (id: string): boolean => id.endsWith('-recovery');

const waitForPidsToExit = async (pids: number[], timeoutMs: number): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const alive = pids.filter(pid => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    });
    if (alive.length === 0) {
      return;
    }
    await sleep(100);
  }
};

const processPidIsAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const runtimeGenerationProcessIsAlive = (generation: RuntimeGeneration): boolean => {
  const pid = generation.pid;
  if (!pid || !processPidIsAlive(pid)) {
    return false;
  }
  const command = getCommandForPid(pid);
  const normalized = command.toLowerCase();
  if (!normalized.includes('aglit') || normalized.includes('--aglit-runtime-supervisor')) {
    return false;
  }
  const mainPortPids = listListeningPidsForPort(generation.mainPort);
  const remotePortPids = listListeningPidsForPort(generation.remotePort);
  return mainPortPids.includes(pid) || remotePortPids.includes(pid);
};

const healthSummaryChanged = (previous: RuntimeHealth | undefined, next: RuntimeHealth): boolean =>
  !previous ||
  previous.ok !== next.ok ||
  previous.mainOk !== next.mainOk ||
  previous.remoteOk !== next.remoteOk ||
  previous.error !== next.error;

const now = () => Date.now();

const jsonResponse = (res: http.ServerResponse, status: number, payload: unknown): void => {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(payload));
};

const readRequestBody = async (req: http.IncomingMessage): Promise<Record<string, unknown>> => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  if (chunks.length === 0) {
    return {};
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) {
    return {};
  }
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

const fetchOk = async (url: string, timeoutMs = HEALTH_TIMEOUT_MS): Promise<boolean> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  timeout.unref?.();
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
};

const fetchAnyOk = async (urls: string[], timeoutMs = HEALTH_TIMEOUT_MS): Promise<boolean> => {
  for (const url of urls) {
    if (await fetchOk(url, timeoutMs)) {
      return true;
    }
  }
  return false;
};

const fetchJson = async <T>(url: string, timeoutMs = HEALTH_TIMEOUT_MS): Promise<T | null> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  timeout.unref?.();
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      return null;
    }
    return (await response.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
};

const fetchStatus = async (
  url: string,
  timeoutMs = HEALTH_TIMEOUT_MS,
  headers: Record<string, string> = {}
): Promise<number | null> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  timeout.unref?.();
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json', ...headers },
    });
    return response.status;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
};

const isExpectedRemoteAuthProbeStatus = (status: number | null): boolean =>
  status === 200 || status === 401 || status === 403;

const isExpectedRemoteApiProbeStatus = (status: number | null): boolean =>
  status === 200 || status === 401 || status === 403;

const defaultAppPath = (): string => {
  const managedAppPath = (process.env.AGLIT_MANAGED_APP_PATH || '').trim();
  if (managedAppPath) {
    return managedAppPath;
  }
  const execPath = process.execPath || '';
  if (execPath.includes('.app/Contents/MacOS/')) {
    return path.resolve(execPath, '../../..');
  }
  return execPath;
};

const resolveExecutableFromMacBundle = (appPath: string): string => {
  const macOsDir = path.join(appPath, 'Contents', 'MacOS');
  const infoPlistPath = path.join(appPath, 'Contents', 'Info.plist');

  if (fs.existsSync(infoPlistPath)) {
    const result = spawnSync(
      '/usr/libexec/PlistBuddy',
      ['-c', 'Print :CFBundleExecutable', infoPlistPath],
      {
        encoding: 'utf8',
      }
    );
    const bundleExecutable = result.status === 0 ? result.stdout.trim() : '';
    if (bundleExecutable) {
      const executablePath = path.join(macOsDir, bundleExecutable);
      if (fs.existsSync(executablePath)) {
        return executablePath;
      }
    }
  }

  const productionExecutable = path.join(macOsDir, 'Aglit AI');
  if (fs.existsSync(productionExecutable)) {
    return productionExecutable;
  }

  try {
    for (const entry of fs.readdirSync(macOsDir)) {
      const executablePath = path.join(macOsDir, entry);
      try {
        fs.accessSync(executablePath, fs.constants.X_OK);
        return executablePath;
      } catch {
        // Keep looking for an executable bundle entry.
      }
    }
  } catch {
    // Fall through to the production executable path for a useful error message.
  }

  return productionExecutable;
};

const resolveAppExecutable = (appPath: string): string => {
  if (appPath.endsWith('.app')) {
    return resolveExecutableFromMacBundle(appPath);
  }
  return appPath;
};

export const shouldInstallManagedAppViaCanonicalPath = (
  _requestedAppPath: string,
  _canonicalAppPath: string
): boolean => {
  // Runtime generations are intentionally launched from their prepared app path.
  // Rewriting a staged bundle into the canonical LaunchAgent path can leave the
  // canonical path temporarily missing and make launchd report spawn failed.
  return false;
};

const extractRoutingKeys = (req: http.IncomingMessage): string[] => {
  const keys = new Set<string>();
  const rawUrl = req.url || '/';
  let parsed: URL;
  try {
    parsed = new URL(rawUrl, `http://${req.headers.host || '127.0.0.1'}`);
  } catch {
    parsed = new URL('/', 'http://127.0.0.1');
  }

  for (const param of ['sessionId', 'chatSessionId', 'streamId', 'webrtcSessionId', 'windowId']) {
    const value = parsed.searchParams.get(param)?.trim();
    if (value) {
      keys.add(`${param}:${value}`);
    }
  }

  const pathSegments = parsed.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  for (let index = 0; index < pathSegments.length; index += 1) {
    const segment = pathSegments[index];
    const next = pathSegments[index + 1];
    if (!next) {
      continue;
    }
    if (segment === 'chats') {
      keys.add(`sessionId:${next}`);
    } else if (segment === 'sessions') {
      keys.add(`webrtcSessionId:${next}`);
    } else if (segment === 'terminal-sessions') {
      keys.add(`windowId:${next}`);
    }
  }

  return [...keys];
};

const clonePublicState = (state: SupervisorState): SupervisorState => ({
  activeGenerationId: state.activeGenerationId,
  updatedAt: state.updatedAt,
  sessionPins: { ...state.sessionPins },
  generations: Object.fromEntries(
    Object.entries(state.generations).map(([id, generation]) => [
      id,
      {
        ...generation,
        lastHealth: generation.lastHealth ? { ...generation.lastHealth } : undefined,
      },
    ])
  ),
});

export class RuntimeGenerationSupervisor {
  private readonly host: string;
  private readonly stableRemotePort: number;
  private readonly appPath: string;
  private readonly statePath: string;
  private readonly children = new Map<string, ChildProcess>();
  private readonly server: http.Server;
  private tunnelProcess: ChildProcess | null = null;
  private reapTimer: NodeJS.Timeout | null = null;
  private activeRecoveryPromise: Promise<void> | null = null;
  private readonly generationHealthChecks = new Map<string, Promise<RuntimeHealth>>();
  private activeRestartAttempts: number[] = [];
  private isClosing = false;
  private state: SupervisorState = {
    activeGenerationId: null,
    generations: {},
    sessionPins: {},
    updatedAt: now(),
  };

  constructor(private readonly options: SupervisorOptions = {}) {
    this.host = options.host || process.env.REMOTE_ACCESS_HOST || '127.0.0.1';
    this.stableRemotePort =
      options.stableRemotePort ?? readIntEnv('REMOTE_ACCESS_SERVER_PORT', 49118);
    this.appPath = options.appPath || defaultAppPath();
    this.statePath = path.join(PathManager.getUserDataPath(), 'deploy', 'runtime-generations.json');
    this.loadState();
    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    this.server.on('upgrade', (req, socket, head) => {
      void this.handleUpgrade(req, socket as any, head);
    });
  }

  async start(): Promise<void> {
    await this.listenOnStablePort();

    if (this.options.startTunnel !== false) {
      this.startCloudflareTunnel();
    }

    if (this.options.autostartGeneration !== false && !this.getActiveGeneration()) {
      const generation = await this.spawnGeneration({
        id: `gen-${Date.now().toString(36)}`,
        appPath: this.appPath,
        mainPort:
          this.options.firstGenerationMainPort ??
          readIntEnv('AGLIT_RUNTIME_SUPERVISOR_FIRST_MAIN_PORT', DEFAULT_MAIN_PORT),
        remotePort:
          this.options.firstGenerationRemotePort ??
          readIntEnv('AGLIT_RUNTIME_SUPERVISOR_FIRST_REMOTE_PORT', DEFAULT_REMOTE_PORT),
      });
      await this.waitForGenerationReady(generation.id, PROMOTE_TIMEOUT_MS);
      await this.promoteGeneration(generation.id);
    }

    this.reapTimer = setInterval(() => {
      void this.reapDrainedGenerations();
    }, 10_000);
    this.reapTimer.unref?.();
  }

  private async listenOnStablePort(): Promise<void> {
    try {
      await this.listenOnce();
      return;
    } catch (error) {
      if (!isAddressInUseError(error)) {
        throw error;
      }
      const reclaimed = await this.reclaimStaleSupervisorPortOwner();
      if (!reclaimed) {
        throw error;
      }
      await this.listenOnce();
    }
  }

  private async listenOnce(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.stableRemotePort, this.host, () => {
        this.server.off('error', reject);
        console.log(`[DeploySupervisor] Listening on http://${this.host}:${this.stableRemotePort}`);
        resolve();
      });
    });
  }

  private async reclaimStaleSupervisorPortOwner(): Promise<boolean> {
    const stalePids = listListeningPidsForPort(this.stableRemotePort).filter(pid => {
      if (pid === process.pid) {
        return false;
      }
      return isAglitRuntimeSupervisorCommand(getCommandForPid(pid));
    });
    if (stalePids.length === 0) {
      return false;
    }

    console.warn(
      `[DeploySupervisor] Reclaiming stale runtime supervisor on ${this.host}:${this.stableRemotePort} (pids: ${stalePids.join(', ')})`
    );
    for (const pid of stalePids) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        // The process may have exited between discovery and termination.
      }
    }
    await waitForPidsToExit(stalePids, 1500);
    for (const pid of stalePids) {
      try {
        process.kill(pid, 0);
        process.kill(pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }
    await sleep(250);
    return true;
  }

  async focusActiveGeneration(): Promise<boolean> {
    const activeGeneration = this.getActiveGeneration();
    if (!activeGeneration) {
      return false;
    }
    const host = this.host === '0.0.0.0' ? '127.0.0.1' : this.host;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
    timeout.unref?.();
    try {
      const response = await fetch(`http://${host}:${activeGeneration.mainPort}/app/focus`, {
        method: 'POST',
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      return response.ok;
    } catch (error) {
      console.warn('[DeploySupervisor] Failed to focus active generation:', error);
      return false;
    } finally {
      clearTimeout(timeout);
    }
  }

  async close(): Promise<void> {
    this.isClosing = true;
    if (this.reapTimer) {
      clearInterval(this.reapTimer);
      this.reapTimer = null;
    }
    this.tunnelProcess?.kill('SIGTERM');
    for (const child of this.children.values()) {
      child.kill('SIGTERM');
    }
    await new Promise<void>(resolve => this.server.close(() => resolve()));
  }

  private loadState(): void {
    try {
      if (!fs.existsSync(this.statePath)) {
        return;
      }
      const parsed = JSON.parse(
        fs.readFileSync(this.statePath, 'utf8')
      ) as Partial<SupervisorState>;
      this.state = {
        activeGenerationId:
          typeof parsed.activeGenerationId === 'string' ? parsed.activeGenerationId : null,
        generations:
          parsed.generations && typeof parsed.generations === 'object' ? parsed.generations : {},
        sessionPins:
          parsed.sessionPins && typeof parsed.sessionPins === 'object' ? parsed.sessionPins : {},
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : now(),
      };
      let changed = false;
      for (const generation of Object.values(this.state.generations)) {
        if (generation.status === 'failed' || generation.status === 'stopped') {
          continue;
        }
        if (runtimeGenerationProcessIsAlive(generation)) {
          delete generation.lastError;
          delete generation.stoppedAt;
          changed = true;
          continue;
        }
        generation.status = 'failed';
        generation.lastError = 'Supervisor restarted without a live child process';
        generation.stoppedAt = now();
        generation.lastHealth = {
          ok: false,
          mainOk: false,
          remoteOk: false,
          checkedAt: now(),
          error: 'Supervisor restarted without a live child process',
        };
        changed = true;
      }
      for (const [key, generationId] of Object.entries(this.state.sessionPins)) {
        const pinned = this.state.generations[generationId];
        if (!pinned || pinned.status === 'failed' || pinned.status === 'stopped') {
          delete this.state.sessionPins[key];
          changed = true;
        }
      }
      const active = this.state.activeGenerationId
        ? this.state.generations[this.state.activeGenerationId]
        : null;
      if (!active || active.status === 'failed' || active.status === 'stopped') {
        this.state.activeGenerationId = null;
        changed = true;
      }
      if (changed) {
        this.persistState();
      }
    } catch (error) {
      console.warn('[DeploySupervisor] Failed to load generation state:', error);
    }
  }

  private persistState(): void {
    this.state.updatedAt = now();
    fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
    fs.writeFileSync(this.statePath, JSON.stringify(this.state, null, 2));
  }

  private getActiveGeneration(): RuntimeGeneration | null {
    const id = this.state.activeGenerationId;
    const generation = id ? (this.state.generations[id] ?? null) : null;
    return generation && generation.status !== 'failed' && generation.status !== 'stopped'
      ? generation
      : null;
  }

  private nextPortPair(): { mainPort: number; remotePort: number } {
    const baseMainPort = readIntEnv(
      'AGLIT_RUNTIME_SUPERVISOR_GENERATION_MAIN_PORT_BASE',
      DEFAULT_MAIN_PORT
    );
    const baseRemotePort = readIntEnv(
      'AGLIT_RUNTIME_SUPERVISOR_GENERATION_REMOTE_PORT_BASE',
      DEFAULT_REMOTE_PORT
    );
    const used = new Set<number>();
    for (const generation of Object.values(this.state.generations)) {
      if (
        (generation.status === 'stopped' || generation.status === 'failed') &&
        !this.children.has(generation.id)
      ) {
        continue;
      }
      used.add(generation.mainPort);
      used.add(generation.remotePort);
    }
    for (let offset = 0; offset < 40; offset += 1) {
      const mainPort = baseMainPort + offset * GENERATION_PORT_STRIDE;
      const remotePort = baseRemotePort + offset * GENERATION_PORT_STRIDE;
      if (!used.has(mainPort) && !used.has(remotePort)) {
        return { mainPort, remotePort };
      }
    }
    throw new Error('No free supervised generation port pair available');
  }

  private async spawnGeneration(options: {
    id?: string;
    appPath: string;
    mainPort?: number;
    remotePort?: number;
  }): Promise<RuntimeGeneration> {
    const ports =
      options.mainPort && options.remotePort
        ? { mainPort: options.mainPort, remotePort: options.remotePort }
        : this.nextPortPair();
    const id = options.id || `gen-${Date.now().toString(36)}`;
    const appPath = options.appPath || this.appPath;
    const executablePath = resolveAppExecutable(appPath);
    if (!fs.existsSync(executablePath)) {
      throw new Error(`Generation executable does not exist: ${executablePath}`);
    }
    const args = process.argv.filter(
      arg => arg !== '--aglit-runtime-supervisor' && arg !== '--aglit-managed-start-hidden'
    );
    const shouldStartHidden =
      readBoolEnv('AGLIT_MANAGED_DEVICE') ||
      readBoolEnv('AGLIT_MANAGED_START_HIDDEN') ||
      process.argv.includes('--aglit-managed-start-hidden');
    if (shouldStartHidden) {
      args.push('--aglit-managed-start-hidden');
    }
    const child = spawn(executablePath, args.slice(1), {
      cwd: path.dirname(executablePath),
      env: {
        ...process.env,
        AGLIT_SUPERVISED_GENERATION: '1',
        ...(shouldStartHidden
          ? {
              AGLIT_MANAGED_DEVICE: process.env.AGLIT_MANAGED_DEVICE || '1',
              AGLIT_MANAGED_START_HIDDEN: process.env.AGLIT_MANAGED_START_HIDDEN || '1',
            }
          : {}),
        AGLIT_DISABLE_TASK_SCHEDULER: '1',
        AGLIT_DISABLE_SLACK_SOCKET_MODE: '1',
        AGLIT_DISABLE_EVALUATION_PUBLISHER: '1',
        AGLIT_DEPLOY_GENERATION_ID: id,
        AGLIT_ALLOW_MULTIPLE_INSTANCES: '1',
        AGLIT_MANAGED_APP_PATH: appPath,
        AGLIT_RUNTIME_SUPERVISOR_HOST: this.host === '0.0.0.0' ? '127.0.0.1' : this.host,
        AGLIT_RUNTIME_SUPERVISOR_PORT: String(this.stableRemotePort),
        SERVER_PORT: String(ports.mainPort),
        REMOTE_ACCESS_SERVER_PORT: String(ports.remotePort),
        REMOTE_CHAT_PORT: String(ports.remotePort + 1),
        REMOTE_WEBHOOK_PORT: String(ports.remotePort + 2),
        ELECTRON_BRIDGE_PORT: String(ports.remotePort + 3),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stderr?.setEncoding('utf8');
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', chunk => {
      String(chunk)
        .split(/\r?\n/)
        .filter(Boolean)
        .forEach(line => console.log(`[DeploySupervisor:${id}] ${line}`));
    });
    child.stderr?.on('data', chunk => {
      String(chunk)
        .split(/\r?\n/)
        .filter(Boolean)
        .forEach(line => console.warn(`[DeploySupervisor:${id}] ${line}`));
    });
    child.on('exit', (code, signal) => this.handleGenerationExit(id, code, signal));
    child.on('error', error => {
      const generation = this.state.generations[id];
      if (generation && generation.status !== 'stopped') {
        generation.status = 'failed';
        generation.stoppedAt = now();
        generation.lastError = `child spawn error: ${error.message}`;
        this.persistState();
      }
      this.children.delete(id);
    });

    const generation: RuntimeGeneration = {
      id,
      appPath,
      mainPort: ports.mainPort,
      remotePort: ports.remotePort,
      pid: child.pid,
      status: 'starting',
      startedAt: now(),
    };
    this.children.set(id, child);
    this.state.generations[id] = generation;
    this.persistState();
    return generation;
  }

  private handleGenerationExit(
    id: string,
    code: number | null,
    signal: NodeJS.Signals | null
  ): void {
    const generation = this.state.generations[id];
    const wasActive = this.state.activeGenerationId === id;
    const shouldRecover =
      Boolean(generation) &&
      wasActive &&
      !this.isClosing &&
      generation?.status !== 'stopped' &&
      generation?.status !== 'failed';

    if (generation && generation.status !== 'stopped') {
      generation.status = code === 0 ? 'stopped' : 'failed';
      generation.stoppedAt = now();
      generation.lastError = `child exited code=${code ?? 'null'} signal=${signal ?? 'null'}`;
      if (wasActive) {
        this.state.activeGenerationId = null;
      }
      this.persistState();
    }
    this.children.delete(id);

    if (shouldRecover && generation) {
      void this.recoverActiveGenerationAfterExit(generation);
    }
  }

  private recordActiveRestartAttempt(): boolean {
    const cutoff = now() - ACTIVE_GENERATION_RESTART_WINDOW_MS;
    this.activeRestartAttempts = this.activeRestartAttempts.filter(
      timestamp => timestamp >= cutoff
    );
    if (this.activeRestartAttempts.length >= ACTIVE_GENERATION_RESTART_LIMIT) {
      return false;
    }
    this.activeRestartAttempts.push(now());
    return true;
  }

  private async recoverActiveGenerationAfterExit(
    failedGeneration: RuntimeGeneration
  ): Promise<void> {
    return this.recoverActiveGeneration(failedGeneration, 'exited');
  }

  private async recoverActiveGenerationAfterHealthFailure(
    failedGeneration: RuntimeGeneration,
    health: RuntimeHealth
  ): Promise<void> {
    if (this.state.activeGenerationId !== failedGeneration.id) {
      return;
    }
    failedGeneration.lastHealth = health;
    return this.replaceActiveGenerationAfterHealthFailure(
      failedGeneration,
      `health check failed: ${health.error || 'main or remote health check failed'}`
    );
  }

  private async replaceActiveGenerationAfterHealthFailure(
    degradedGeneration: RuntimeGeneration,
    reason: string
  ): Promise<void> {
    if (this.isClosing) {
      return;
    }
    if (this.activeRecoveryPromise) {
      return this.activeRecoveryPromise;
    }

    this.activeRecoveryPromise = (async () => {
      const currentActive = this.getActiveGeneration();
      if (currentActive?.id !== degradedGeneration.id) {
        return;
      }
      if (isRecoveryGenerationId(degradedGeneration.id)) {
        console.warn(
          `[DeploySupervisor] Active recovery generation ${degradedGeneration.id} ${reason}; leaving it active instead of starting another recovery`
        );
        return;
      }
      const existingRecovery = this.getLiveRecoveryGeneration(degradedGeneration.id);
      if (existingRecovery) {
        console.warn(
          `[DeploySupervisor] Active generation ${degradedGeneration.id} ${reason}; recovery ${existingRecovery.id} is already ${existingRecovery.status}`
        );
        return;
      }
      if (!this.recordActiveRestartAttempt()) {
        console.warn(
          `[DeploySupervisor] Active generation ${degradedGeneration.id} ${reason}; restart limit reached`
        );
        return;
      }

      console.warn(
        `[DeploySupervisor] Active generation ${degradedGeneration.id} ${reason}; starting replacement without killing active sessions`
      );

      const replacement = await this.spawnGeneration({
        id: `gen-${Date.now().toString(36)}-recovery`,
        appPath: degradedGeneration.appPath || this.appPath,
      });
      await this.waitForGenerationReady(replacement.id, PROMOTE_TIMEOUT_MS);
      await this.promoteGeneration(replacement.id);
      console.warn(
        `[DeploySupervisor] Replaced degraded active generation ${degradedGeneration.id} with ${replacement.id}; old generation is draining`
      );
    })()
      .catch(error => {
        console.warn('[DeploySupervisor] Failed to replace degraded active generation:', error);
      })
      .finally(() => {
        this.activeRecoveryPromise = null;
      });

    return this.activeRecoveryPromise;
  }

  private async recoverActiveGeneration(
    failedGeneration: RuntimeGeneration,
    reason: string
  ): Promise<void> {
    if (this.isClosing) {
      return;
    }
    if (this.activeRecoveryPromise) {
      return this.activeRecoveryPromise;
    }

    this.activeRecoveryPromise = (async () => {
      const existingRecovery = this.getLiveRecoveryGeneration(failedGeneration.id);
      if (existingRecovery) {
        console.warn(
          `[DeploySupervisor] Active generation ${failedGeneration.id} ${reason}; recovery ${existingRecovery.id} is already ${existingRecovery.status}`
        );
        return;
      }
      if (!this.recordActiveRestartAttempt()) {
        console.warn(
          `[DeploySupervisor] Active generation ${failedGeneration.id} ${reason}; restart limit reached`
        );
        return;
      }

      console.warn(
        `[DeploySupervisor] Active generation ${failedGeneration.id} ${reason}; restarting from ${failedGeneration.appPath}`
      );

      const current = this.getActiveGeneration();
      if (current?.id === failedGeneration.id) {
        failedGeneration.status = 'failed';
        failedGeneration.stoppedAt = now();
        failedGeneration.lastError = `active generation ${reason}`;
        this.state.activeGenerationId = null;
        for (const [key, generationId] of Object.entries(this.state.sessionPins)) {
          if (generationId === failedGeneration.id) {
            delete this.state.sessionPins[key];
          }
        }
        this.persistState();
      }

      const child = this.children.get(failedGeneration.id);
      const childPid = child?.pid || failedGeneration.pid;
      if (child) {
        child.kill('SIGTERM');
      }
      if (childPid) {
        await waitForPidsToExit([childPid], ACTIVE_GENERATION_RESTART_DELAY_MS);
        try {
          process.kill(childPid, 0);
          process.kill(childPid, 'SIGKILL');
          await waitForPidsToExit([childPid], 1000);
        } catch {
          // The process exited before escalation.
        }
      } else {
        await new Promise(resolve => setTimeout(resolve, ACTIVE_GENERATION_RESTART_DELAY_MS));
      }
      this.children.delete(failedGeneration.id);

      if (this.isClosing || this.getActiveGeneration()) {
        return;
      }

      const replacement = await this.spawnGeneration({
        id: `gen-${Date.now().toString(36)}-recovery`,
        appPath: failedGeneration.appPath || this.appPath,
        mainPort: failedGeneration.mainPort,
        remotePort: failedGeneration.remotePort,
      });
      await this.waitForGenerationReady(replacement.id, PROMOTE_TIMEOUT_MS);
      await this.promoteGeneration(replacement.id);
      console.warn(
        `[DeploySupervisor] Restarted active generation ${failedGeneration.id} as ${replacement.id}`
      );
    })()
      .catch(error => {
        console.warn('[DeploySupervisor] Failed to restart active generation:', error);
      })
      .finally(() => {
        this.activeRecoveryPromise = null;
      });

    return this.activeRecoveryPromise;
  }

  private movePathReplacing(sourcePath: string, destinationPath: string): void {
    fs.rmSync(destinationPath, { recursive: true, force: true });
    try {
      fs.renameSync(sourcePath, destinationPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code !== 'EXDEV') {
        throw error;
      }
      fs.cpSync(sourcePath, destinationPath, { recursive: true });
      fs.rmSync(sourcePath, { recursive: true, force: true });
    }
  }

  private getLiveRecoveryGeneration(excludeId?: string): RuntimeGeneration | null {
    for (const generation of Object.values(this.state.generations)) {
      if (excludeId && generation.id === excludeId) {
        continue;
      }
      if (!isRecoveryGenerationId(generation.id)) {
        continue;
      }
      if (generation.status === 'stopped' || generation.status === 'failed') {
        continue;
      }
      if (
        this.children.has(generation.id) ||
        !generation.pid ||
        processPidIsAlive(generation.pid)
      ) {
        return generation;
      }
    }
    return null;
  }

  private prepareGenerationAppPath(
    requestedAppPath: string,
    generationId: string
  ): PreparedGenerationApp {
    if (!shouldInstallManagedAppViaCanonicalPath(requestedAppPath, this.appPath)) {
      return {
        appPath: requestedAppPath,
        commit: () => {},
        rollback: () => {},
      };
    }

    const deployRoot = path.join(path.dirname(this.appPath), '.aglit-deploys');
    const backupRoot = path.join(deployRoot, 'backups');
    const safeGenerationId = generationId.replace(/[^A-Za-z0-9._-]+/g, '-');
    const incomingPath = path.join(deployRoot, `${safeGenerationId}.canonical-incoming`);
    const backupPath = path.join(backupRoot, `Aglit AI-${safeGenerationId}.pre-promote.app`);
    fs.mkdirSync(backupRoot, { recursive: true });
    fs.rmSync(incomingPath, { recursive: true, force: true });
    fs.rmSync(backupPath, { recursive: true, force: true });

    this.movePathReplacing(requestedAppPath, incomingPath);
    if (fs.existsSync(this.appPath)) {
      this.movePathReplacing(this.appPath, backupPath);
    }
    this.movePathReplacing(incomingPath, this.appPath);

    let committed = false;
    return {
      appPath: this.appPath,
      commit: () => {
        committed = true;
        fs.rmSync(backupPath, { recursive: true, force: true });
      },
      rollback: () => {
        if (committed) {
          return;
        }
        fs.rmSync(this.appPath, { recursive: true, force: true });
        if (fs.existsSync(backupPath)) {
          this.movePathReplacing(backupPath, this.appPath);
        }
        fs.rmSync(incomingPath, { recursive: true, force: true });
      },
    };
  }

  private async checkGenerationHealth(generation: RuntimeGeneration): Promise<RuntimeHealth> {
    const existing = this.generationHealthChecks.get(generation.id);
    if (existing) {
      return existing;
    }

    const probe = (async (): Promise<RuntimeHealth> => {
      const [mainOk, remoteOk] = await Promise.all([
        fetchOk(`http://127.0.0.1:${generation.mainPort}/health`),
        fetchAnyOk([
          `http://127.0.0.1:${generation.remotePort}/remote-access/api/health?minimal=1`,
          `http://127.0.0.1:${generation.remotePort}/health`,
        ]),
      ]);
      const health: RuntimeHealth = {
        ok: mainOk && remoteOk,
        mainOk,
        remoteOk,
        checkedAt: now(),
        ...(mainOk && remoteOk ? {} : { error: 'main or remote health check failed' }),
      };
      const previousHealth = generation.lastHealth;
      const previousStatus = generation.status;
      generation.lastHealth = health;
      if (health.ok && generation.status === 'starting') {
        generation.status = 'ready';
      }
      if (healthSummaryChanged(previousHealth, health) || previousStatus !== generation.status) {
        this.persistState();
      }
      if (
        !health.ok &&
        this.state.activeGenerationId === generation.id &&
        generation.status !== 'starting'
      ) {
        void this.recoverActiveGenerationAfterHealthFailure(generation, health);
      }
      return health;
    })();

    this.generationHealthChecks.set(generation.id, probe);
    try {
      return await probe;
    } finally {
      if (this.generationHealthChecks.get(generation.id) === probe) {
        this.generationHealthChecks.delete(generation.id);
      }
    }
  }

  private async waitForGenerationReady(id: string, timeoutMs: number): Promise<RuntimeGeneration> {
    const deadline = now() + timeoutMs;
    const generation = this.state.generations[id];
    if (!generation) {
      throw new Error(`Generation not found: ${id}`);
    }
    while (now() < deadline) {
      const health = await this.checkGenerationHealth(generation);
      if (health.ok) {
        return generation;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    generation.status = 'failed';
    generation.lastError = 'Generation did not become healthy before timeout';
    this.children.get(id)?.kill('SIGTERM');
    this.persistState();
    throw new Error(generation.lastError);
  }

  private failGeneration(id: string, error: unknown): RuntimeGeneration | null {
    const generation = this.state.generations[id];
    if (!generation) {
      return null;
    }
    generation.status = 'failed';
    generation.stoppedAt = now();
    generation.lastError = error instanceof Error ? error.message : String(error);
    this.children.get(id)?.kill('SIGTERM');
    if (this.state.activeGenerationId === id) {
      this.state.activeGenerationId = null;
    }
    for (const [key, generationId] of Object.entries(this.state.sessionPins)) {
      if (generationId === id) {
        delete this.state.sessionPins[key];
      }
    }
    this.persistState();
    return generation;
  }

  private async terminateGenerationProcess(generation: RuntimeGeneration): Promise<void> {
    const child = this.children.get(generation.id);
    const childPid = child?.pid || generation.pid;
    if (child) {
      try {
        child.kill('SIGTERM');
      } catch {
        // The process may have exited between status refreshes.
      }
    } else if (childPid) {
      try {
        process.kill(childPid, 'SIGTERM');
      } catch {
        // Already gone.
      }
    }

    if (childPid) {
      await waitForPidsToExit([childPid], 2_000);
      try {
        process.kill(childPid, 0);
        process.kill(childPid, 'SIGKILL');
        await waitForPidsToExit([childPid], 1_000);
      } catch {
        // Already gone.
      }
    } else {
      await sleep(100);
    }

    this.children.delete(generation.id);
  }

  private async pinActiveDrainSessionsToGeneration(generation: RuntimeGeneration): Promise<void> {
    const drainStatus = await this.getDrainStatus(generation);
    const activeSessionIds = Array.isArray(drainStatus?.activeSessionIds)
      ? drainStatus.activeSessionIds
      : [];
    let pinned = 0;
    for (const sessionId of activeSessionIds) {
      for (const key of buildRuntimeGenerationPinKeys(sessionId)) {
        if (this.state.sessionPins[key] !== generation.id) {
          this.state.sessionPins[key] = generation.id;
          pinned += 1;
        }
      }
    }
    if (pinned > 0) {
      console.log(
        `[DeploySupervisor] Pinned ${pinned} active routing keys to draining generation ${generation.id}`
      );
    }
  }

  private async promoteGeneration(id: string): Promise<void> {
    const next = this.state.generations[id];
    if (!next) {
      throw new Error(`Generation not found: ${id}`);
    }
    const previous = this.getActiveGeneration();
    if (previous && previous.id !== id && previous.status !== 'stopped') {
      await this.pinActiveDrainSessionsToGeneration(previous);
      previous.status = 'draining';
      previous.drainingSince = now();
    }
    next.status = 'ready';
    next.promotedAt = now();
    this.state.activeGenerationId = id;
    this.persistState();
  }

  private async promoteGenerationWithRollback(id: string): Promise<void> {
    const previousId = this.state.activeGenerationId;
    await this.verifyCandidateGenerationRouting(id, CANDIDATE_VERIFY_TIMEOUT_MS);
    await this.promoteGeneration(id);
    try {
      await this.verifyActiveGenerationRouting(id, ROUTED_VERIFY_TIMEOUT_MS);
    } catch (error) {
      const previous = previousId ? this.state.generations[previousId] : null;
      if (previous && previous.status !== 'stopped' && previous.status !== 'failed') {
        try {
          const previousHealth = await this.checkGenerationHealth(previous);
          if (previousHealth.ok) {
            await this.promoteGeneration(previous.id);
          } else if (this.state.activeGenerationId === id) {
            previous.status = 'ready';
            previous.drainingSince = undefined;
            this.state.activeGenerationId = previous.id;
            this.persistState();
          }
        } catch (rollbackError) {
          console.warn(
            '[DeploySupervisor] Failed to rollback to previous generation:',
            rollbackError
          );
          if (this.state.activeGenerationId === id) {
            previous.status = 'ready';
            previous.drainingSince = undefined;
            this.state.activeGenerationId = previous.id;
            this.persistState();
          }
        }
      }
      const failed = this.state.generations[id];
      if (failed) {
        this.failGeneration(
          id,
          error instanceof Error ? error : new Error(`Routed verification failed: ${String(error)}`)
        );
      }
      throw error;
    }
  }

  private async verifyCandidateGenerationRouting(id: string, timeoutMs: number): Promise<void> {
    const generation = this.state.generations[id];
    if (!generation) {
      throw new Error(`Generation not found: ${id}`);
    }

    const deadline = now() + timeoutMs;
    let lastError = 'unknown';
    while (now() < deadline) {
      const health = await this.checkGenerationHealth(generation);
      if (!health.ok) {
        lastError = health.error || 'candidate health failed';
        await new Promise(resolve => setTimeout(resolve, 1000));
        continue;
      }

      const authUrl =
        `http://127.0.0.1:${generation.remotePort}/remote-access/api/auth` +
        '?workspaceId=probe&deviceId=probe-device&mode=chat&agentId=root-agent';
      const probeHeaders = { Host: 'probe-device-api.aglit.ai' };
      const authStatus = await fetchStatus(authUrl, 5000, probeHeaders);
      const settingsStatus = await fetchStatus(
        `http://127.0.0.1:${generation.remotePort}/remote-access/api/system/settings`,
        5000,
        probeHeaders
      );
      const drainStatus = await fetchStatus(
        `http://127.0.0.1:${generation.remotePort}/__aglit/runtime/drain-status`,
        5000,
        probeHeaders
      );
      if (
        isExpectedRemoteAuthProbeStatus(authStatus) &&
        isExpectedRemoteApiProbeStatus(settingsStatus) &&
        drainStatus === 200
      ) {
        return;
      }

      lastError = `candidate route probes returned auth=${authStatus ?? 'no response'} settings=${
        settingsStatus ?? 'no response'
      } drain=${drainStatus ?? 'no response'}`;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    throw new Error(`Generation ${id} did not pass candidate verification: ${lastError}`);
  }

  private async verifyActiveGenerationRouting(id: string, timeoutMs: number): Promise<void> {
    const deadline = now() + timeoutMs;
    let lastError = 'unknown';
    while (now() < deadline) {
      const active = this.getActiveGeneration();
      if (active?.id !== id) {
        lastError = `active generation is ${active?.id ?? 'none'}, expected ${id}`;
        await new Promise(resolve => setTimeout(resolve, 1000));
        continue;
      }

      const healthOk = await fetchOk(`http://127.0.0.1:${this.stableRemotePort}/health`);
      if (!healthOk) {
        lastError = 'stable supervisor health failed';
        await new Promise(resolve => setTimeout(resolve, 1000));
        continue;
      }

      const authUrl =
        `http://127.0.0.1:${this.stableRemotePort}/remote-access/api/auth` +
        '?workspaceId=probe&deviceId=probe-device&mode=chat&agentId=root-agent';
      const probeHeaders = { Host: 'probe-device-api.aglit.ai' };
      const authStatus = await fetchStatus(authUrl, 5000, probeHeaders);
      const settingsStatus = await fetchStatus(
        `http://127.0.0.1:${this.stableRemotePort}/remote-access/api/system/settings`,
        5000,
        probeHeaders
      );
      const drainStatus = await fetchStatus(
        `http://127.0.0.1:${this.stableRemotePort}/__aglit/runtime/drain-status`,
        5000,
        probeHeaders
      );
      if (
        isExpectedRemoteAuthProbeStatus(authStatus) &&
        isExpectedRemoteApiProbeStatus(settingsStatus) &&
        drainStatus === 200
      ) {
        return;
      }

      lastError = `stable route probes returned auth=${authStatus ?? 'no response'} settings=${
        settingsStatus ?? 'no response'
      } drain=${drainStatus ?? 'no response'}`;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    throw new Error(`Generation ${id} did not pass stable routed verification: ${lastError}`);
  }

  private startCloudflareTunnel(): void {
    try {
      const provider = new TryCloudflareTunnelProvider();
      if (!provider.isSupported()) {
        return;
      }
      const deviceId =
        process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() ||
        process.env.AGLIT_MANAGED_DEVICE_ID?.trim();
      this.tunnelProcess = provider.spawnTunnel({
        localPort: this.stableRemotePort,
        targetHost: `http://127.0.0.1:${this.stableRemotePort}`,
        metadata: {
          purpose: 'user-remote-access',
          ...(deviceId ? { deviceId } : {}),
        },
      } as any);
    } catch (error) {
      console.warn('[DeploySupervisor] Failed to start Cloudflare connector:', error);
    }
  }

  private selectGeneration(req: http.IncomingMessage): RuntimeGeneration | null {
    const keys = extractRoutingKeys(req);
    for (const key of keys) {
      const generationId = this.state.sessionPins[key];
      const pinned = generationId ? this.state.generations[generationId] : null;
      if (pinned && pinned.status !== 'stopped' && pinned.status !== 'failed') {
        return pinned;
      }
    }

    const active = this.getActiveGeneration();
    if (active && active.status !== 'stopped' && active.status !== 'failed') {
      for (const key of keys) {
        this.state.sessionPins[key] = active.id;
      }
      if (keys.length > 0) {
        this.persistState();
      }
      return active;
    }

    return null;
  }

  private async handleControlRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    const method = req.method || 'GET';
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    if (method === 'GET' && url.pathname === `${CONTROL_PREFIX}/status`) {
      jsonResponse(res, 200, { success: true, supervisor: clonePublicState(this.state) });
      return;
    }
    if (method === 'POST' && url.pathname === `${CONTROL_PREFIX}/promote`) {
      const body = await readRequestBody(req);
      const appPath =
        typeof body.appPath === 'string' && body.appPath.trim()
          ? body.appPath.trim()
          : this.appPath;
      let generation: RuntimeGeneration | null = null;
      let preparedApp: PreparedGenerationApp | null = null;
      try {
        const generationId =
          typeof body.generationId === 'string' && body.generationId.trim()
            ? body.generationId.trim()
            : `gen-${Date.now().toString(36)}`;
        preparedApp = this.prepareGenerationAppPath(appPath, generationId);
        generation = await this.spawnGeneration({
          id: generationId,
          appPath: preparedApp.appPath,
        });
        await this.waitForGenerationReady(generation.id, PROMOTE_TIMEOUT_MS);
        await this.promoteGenerationWithRollback(generation.id);
        preparedApp.commit();
        jsonResponse(res, 200, {
          success: true,
          generation: this.state.generations[generation.id],
        });
      } catch (error) {
        const failedGeneration = generation ? this.failGeneration(generation.id, error) : null;
        preparedApp?.rollback();
        jsonResponse(res, 500, {
          success: false,
          error: 'Generation promotion failed; active generation was preserved',
          generation: failedGeneration,
          activeGenerationId: this.state.activeGenerationId,
          message: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }
    if (method === 'POST' && url.pathname === `${CONTROL_PREFIX}/rollback`) {
      const body = await readRequestBody(req);
      const generationId =
        typeof body.generationId === 'string' && body.generationId.trim()
          ? body.generationId.trim()
          : '';
      const generation = generationId ? this.state.generations[generationId] : null;
      if (!generation || generation.status === 'stopped' || generation.status === 'failed') {
        jsonResponse(res, 404, {
          success: false,
          error: 'Generation is not available for rollback',
        });
        return;
      }
      const health = await this.checkGenerationHealth(generation);
      if (!health.ok) {
        jsonResponse(res, 409, {
          success: false,
          error: 'Rollback generation is not healthy',
          health,
        });
        return;
      }
      await this.promoteGeneration(generation.id);
      jsonResponse(res, 200, { success: true, generation: this.state.generations[generation.id] });
      return;
    }
    if (method === 'POST' && url.pathname === `${CONTROL_PREFIX}/reap`) {
      const body = await readRequestBody(req);
      await this.reapDrainedGenerations(body.force === true);
      jsonResponse(res, 200, { success: true, supervisor: clonePublicState(this.state) });
      return;
    }
    jsonResponse(res, 404, { success: false, error: 'Unknown supervisor control route' });
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    if (url.pathname === '/health' || url.pathname === '/remote-access/api/health') {
      const active = this.getActiveGeneration();
      let generationHealth = active?.lastHealth ?? null;
      if (active && !generationHealth) {
        generationHealth = await this.checkGenerationHealth(active).catch(error => {
          console.warn('[DeploySupervisor] Health refresh failed:', error);
          return active.lastHealth ?? null;
        });
      } else if (
        active &&
        generationHealth &&
        now() - generationHealth.checkedAt > SUPERVISOR_HEALTH_REFRESH_MS
      ) {
        void this.checkGenerationHealth(active).catch(error => {
          console.warn('[DeploySupervisor] Background health refresh failed:', error);
        });
      }
      const healthy = Boolean(generationHealth?.ok);
      jsonResponse(res, healthy ? 200 : 503, {
        status: healthy ? 'ok' : 'unavailable',
        server: 'deploy-supervisor',
        activeGenerationId: active?.id ?? null,
        generationHealth,
        timestamp: new Date().toISOString(),
      });
      return;
    }
    if (url.pathname.startsWith(CONTROL_PREFIX)) {
      await this.handleControlRequest(req, res);
      return;
    }

    const generation = this.selectGeneration(req);
    if (!generation) {
      jsonResponse(res, 503, {
        error: 'runtime_unavailable',
        message: 'No healthy runtime generation is available',
      });
      return;
    }
    this.proxyHttp(req, res, generation);
  }

  private proxyHttp(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    generation: RuntimeGeneration
  ): void {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const targetPort = url.pathname.startsWith('/system/')
      ? generation.mainPort
      : generation.remotePort;
    const headers = { ...req.headers, host: `127.0.0.1:${targetPort}` };
    const upstream = http.request(
      {
        host: '127.0.0.1',
        port: targetPort,
        method: req.method,
        path: req.url,
        headers,
      },
      upstreamRes => {
        res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
        upstreamRes.pipe(res);
      }
    );
    let responded = false;
    upstream.on('response', () => {
      responded = true;
    });
    upstream.setTimeout(15_000, () => {
      upstream.destroy(new Error('generation proxy timed out'));
    });
    upstream.on('error', error => {
      if (res.destroyed || res.headersSent) {
        res.destroy(error);
        return;
      }
      jsonResponse(res, responded ? 502 : 504, {
        error: 'generation_proxy_error',
        generationId: generation.id,
        message: error.message,
      });
    });
    res.on('close', () => {
      if (!res.writableEnded) {
        upstream.destroy();
      }
    });
    req.pipe(upstream);
  }

  private async handleUpgrade(
    req: http.IncomingMessage,
    socket: NodeJS.ReadWriteStream & { destroy?: () => void },
    head: Buffer
  ): Promise<void> {
    const generation = this.selectGeneration(req);
    if (!generation) {
      socket.destroy?.();
      return;
    }
    const upstream = http.request({
      host: '127.0.0.1',
      port: generation.remotePort,
      method: req.method,
      path: req.url,
      headers: { ...req.headers, host: `127.0.0.1:${generation.remotePort}` },
    });
    upstream.on('upgrade', (upstreamRes, upstreamSocket, upstreamHead) => {
      socket.write(
        `HTTP/${upstreamRes.httpVersion} ${upstreamRes.statusCode} ${upstreamRes.statusMessage}\r\n`
      );
      for (const [key, value] of Object.entries(upstreamRes.headers)) {
        if (Array.isArray(value)) {
          value.forEach(entry => socket.write(`${key}: ${entry}\r\n`));
        } else if (value !== undefined) {
          socket.write(`${key}: ${value}\r\n`);
        }
      }
      socket.write('\r\n');
      if (upstreamHead.length > 0) {
        socket.write(upstreamHead);
      }
      if (head.length > 0) {
        upstreamSocket.write(head);
      }
      upstreamSocket.pipe(socket);
      socket.pipe(upstreamSocket);
    });
    upstream.on('error', () => socket.destroy?.());
    upstream.end();
  }

  private async getDrainStatus(generation: RuntimeGeneration): Promise<RuntimeDrainStatus | null> {
    return fetchJson<RuntimeDrainStatus>(
      `http://127.0.0.1:${generation.remotePort}/__aglit/runtime/drain-status`
    );
  }

  private async reapDrainedGenerations(force = false): Promise<void> {
    const activeId = this.state.activeGenerationId;
    for (const generation of Object.values(this.state.generations)) {
      if (
        generation.id !== activeId &&
        (generation.status === 'stopped' || generation.status === 'failed') &&
        (this.children.has(generation.id) || (generation.pid && processPidIsAlive(generation.pid)))
      ) {
        await this.terminateGenerationProcess(generation);
        generation.stoppedAt ??= now();
        continue;
      }
      if (generation.id === activeId || generation.status !== 'draining') {
        continue;
      }
      const drainStatus = await this.getDrainStatus(generation);
      const drainingFor =
        now() - (generation.drainingSince ?? generation.promotedAt ?? generation.startedAt);
      if (!force && !drainStatus && drainingFor < DRAIN_MAX_TTL_MS) {
        continue;
      }
      const activeCount = drainStatus
        ? drainStatus.activeProviderInvocations +
          drainStatus.activeTerminalSessions +
          drainStatus.activeWebRtcSessions
        : 0;
      if (!force && activeCount > 0 && drainingFor < DRAIN_MAX_TTL_MS) {
        continue;
      }
      if (!force && drainingFor < DRAIN_IDLE_TTL_MS) {
        continue;
      }
      await this.terminateGenerationProcess(generation);
      generation.status = 'stopped';
      generation.stoppedAt = now();
      for (const [key, generationId] of Object.entries(this.state.sessionPins)) {
        if (generationId === generation.id) {
          delete this.state.sessionPins[key];
        }
      }
    }
    this.persistState();
  }
}

export async function startRuntimeGenerationSupervisor(
  options: SupervisorOptions = {}
): Promise<RuntimeGenerationSupervisor> {
  const supervisor = new RuntimeGenerationSupervisor(options);
  await supervisor.start();
  return supervisor;
}
