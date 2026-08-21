/**
 * Shared test harness for integration tests that execute tools via the API.
 *
 * Usage:
 *   import { TestHarness } from './tool-test-harness';
 *
 *   const harness = new TestHarness();
 *   await harness.ensureServerAvailable();
 *   const agent = await harness.createTestAgent({
 *     name: 'My Test Agent',
 *     toolIds: ['p1_browser', 'p1_terminal'],
 *   });
 *
 *   // Typed execution - args are validated at compile time
 *   const result = await harness.executeTool('p1_browser', { action: 'navigate', url: 'https://example.com' }, agent.id);
 *
 *   // For tools without schemas, use the untyped overload
 *   const result2 = await harness.executeToolUntyped('custom_tool', { foo: 'bar' }, agent.id);
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';

import type { ToolResultWithMeta } from '@aglit-ai/sdk';
import type {
  ToolInput,
  TypedToolExecutionArguments,
  TypedToolId,
} from '@aglit-ai/types';

const DEFAULT_HEALTH_CHECK_TIMEOUT_MS = 2000;
const DEFAULT_SERVER_ATTEMPTS = 3;
const DEFAULT_SERVER_DELAY_MS = 1000;
const STRICT_SERVER_ENV = 'AGLIT_E2E_STRICT_SERVER';
const IPC_HEALTH_ENV = 'AGLIT_E2E_IPC_HEALTH';
const ROOT_AGENT_ID = 'root-agent';
const DEFAULT_ELECTRON_BRIDGE_PORTS = ['49221', '49121'];

let cachedElectronBridgeBaseUrl: string | null | undefined;

function readBooleanEnv(name: string, defaultValue: boolean): boolean {
  const raw = process.env[name];
  if (typeof raw !== 'string') {
    return defaultValue;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on') {
    return true;
  }
  if (normalized === '0' || normalized === 'false' || normalized === 'no' || normalized === 'off') {
    return false;
  }
  return defaultValue;
}

const testingPackageDir = (() => {
  if (typeof __dirname === 'string' && fs.existsSync(path.join(__dirname, '..', 'package.json'))) {
    return path.resolve(__dirname, '..');
  }

  const cwdCandidates = [
    path.join(process.cwd(), 'packages', 'testing'),
    path.join(process.cwd(), 'testing'),
    path.resolve(process.cwd(), '..', 'testing'),
  ];
  for (const candidate of cwdCandidates) {
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
      return candidate;
    }
  }

  return process.cwd();
})();

// Always create a stable require function that works in both CJS and ESM test runtimes.
const nodeRequire: NodeRequire = createRequire(
  path.join(testingPackageDir, 'src', 'tool-test-harness.ts')
);
const sdkModule = (() => {
  try {
    return nodeRequire('@aglit-ai/sdk');
  } catch (primaryError) {
    try {
      const sdkFallbackPath = path.resolve(testingPackageDir, '..', 'sdk', 'dist', 'index.js');
      return nodeRequire(sdkFallbackPath);
    } catch {
      try {
        const sdkSourcePath = path.resolve(testingPackageDir, '..', 'sdk', 'src', 'index.ts');
        return nodeRequire(sdkSourcePath);
      } catch {
        throw primaryError;
      }
    }
  }
})() as {
  executeTool: typeof import('@aglit-ai/sdk').executeTool;
  executeTypedTool?: typeof import('@aglit-ai/sdk').executeTypedTool;
  closeLocalSdkIpcConnections?: () => void;
};
const { executeTool: sdkExecuteTool, closeLocalSdkIpcConnections } = sdkModule;
const sdkExecuteTypedTool: typeof import('@aglit-ai/sdk').executeTypedTool =
  sdkModule.executeTypedTool ?? sdkModule.executeTool;

// Get platform-specific user data directory
function getDefaultUserDataPath(): string {
  const platform = process.platform;
  if (platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI (Dev)');
  } else if (platform === 'win32') {
    return path.join(
      process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
      'Aglit AI (Dev)'
    );
  } else {
    // Linux and others
    return path.join(os.homedir(), '.config', 'aglit-ai-dev');
  }
}

function resolveIpcConfigPath(): string {
  const override = process.env.AGLIT_SDK_IPC_CONFIG_PATH;
  if (override && override.trim()) {
    return override.trim();
  }
  const ipcDir =
    process.env.AGLIT_SDK_IPC_DIR?.trim() ||
    path.join(process.env.AGLIT_USER_DATA_PATH ?? getDefaultUserDataPath(), 'ipc');
  return path.join(ipcDir, 'sdk-ipc.json');
}

type IpcConfig = {
  version?: number;
  transport?: string;
  endpoint?: string;
  token?: string;
  helperPath?: string;
};

function readIpcConfig(configPath: string): IpcConfig | null {
  try {
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as IpcConfig) : null;
  } catch {
    return null;
  }
}

function isValidIpcConfigPath(configPath: string): boolean {
  try {
    if (!fs.existsSync(configPath)) return false;
    const config = readIpcConfig(configPath);
    if (!config?.endpoint || typeof config.endpoint !== 'string') return false;
    if (config.transport === 'pipe' || config.endpoint.startsWith('\\\\.\\pipe\\')) {
      return typeof config.token === 'string' && config.token.trim().length > 0;
    }
    if (!fs.existsSync(config.endpoint)) return false;
    // Ensure we didn't pick up a stale config pointing at a deleted socket path.
    return fs.statSync(config.endpoint).isSocket();
  } catch {
    return false;
  }
}

function isIpcConfigAvailable(): boolean {
  try {
    const ipcConfigPath = resolveIpcConfigPath();
    return isValidIpcConfigPath(ipcConfigPath);
  } catch {
    return false;
  }
}

async function resolveElectronBridgeBaseUrl(): Promise<string | null> {
  if (cachedElectronBridgeBaseUrl !== undefined) {
    return cachedElectronBridgeBaseUrl;
  }

  const requestedPort = process.env.ELECTRON_BRIDGE_PORT?.trim();
  const candidatePorts = Array.from(
    new Set([requestedPort, ...DEFAULT_ELECTRON_BRIDGE_PORTS].filter(Boolean) as string[])
  );

  for (const port of candidatePorts) {
    const baseUrl = `http://127.0.0.1:${port}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1500);
    try {
      const response = await fetch(`${baseUrl}/bridge/health`, {
        method: 'GET',
        signal: controller.signal,
      });
      if (response.ok) {
        cachedElectronBridgeBaseUrl = baseUrl;
        return baseUrl;
      }
    } catch {
      // Ignore and continue probing other local bridge ports.
    } finally {
      clearTimeout(timeout);
    }
  }

  cachedElectronBridgeBaseUrl = null;
  return null;
}

if (process.env.NODE_ENV !== 'production') {
  const devUserData = process.env.AGLIT_USER_DATA_PATH ?? getDefaultUserDataPath();
  process.env.AGLIT_USER_DATA_PATH = devUserData;

  const devIpcDir = process.env.AGLIT_SDK_IPC_DIR ?? path.join(devUserData, 'ipc');
  process.env.AGLIT_SDK_IPC_DIR = devIpcDir;

  process.env.AGLIT_SDK_IPC_CONFIG_PATH =
    process.env.AGLIT_SDK_IPC_CONFIG_PATH ?? path.join(devIpcDir, 'sdk-ipc.json');

  // Prefer socket-based IPC for test stability; XPC can hang depending on environment/signing.
  // Set to '0' explicitly if you need to exercise the XPC path.
  process.env.AGLIT_SDK_BYPASS_XPC = process.env.AGLIT_SDK_BYPASS_XPC ?? '1';
  process.env.AGLIT_SDK_ALLOW_SOCKET_FALLBACK = process.env.AGLIT_SDK_ALLOW_SOCKET_FALLBACK ?? '1';

  // Some environments have a stale AGLIT_USER_DATA_PATH/AGLIT_SDK_IPC_* pointing at an old
  // sdk-ipc.json whose socket endpoint no longer exists. Prefer the default dev userData path
  // if it has a live socket.
  const configuredConfigPath = resolveIpcConfigPath();
  if (!isValidIpcConfigPath(configuredConfigPath)) {
    const defaultUserData = getDefaultUserDataPath();
    const defaultConfigPath = path.join(defaultUserData, 'ipc', 'sdk-ipc.json');
    if (configuredConfigPath !== defaultConfigPath && isValidIpcConfigPath(defaultConfigPath)) {
      process.env.AGLIT_USER_DATA_PATH = defaultUserData;
      process.env.AGLIT_SDK_IPC_DIR = path.join(defaultUserData, 'ipc');
      process.env.AGLIT_SDK_IPC_CONFIG_PATH = defaultConfigPath;
      // eslint-disable-next-line no-console
      console.log(
        `[TestHarness] Using default IPC config instead of stale config: ${configuredConfigPath} -> ${defaultConfigPath}`
      );
    }
  }
}
export interface ToolExecutionResult {
  success: boolean;
  response: string;
  error?: string;
  rawResult?: any;
  sessionId?: string;
}

export interface TestAgentConfig {
  id?: string;
  name: string;
  shortDescription?: string;
  provider?: 'gemini' | 'claude' | 'codex' | 'qwen';
  model?: string;
  toolIds: string[];
  systemPrompt?: string;
  hidden?: boolean;
  memoryEnabled?: boolean;
  categories?: string[];
  securityConfig?: Record<string, any>;
}

export interface TestAgent {
  id: string;
  name: string;
}

export interface ExecuteToolOptions {
  /**
   * Session ID for the tool execution.
   * Defaults to 'hidden' which prevents the session from appearing in recent conversations.
   * Pass null to omit the session ID and let tools create a new session.
   */
  sessionId?: string | null;
  /**
   * Max execution timeout in milliseconds.
   * Pass `null` for no client-side timeout (timeless).
   */
  timeout?: number | null;
  /**
   * Custom reason for the tool execution (for auditing/debugging).
   * Defaults to 'Test: ${toolName}'.
   */
  reason?: string;
  /**
   * Track the session ID for cleanup. Defaults to true.
   */
  trackSession?: boolean;
}

export interface SynthesizeSpeechOptions {
  text: string;
  voice?: string;
  speed?: number;
  language?: string;
  outputPath?: string;
  agentId?: string;
  sessionId?: string;
  /** When true, force file-based TTS output (avoids streaming). Defaults to true. */
  forceFile?: boolean;
}

export interface SynthesizeSpeechResult {
  outputPath: string;
  toolResult: ToolExecutionResult;
}

export interface CreateCustomToolPayload {
  tool: Record<string, any>;
  testCases?: any[];
}

/**
 * Response from p1_chat with action: 'get'.
 * Contains the conversation payload.
 */
export interface GetChatResponse {
  success: boolean;
  operation: 'get';
  conversation: {
    id: string;
    agentId: string;
    agentName: string;
    sessionPath: string;
    startTime: string;
    lastActivity: string;
    title: string;
    messages: Array<{
      role: 'user' | 'assistant' | 'system';
      content: string;
      timestamp: string;
      [key: string]: any;
    }>;
    toolExecutions: Array<{
      id: string;
      toolName: string;
      arguments: Record<string, any>;
      result: Record<string, any>;
      isError: boolean;
      timestamp: string;
      [key: string]: any;
    }>;
    [key: string]: any;
  };
}

/**
 * Response from p1_chat with action: 'delete'.
 */
export interface DeleteChatResponse {
  success: boolean;
  operation: 'delete';
  deleted: boolean;
}

export class TestHarness {
  private static activeHarnesses: Set<TestHarness> = new Set();
  private static autoCleanupRegistered = false;
  private static exitHookRegistered = false;
  private static exitInProgress = false;
  private static originalProcessExit: typeof process.exit | null = null;
  private serverUrl: string;
  private serverUrlCandidates: string[] = [];
  private serverUrlResolved = false;
  private createdAgents: string[] = [];
  private createdCustomTools: Array<{ toolId: string; version?: number }> = [];
  private trackedSessionIds: Set<string> = new Set();
  private cleanupStarted = false;
  private keepDebugChats: boolean;
  private showDebugChats: boolean;

  constructor(options: { port?: number | string } = {}) {
    const port = options.port || process.env.SERVER_PORT || process.env.PORT || '49217';
    // Prefer localhost by default, but allow fallback to IPv4/IPv6 loopback. Node's fetch can
    // sometimes fail when the server is bound to IPv4-only and "localhost" resolves to ::1
    // first (or vice-versa). We'll resolve to the first host that passes /system/health.
    const overrideBaseUrl = process.env.AGLIT_TEST_BASE_URL?.trim();
    if (overrideBaseUrl) {
      this.serverUrl = overrideBaseUrl;
      this.serverUrlCandidates = [overrideBaseUrl];
      this.serverUrlResolved = true;
    } else {
      this.serverUrlCandidates = [
        `http://localhost:${port}`,
        `http://127.0.0.1:${port}`,
        `http://[::1]:${port}`,
      ];
      this.serverUrl = this.serverUrlCandidates[0]!;
    }

    // Local E2E runs are usually investigative/debugging. Keep chats by default outside CI.
    this.keepDebugChats = readBooleanEnv('AGLIT_E2E_KEEP_DEBUG_CHATS', process.env.CI !== 'true');
    this.showDebugChats = readBooleanEnv('AGLIT_E2E_SHOW_DEBUG_CHATS', this.keepDebugChats);

    TestHarness.activeHarnesses.add(this);
    TestHarness.registerExitHooks();
    if (!TestHarness.autoCleanupRegistered) {
      TestHarness.autoCleanupRegistered = true;
      process.once('beforeExit', () => {
        void TestHarness.runAutoCleanup();
      });
    }
  }

  get baseUrl(): string {
    return this.serverUrl;
  }

  private static registerExitHooks(): void {
    if (TestHarness.exitHookRegistered) {
      return;
    }
    TestHarness.exitHookRegistered = true;

    const originalExit = process.exit.bind(process);
    TestHarness.originalProcessExit = originalExit;

    const scheduleCleanupAndExit = (exitCode: number): void => {
      if (TestHarness.exitInProgress) {
        originalExit(exitCode);
        return;
      }
      TestHarness.exitInProgress = true;

      const timeoutMs = TestHarness.getExitCleanupTimeoutMs();
      const timeout = setTimeout(() => originalExit(exitCode), timeoutMs);

      void TestHarness.runAutoCleanup().finally(() => {
        clearTimeout(timeout);
        originalExit(exitCode);
      });
    };

    // Ensure cleanup runs even when tests call process.exit directly.
    process.exit = ((code?: number) => {
      const normalizedCode =
        typeof code === 'number'
          ? code
          : typeof process.exitCode === 'number'
            ? process.exitCode
            : 0;
      scheduleCleanupAndExit(normalizedCode);
      return undefined as never;
    }) as typeof process.exit;

    const handleSignal = (signal: NodeJS.Signals): void => {
      const exitCode = signal === 'SIGINT' ? 130 : 1;
      scheduleCleanupAndExit(exitCode);
    };

    process.once('SIGINT', handleSignal);
    process.once('SIGTERM', handleSignal);
  }

  private static getExitCleanupTimeoutMs(): number {
    const raw = process.env.AGLIT_TEST_CLEANUP_TIMEOUT_MS;
    if (!raw) {
      return 5000;
    }
    const parsed = Number(raw);
    if (!Number.isNaN(parsed) && Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
    return 5000;
  }

  private static async runAutoCleanup(): Promise<void> {
    const harnesses = Array.from(TestHarness.activeHarnesses);
    if (harnesses.length === 0) {
      return;
    }
    await Promise.allSettled(harnesses.map(harness => harness.cleanup()));
  }

  /**
   * Check if the server is available and optionally throw if not.
   */
  async ensureServerAvailable(
    options: {
      throwOnFailure?: boolean;
      timeoutMs?: number;
      attempts?: number;
      delayMs?: number;
    } = {}
  ): Promise<boolean> {
    const throwOnFailure = options.throwOnFailure ?? process.env[STRICT_SERVER_ENV] === 'true';
    const timeoutMs = options.timeoutMs ?? DEFAULT_HEALTH_CHECK_TIMEOUT_MS;
    const maxAttempts = options.attempts ?? DEFAULT_SERVER_ATTEMPTS;
    const delayMs = options.delayMs ?? DEFAULT_SERVER_DELAY_MS;

    const preferIpc =
      process.env[IPC_HEALTH_ENV]?.trim().toLowerCase() !== 'false' &&
      process.env[IPC_HEALTH_ENV]?.trim() !== '0';
    const hasIpcConfig = preferIpc && isIpcConfigAvailable();

    if (hasIpcConfig) {
      console.log('Checking server via IPC config (sdk-ipc.json detected)...');
    } else {
      console.log(`Checking server at ${this.serverUrl}...`);
    }
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const available = await this.checkServerHealth(timeoutMs);
      if (available) {
        return true;
      }
      if (attempt < maxAttempts) {
        await new Promise(resolve => setTimeout(resolve, delayMs));
      }
    }
    if (throwOnFailure) {
      throw new Error(`Server not available at ${this.serverUrl}. Start with: pnpm run dev`);
    }
    return false;
  }

  /**
   * Check server health without throwing.
   */
  async checkServerHealth(timeoutMs = DEFAULT_HEALTH_CHECK_TIMEOUT_MS): Promise<boolean> {
    const preferIpc =
      process.env[IPC_HEALTH_ENV]?.trim().toLowerCase() !== 'false' &&
      process.env[IPC_HEALTH_ENV]?.trim() !== '0';
    const hasIpcConfig = preferIpc && isIpcConfigAvailable();

    if (hasIpcConfig) {
      try {
        const timeoutPromise = new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error('IPC health check timeout')), timeoutMs);
        });

        const sdkResultPromise = sdkExecuteTool({
          agentId: 'root-agent',
          request: {
            method: 'tools/call',
            params: {
              name: 'p1_system',
              arguments: {
                action: 'wait',
                seconds: 1,
                x_aglit_ai_tool_reason: 'TestHarness: IPC health check',
              },
            },
            _meta: { sessionId: 'hidden' },
          },
        });

        const sdkResult = await Promise.race([sdkResultPromise, timeoutPromise]);
        if (Boolean(sdkResult?.data) && !sdkResult?.data?.error) {
          return true;
        }
      } catch {
        // Fall through to HTTP check below.
      }
    }

    return await this.checkHttpHealth(timeoutMs);
  }

  private async checkHttpHealth(timeoutMs = DEFAULT_HEALTH_CHECK_TIMEOUT_MS): Promise<boolean> {
    const checkOnce = async (baseUrl: string): Promise<boolean> => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(`${baseUrl}/system/health`, {
          method: 'GET',
          signal: controller.signal,
        });
        if (response.ok) {
          return true;
        }

        // Some desktop dev servers only expose /health and respond 404/405 on /system/health.
        if (response.status === 404 || response.status === 405) {
          const fallback = await fetch(`${baseUrl}/health`, {
            method: 'GET',
            signal: controller.signal,
          });
          return fallback.ok;
        }

        return false;
      } catch {
        return false;
      } finally {
        clearTimeout(timeout);
      }
    };

    if (this.serverUrlResolved) {
      return await checkOnce(this.serverUrl);
    }

    for (const candidate of this.serverUrlCandidates) {
      if (await checkOnce(candidate)) {
        this.serverUrl = candidate;
        this.serverUrlResolved = true;
        return true;
      }
    }
    return false;
  }

  /**
   * Create a test agent with auto-approval for all specified tools.
   * If agent exists, it will be updated/overwritten.
   * Uses p1_agent tool via root-agent for agent creation.
   */
  async createTestAgent(config: TestAgentConfig): Promise<TestAgent> {
    const agentId = config.id || `test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    // Build tool context overrides for auto-approval
    const toolIdToAgentSpecificToolContext: Record<
      string,
      { requires_approval: boolean; timeoutSeconds?: number }
    > = {};
    const customToolTimeoutSecondsRaw = Number(
      process.env.AGLIT_TEST_CUSTOM_TOOL_TIMEOUT_SECONDS || '600'
    );
    const customToolTimeoutSeconds =
      Number.isFinite(customToolTimeoutSecondsRaw) && customToolTimeoutSecondsRaw > 0
        ? Math.floor(customToolTimeoutSecondsRaw)
        : null;
    for (const toolId of config.toolIds) {
      const context: { requires_approval: boolean; timeoutSeconds?: number } = {
        requires_approval: false,
      };
      if (toolId === 'p1_custom' && customToolTimeoutSeconds !== null) {
        context.timeoutSeconds = customToolTimeoutSeconds;
      }
      toolIdToAgentSpecificToolContext[toolId] = context;
    }

    const agentConfig = {
      id: agentId,
      name: config.name,
      shortDescription: config.shortDescription || `Test agent: ${config.name}`,
      providerSettings: {
        chatProvider: config.provider,
        chatModel: config.model,
      },
      categories: config.categories,
      toolIds: config.toolIds,
      toolIdToAgentSpecificToolContext,
      systemPrompt: config.systemPrompt || 'You are a test agent. Keep responses concise.',
      hidden: this.showDebugChats ? false : (config.hidden ?? true),
      memoryEnabled: config.memoryEnabled,
      securityConfig: config.securityConfig,
    };

    const createTimeoutMs = Number(process.env.AGLIT_TEST_AGENT_CREATE_TIMEOUT_MS || '90000');
    const maxCreateAttempts = Number(process.env.AGLIT_TEST_AGENT_CREATE_MAX_ATTEMPTS || '3');
    const retryDelayMs = Number(process.env.AGLIT_TEST_AGENT_CREATE_RETRY_DELAY_MS || '2000');

    let result:
      | {
          success: boolean;
          response: string;
          error?: string;
          rawResult?: any;
        }
      | undefined;

    for (let attempt = 1; attempt <= maxCreateAttempts; attempt += 1) {
      result = await this.executeTool(
        'p1_agent',
        {
          action: 'create',
          ...agentConfig,
        },
        'root-agent',
        { timeout: createTimeoutMs }
      );

      if (result.success) {
        break;
      }

      if (attempt < maxCreateAttempts) {
        console.warn(
          `   createTestAgent attempt ${attempt}/${maxCreateAttempts} failed: ${result.error || result.response}. Retrying...`
        );
        await new Promise(resolve => setTimeout(resolve, retryDelayMs));
      }
    }

    if (!result?.success) {
      throw new Error(`Failed to create agent ${agentId}: ${result?.error || result?.response}`);
    }

    // Extract the actual agent ID from the response (the tool generates its own ID)
    const createdAgentId =
      result.rawResult?._meta?.agentId ??
      result.rawResult?.agentId ??
      result.rawResult?._meta?.result?.agentId ??
      agentId;

    // Verify the agent was created by fetching it
    const verifyResult = await this.executeTool(
      'p1_agent',
      { action: 'get', agentId: createdAgentId },
      'root-agent',
      { timeout: 10000 }
    );

    if (!verifyResult.success) {
      throw new Error(`Agent created but not found: ${createdAgentId}`);
    }

    console.log(`   Created test agent: ${createdAgentId}`);
    if (createdAgentId.trim().toLowerCase() !== ROOT_AGENT_ID) {
      this.createdAgents.push(createdAgentId);
    }

    return { id: createdAgentId, name: config.name };
  }

  /**
   * Delete an agent using the p1_agent tool via root-agent.
   */
  async deleteAgent(agentId: string): Promise<void> {
    if (!agentId || agentId.trim().toLowerCase() === ROOT_AGENT_ID) {
      return;
    }
    try {
      const result = await this.executeTool(
        'p1_agent',
        { action: 'delete', agentId },
        'root-agent',
        { timeout: 10000 } // Short timeout for cleanup
      );
      if (result.success) {
        console.log(`   Deleted test agent: ${agentId}`);
      } else {
        // Silently continue - agent will be overwritten on next create
      }
    } catch {
      // Silently continue - agent will be overwritten on next create
    }
  }

  private deleteAgentDirectoryFallback(agentId: string): void {
    if (!agentId || agentId.trim().toLowerCase() === ROOT_AGENT_ID) {
      return;
    }
    const userDataPath = process.env.AGLIT_USER_DATA_PATH ?? getDefaultUserDataPath();
    const agentPath = path.join(userDataPath, 'agents', agentId);
    try {
      fs.rmSync(agentPath, { recursive: true, force: true });
      console.log(`   Deleted test agent directory fallback: ${agentId}`);
    } catch {
      // Ignore fallback cleanup errors.
    }
  }

  /**
   * Clean up all agents created during the test.
   */
  async cleanup(): Promise<void> {
    if (this.cleanupStarted) {
      return;
    }
    this.cleanupStarted = true;

    const sessionIds = Array.from(this.trackedSessionIds);
    this.trackedSessionIds.clear();
    const preserveDebugChats = this.keepDebugChats;
    const agentsToDelete = Array.from(
      new Set(this.createdAgents.filter(agentId => agentId.trim().toLowerCase() !== ROOT_AGENT_ID))
    );

    if (preserveDebugChats && (sessionIds.length > 0 || this.createdCustomTools.length > 0)) {
      console.log(
        `[TestHarness] Preserving debug session artifacts (sessions=${sessionIds.length}, customTools=${this.createdCustomTools.length}). ` +
          'Set AGLIT_E2E_KEEP_DEBUG_CHATS=0 to restore automatic session/tool cleanup.'
      );
    }
    if (agentsToDelete.length > 0) {
      console.log(`[TestHarness] Cleaning up ${agentsToDelete.length} test agent(s).`);
    }

    const serverHealthy = await this.checkServerHealth().catch(() => false);
    if (!serverHealthy) {
      for (const agentId of agentsToDelete) {
        this.deleteAgentDirectoryFallback(agentId);
      }
      this.createdAgents = [];
      this.createdCustomTools = [];
      TestHarness.activeHarnesses.delete(this);
      closeLocalSdkIpcConnections?.();
      return;
    }

    if (!preserveDebugChats) {
      for (const sessionId of sessionIds) {
        try {
          await this.deleteBrowserSessionResources(sessionId);
          await this.deleteDesktopSessionResources(sessionId);
          await this.deleteTerminalSessionResources(sessionId);
        } catch {
          // Swallow cleanup errors to avoid masking test failures.
        }
      }
    }

    for (const agentId of agentsToDelete) {
      await this.deleteAgent(agentId);
      this.deleteAgentDirectoryFallback(agentId);
    }
    this.createdAgents = [];

    if (!preserveDebugChats) {
      for (const tool of this.createdCustomTools) {
        await this.deleteCustomTool(tool.toolId, tool.version);
      }
    }
    this.createdCustomTools = [];

    TestHarness.activeHarnesses.delete(this);
    closeLocalSdkIpcConnections?.();
  }

  /**
   * Fetch the /user/tools API response (includes first-party tool summaries + custom tools).
   */
  async getUserTools(): Promise<any> {
    const response = await fetch(`${this.serverUrl}/user/tools`, { method: 'GET' });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Failed to get user tools: HTTP ${response.status}: ${text}`);
    }
    return await response.json();
  }

  /**
   * Fetch chat payload via p1_chat tool with action: 'get'.
   * @param sessionId The session ID to fetch
   * @param options.agentId Required agent ID for the chat session
   */
  async getChat(
    sessionId: string,
    options: { agentId: string; timeoutMs?: number; attempts?: number; delayMs?: number }
  ): Promise<GetChatResponse> {
    const timeoutMs = Math.max(5000, options.timeoutMs ?? 45000);
    const attempts = Math.max(1, options.attempts ?? 3);
    const delayMs = Math.max(100, options.delayMs ?? 1000);

    const parseResponse = (result: ToolExecutionResult): GetChatResponse => {
      // Extract the result from the tool response
      const data = result.rawResult?._meta?.result ?? result.rawResult;
      if (!data) {
        throw new Error('Unexpected empty response from p1_chat');
      }

      if (data.operation === 'get') {
        return data as GetChatResponse;
      }

      if (data.action === 'get' && data.conversation) {
        return { ...(data as any), operation: 'get' } as GetChatResponse;
      }

      throw new Error(`Unexpected response from p1_chat: ${JSON.stringify(data)}`);
    };

    const isTransientError = (message: string): boolean => {
      const normalized = message.toLowerCase();
      return (
        normalized.includes('timed out') ||
        normalized.includes('timeout') ||
        normalized.includes('econnrefused') ||
        normalized.includes('socket hang up') ||
        normalized.includes('network') ||
        normalized.includes('temporarily unavailable')
      );
    };

    let lastError: Error | null = null;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const result = await this.executeTool(
          'p1_chat',
          {
            action: 'get',
            session_id: sessionId,
            agent_id: options.agentId,
          },
          'root-agent',
          {
            timeout: timeoutMs,
            // Do not force hidden session context for chat history fetches.
            sessionId: null,
            trackSession: false,
            reason: `Test: p1_chat get (${sessionId}) attempt ${attempt}/${attempts}`,
          }
        );

        if (!result.success) {
          throw new Error(`Failed to get chat: ${result.error || 'Unknown error'}`);
        }

        return parseResponse(result);
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        lastError = err;
        if (attempt >= attempts || !isTransientError(err.message)) {
          break;
        }
        await new Promise(resolve => setTimeout(resolve, delayMs * attempt));
      }
    }

    throw lastError ?? new Error('Failed to get chat: Unknown error');
  }

  async deleteBrowserSessionResources(sessionId: string): Promise<any> {
    return await this.closeProfileResources('browser', sessionId);
  }

  async deleteDesktopSessionResources(sessionId: string): Promise<any> {
    return await this.closeProfileResources('desktop', sessionId);
  }

  async deleteTerminalSessionResources(sessionId: string): Promise<any> {
    return await this.closeProfileResources('terminal', sessionId);
  }

  private async closeProfileResources(
    profile: 'browser' | 'terminal' | 'desktop',
    sessionId: string
  ): Promise<any> {
    const listResult = await this.executeTool(
      'p1_profile',
      { profile, action: 'list' },
      'root-agent',
      {
        timeout: 30000,
        reason: `Test: List ${profile} profiles for cleanup`,
        trackSession: false,
      }
    );

    if (!listResult.success) {
      return {
        success: false,
        action: 'close_resources',
        closedCount: 0,
        closedResources: [],
        failedResources: [
          {
            resourceId: 'list',
            error: listResult.error || listResult.response || 'Failed to list profiles',
          },
        ],
      };
    }

    const listData = this.getToolResultData(listResult);
    const profiles = Array.isArray(listData?.profiles) ? listData.profiles : [];

    if (profiles.length === 0) {
      return {
        success: true,
        action: 'close_resources',
        closedCount: 0,
        closedResources: [],
        failedResources: [],
      };
    }

    const closedResources: string[] = [];
    const failedResources: Array<{ resourceId: string; error: string; profileId?: string }> = [];

    for (const profileEntry of profiles) {
      const profileId = profileEntry?.id;
      if (!profileId) {
        continue;
      }

      const closeResult = await this.executeTool(
        'p1_profile',
        {
          profile,
          action: 'close_resources',
          args: { profileId, sessionId },
        },
        'root-agent',
        {
          timeout: 30000,
          reason: `Test: Close ${profile} resources for ${sessionId}`,
          trackSession: false,
        }
      );

      if (!closeResult.success) {
        failedResources.push({
          resourceId: profileId,
          profileId,
          error: closeResult.error || closeResult.response || 'Failed to close resources',
        });
        continue;
      }

      const closeData = this.getToolResultData(closeResult);
      const closed = Array.isArray(closeData?.closedResources) ? closeData.closedResources : [];
      const failed = Array.isArray(closeData?.failedResources) ? closeData.failedResources : [];

      closedResources.push(...closed.map((id: any) => String(id)));
      failedResources.push(
        ...failed.map((entry: any) => ({
          resourceId: String(entry?.resourceId ?? profileId),
          error: String(entry?.error ?? 'Unknown error'),
          profileId,
        }))
      );
    }

    return {
      success: failedResources.length === 0,
      action: 'close_resources',
      closedCount: closedResources.length,
      closedResources,
      failedResources,
    };
  }

  /**
   * Delete chat via p1_chat tool with action: 'delete'.
   * @param sessionId The session ID to delete
   * @param agentId The agent ID associated with the session
   */
  async deleteChat(sessionId: string, agentId: string): Promise<boolean> {
    try {
      const result = await this.executeTool(
        'p1_chat',
        {
          action: 'delete',
          session_id: sessionId,
          agent_id: agentId,
        },
        'root-agent',
        { timeout: 30000 }
      );

      if (!result.success) {
        return false;
      }

      // Extract the result from the tool response
      const data = result.rawResult?._meta?.result ?? result.rawResult;
      return data?.deleted === true;
    } catch {
      return false;
    }
  }

  /**
   * Approve a pending tool execution (used by chat-based flows when approvals are enabled).
   */
  async approvePendingTool(params: {
    agentId: string;
    toolExecutionId: string;
    toolName: string;
    arguments?: Record<string, any>;
    sessionId?: string;
    manualActionId?: string;
  }): Promise<any> {
    // Use p1_approvals tool with approve action
    const result = await sdkExecuteTool({
      agentId: 'root-agent',
      request: {
        method: 'tools/call',
        params: {
          name: 'p1_approvals',
          arguments: {
            action: 'approve',
            toolExecutionId: params.toolExecutionId,
            sessionId: params.sessionId,
            ...(params.manualActionId ? { manualActionId: params.manualActionId } : {}),
            x_aglit_ai_tool_reason: 'Test: Approve pending tool',
          },
        },
        ...(params.sessionId ? { _meta: { sessionId: params.sessionId } } : {}),
      },
    });

    return result.data;
  }

  /**
   * Create a custom tool via POST /user/tools. This creates metadata + initializes the tool directory.
   */
  async createCustomTool(payload: CreateCustomToolPayload): Promise<any> {
    const response = await fetch(`${this.serverUrl}/user/tools`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Failed to create custom tool: HTTP ${response.status}: ${text}`);
    }

    const tool: any = await response.json();
    const toolId = (tool as any)?.id;
    if (typeof toolId === 'string' && toolId.trim()) {
      this.createdCustomTools.push({ toolId, version: 0 });
    }
    return tool;
  }

  /**
   * Write/update a file inside a tool directory via POST /system/write-tool-file.
   */
  async writeToolFile(params: {
    toolId: string;
    filePath: string;
    content: string;
    makeExecutable?: boolean;
  }): Promise<any> {
    const response = await fetch(`${this.serverUrl}/system/write-tool-file`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        toolId: params.toolId,
        filePath: params.filePath,
        content: params.content,
        makeExecutable: params.makeExecutable ?? false,
      }),
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Failed to write tool file: HTTP ${response.status}: ${text}`);
    }

    return await response.json();
  }

  /**
   * Delete a custom tool (or a specific version) via DELETE /user/tools/:toolId?version=.
   * When version is provided and it's the last version, this removes metadata + directory.
   */
  async deleteCustomTool(toolId: string, version?: number): Promise<boolean> {
    try {
      const url = new URL(`${this.serverUrl}/user/tools/${encodeURIComponent(toolId)}`);
      if (version !== undefined) {
        url.searchParams.set('version', String(version));
      }

      const response = await fetch(url.toString(), { method: 'DELETE' });
      if (!response.ok) {
        return false;
      }
      const payload: any = await response.json().catch(() => null);
      return payload?.success === true;
    } catch {
      return false;
    }
  }

  /**
   * Execute a typed first-party tool via the API.
   * Args are validated at compile time based on the tool's schema.
   *
   * For custom tools or tools without schemas, use executeToolUntyped().
   *
   * @example
   * const result = await harness.executeTool('p1_browser', { action: 'navigate', url: 'https://example.com' }, agentId);
   */
  async executeTool<T extends TypedToolId>(
    toolName: T,
    args: ToolInput<T>,
    agentId: string,
    options?: ExecuteToolOptions
  ): Promise<ToolExecutionResult> {
    const isChatTool = (toolName as string) === 'p1_chat';
    // Use 'hidden' session ID by default to prevent test tool calls from cluttering
    // the recent conversations list. Tests that need persistent sessions should
    // explicitly provide a sessionId.
    const sessionIdOption = options?.sessionId;
    const sessionId =
      sessionIdOption === undefined
        ? this.showDebugChats && isChatTool
          ? undefined
          : 'hidden'
        : (sessionIdOption ?? undefined);
    const shouldIncludeSessionId = sessionIdOption !== null;
    const timeoutOption = options?.timeout;
    const timeout = timeoutOption === undefined ? 60000 : timeoutOption;
    const bridgeTimeoutMs =
      timeout === null
        ? null
        : process.platform === 'win32' && readBooleanEnv('AGLIT_TEST_PREFER_ELECTRON_BRIDGE', true)
          ? timeout + Math.min(10000, Math.max(2000, Math.floor(timeout * 0.25)))
          : timeout;
    const shouldTrackSession = options?.trackSession !== false;

    if (shouldTrackSession && sessionId) {
      this.trackSessionId(sessionId);
    }

    let timeoutId: NodeJS.Timeout | undefined;

    try {
      const timeoutPromise =
        bridgeTimeoutMs === null
          ? null
          : new Promise<never>((_, reject) => {
              timeoutId = setTimeout(() => {
                reject(new Error(`Tool execution timed out after ${bridgeTimeoutMs}ms`));
              }, bridgeTimeoutMs);
            });

      const argsWithReason: TypedToolExecutionArguments<T, ToolInput<T>> = {
        ...args,
        x_aglit_ai_tool_reason: options?.reason ?? `Test: ${toolName}`,
      } as TypedToolExecutionArguments<T, ToolInput<T>>;

      if (this.showDebugChats && isChatTool && typeof argsWithReason['hidden'] === 'boolean') {
        argsWithReason['hidden'] = false;
      }

      const preferElectronBridge =
        process.platform === 'win32' &&
        readBooleanEnv('AGLIT_TEST_PREFER_ELECTRON_BRIDGE', true) &&
        toolName !== 'p1_chat';
      if (preferElectronBridge) {
        const bridgeResult = await this.executeToolViaElectronBridge(
          toolName,
          argsWithReason,
          agentId,
          shouldIncludeSessionId && sessionId ? sessionId : undefined,
          bridgeTimeoutMs
        );
        if (bridgeResult) {
          return bridgeResult;
        }
      }

      const sdkResultPromise = sdkExecuteTypedTool({
        agentId,
        request: {
          method: 'tools/call',
          params: {
            name: toolName,
            arguments: argsWithReason,
          },
          ...(shouldIncludeSessionId && sessionId ? { _meta: { sessionId } } : {}),
        },
        ...(timeout === null ? {} : { timeoutMs: timeout }),
      });

      let sdkResult: any;
      try {
        sdkResult =
          timeoutPromise === null
            ? await sdkResultPromise
            : await Promise.race([sdkResultPromise, timeoutPromise]);
      } catch (sdkError: any) {
        // IMPORTANT:
        // In desktop dev, /agents/:agentId/tools/execute is IPC-only by design (REST is not mounted),
        // so "helpful" HTTP fallback just turns a transient IPC issue into a guaranteed 404.
        // Keep HTTP fallback opt-in for environments where REST execution is expected.
        const allowHttpFallback =
          String(process.env.AGLIT_E2E_ALLOW_HTTP_TOOL_FALLBACK || '')
            .trim()
            .toLowerCase() === '1' ||
          String(process.env.AGLIT_E2E_ALLOW_HTTP_TOOL_FALLBACK || '')
            .trim()
            .toLowerCase() === 'true';

        if (process.platform === 'win32') {
          const bridgeFallback = await this.executeToolViaElectronBridge(
            toolName,
            argsWithReason,
            agentId,
            shouldIncludeSessionId && sessionId ? sessionId : undefined,
            bridgeTimeoutMs
          );
          if (bridgeFallback) {
            return bridgeFallback;
          }
        }

        if (allowHttpFallback) {
          // Fall back to HTTP execution if IPC gets stuck (handshake lost, socket wedged, etc.).
          // This keeps E2E tests moving and gives us an actionable server-side error payload.
          const httpFallback = await this.executeToolViaHttp(
            toolName,
            argsWithReason,
            agentId,
            shouldIncludeSessionId && sessionId ? sessionId : undefined,
            timeout
          );
          if (httpFallback) {
            return httpFallback;
          }
        }
        throw sdkError;
      }

      if (timeoutId) {
        clearTimeout(timeoutId);
      }

      const payload = sdkResult.data;

      // Handle JSON-RPC error response
      if (payload?.error) {
        return {
          success: false,
          response: '',
          error: payload.error.message || JSON.stringify(payload.error),
        };
      }

      // Extract the actual result from JSON-RPC response
      const toolResult = (payload?.result ?? payload) as ToolResultWithMeta | undefined;
      const content = toolResult?.content;
      let text = '';

      // Parse content array
      if (Array.isArray(content)) {
        text = content
          .filter((chunk: any) => chunk?.type === 'text' && typeof chunk?.text === 'string')
          .map((chunk: any) => chunk.text)
          .join('\n');
      } else if (typeof toolResult?.text === 'string') {
        text = toolResult.text;
      } else if (typeof content === 'string') {
        text = content;
      }

      const isError = toolResult?.isError === true;
      const returnedSessionId: string | undefined =
        (toolResult?._meta?.sessionId as string | undefined) ??
        (shouldIncludeSessionId ? sessionId : undefined);

      if (shouldTrackSession && returnedSessionId) {
        this.trackSessionId(returnedSessionId);
      }

      return {
        success: !isError,
        response: text,
        error: isError ? text : undefined,
        rawResult: toolResult,
        sessionId: returnedSessionId,
      };
    } catch (error: any) {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
      return { success: false, response: '', error: error.message };
    }
  }

  private async executeToolViaHttp(
    toolName: string,
    argsWithReason: Record<string, unknown>,
    agentId: string,
    sessionId: string | undefined,
    timeoutMs: number | null
  ): Promise<ToolExecutionResult | null> {
    const controller = new AbortController();
    const timer =
      timeoutMs === null ? null : setTimeout(() => controller.abort(), Math.max(1000, timeoutMs));
    try {
      const body: any = {
        jsonrpc: '2.0',
        id: `tool-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`,
        params: { name: toolName, arguments: argsWithReason },
        ...(sessionId ? { _meta: { sessionId } } : {}),
      };

      const url = `${this.serverUrl}/agents/${encodeURIComponent(agentId)}/tools/execute`;
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        ...(timeoutMs === null ? {} : { signal: controller.signal }),
      });
      const text = await response.text();
      if (!response.ok) {
        return { success: false, response: text, error: `HTTP ${response.status}` };
      }

      const parsed = (() => {
        try {
          return JSON.parse(text);
        } catch {
          return null;
        }
      })();

      // Match the sdkExecuteTool return-shape: { data: ToolExecutionResponse | null, response: Response }.
      const toolResult = (parsed?.result ?? parsed) as any;
      const content = toolResult?.content;
      let outText = '';
      if (Array.isArray(content)) {
        outText = content
          .filter((chunk: any) => chunk?.type === 'text' && typeof chunk?.text === 'string')
          .map((chunk: any) => chunk.text)
          .join('\n');
      } else if (typeof toolResult?.text === 'string') {
        outText = toolResult.text;
      } else if (typeof content === 'string') {
        outText = content;
      } else {
        outText = text;
      }

      const isError = toolResult?.isError === true;
      const returnedSessionId: string | undefined =
        (toolResult?._meta?.sessionId as string | undefined) ?? sessionId;
      if (returnedSessionId) {
        this.trackSessionId(returnedSessionId);
      }
      return {
        success: !isError,
        response: outText,
        error: isError ? outText : undefined,
        rawResult: toolResult,
        sessionId: returnedSessionId,
      };
    } catch {
      return null;
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  private async executeToolViaElectronBridge(
    toolName: string,
    argsWithReason: Record<string, unknown>,
    agentId: string,
    sessionId: string | undefined,
    timeoutMs: number | null
  ): Promise<ToolExecutionResult | null> {
    const bridgeBaseUrl = await resolveElectronBridgeBaseUrl();
    if (!bridgeBaseUrl) {
      return null;
    }

    const requestBody: Record<string, unknown> = {
      jsonrpc: '2.0',
      id: `tool-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`,
      params: {
        name: toolName,
        arguments: argsWithReason,
      },
      ...(sessionId ? { _meta: { sessionId } } : {}),
    };

    const ipcRequest = {
      method: 'POST',
      path: `/agents/${encodeURIComponent(agentId)}/tools/execute`,
      body: requestBody,
    };

    const controller = new AbortController();
    const timer =
      timeoutMs === null ? null : setTimeout(() => controller.abort(), Math.max(1000, timeoutMs));
    try {
      const executeTimeoutMs = timeoutMs === null ? 2147483647 : Math.max(1000, timeoutMs);
      const response = await fetch(`${bridgeBaseUrl}/bridge/execute-js`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          code: `return await window.electronAPI.invoke('api', ${JSON.stringify(ipcRequest)});`,
          timeout: executeTimeoutMs,
          targetWindow: 'main',
        }),
        ...(timeoutMs === null ? {} : { signal: controller.signal }),
      });

      const parsed = (await response.json().catch(() => null)) as {
        success?: boolean;
        result?: any;
        error?: string;
      } | null;
      if (!response.ok || parsed?.success !== true) {
        return null;
      }

      const payload = parsed.result;
      if (payload?.error) {
        return {
          success: false,
          response: '',
          error: payload.error.message || JSON.stringify(payload.error),
        };
      }

      const toolResult = (payload?.result ?? payload) as ToolResultWithMeta | undefined;
      const content = toolResult?.content;
      let text = '';

      if (Array.isArray(content)) {
        text = content
          .filter((chunk: any) => chunk?.type === 'text' && typeof chunk?.text === 'string')
          .map((chunk: any) => chunk.text)
          .join('\n');
      } else if (typeof toolResult?.text === 'string') {
        text = toolResult.text;
      } else if (typeof content === 'string') {
        text = content;
      }

      const isError = toolResult?.isError === true;
      const returnedSessionId: string | undefined =
        (toolResult?._meta?.sessionId as string | undefined) ?? sessionId;

      if (returnedSessionId) {
        this.trackSessionId(returnedSessionId);
      }

      return {
        success: !isError,
        response: text,
        error: isError ? text : undefined,
        rawResult: toolResult,
        sessionId: returnedSessionId,
      };
    } catch {
      return null;
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  /**
   * Generate speech audio via the real TTS action (p1_system speak).
   * Returns the output path of the generated WAV file.
   */
  async synthesizeSpeech(options: SynthesizeSpeechOptions): Promise<SynthesizeSpeechResult> {
    const outputPath =
      options.outputPath ||
      path.join(
        os.tmpdir(),
        `voice-shortcut-${Date.now()}-${Math.random().toString(16).slice(2)}.wav`
      );
    const forceFile = options.forceFile !== false;

    const result = await this.executeTool(
      'p1_system',
      {
        action: 'speak',
        text: options.text,
        output_path: outputPath,
        force_file: forceFile,
        ...(options.voice ? { voice: options.voice } : {}),
        ...(options.speed !== undefined ? { speed: options.speed } : {}),
        ...(options.language ? { language: options.language } : {}),
      },
      options.agentId ?? 'root-agent',
      { sessionId: options.sessionId }
    );

    if (!result.success) {
      throw new Error(result.error || result.response || 'TTS failed');
    }

    if (!fs.existsSync(outputPath)) {
      throw new Error(`TTS output file missing at ${outputPath}`);
    }

    return { outputPath, toolResult: result };
  }

  /**
   * Execute a custom tool without type checking.
   * Use this for user-created custom tools or tools without schemas.
   * For first-party tools, use executeTool() to get compile-time validation.
   */
  async executeCustomTool(
    toolName: string,
    args: Record<string, unknown>,
    agentId: string,
    options?: ExecuteToolOptions
  ): Promise<ToolExecutionResult> {
    const initialResult = await this.executeToolUntyped(toolName, args, agentId, options);

    const autoWaitDeferred = readBooleanEnv('AGLIT_E2E_AUTO_WAIT_DEFERRED', true);
    if (!autoWaitDeferred || initialResult.success) {
      return initialResult;
    }

    const executionId = this.extractDeferredExecutionId(
      `${initialResult.error ?? ''}\n${initialResult.response ?? ''}`
    );
    if (!executionId) {
      return initialResult;
    }

    const waitSecondsRaw = Number(process.env.AGLIT_E2E_DEFERRED_WAIT_SECONDS);
    const waitSeconds =
      Number.isFinite(waitSecondsRaw) && waitSecondsRaw > 0
        ? Math.min(Math.floor(waitSecondsRaw), 900)
        : 300;
    const waitTimeoutMs = Math.max(options?.timeout ?? 0, waitSeconds * 1000 + 120000, 360000);
    const waitSessionId =
      options?.sessionId === null
        ? undefined
        : (options?.sessionId ?? initialResult.sessionId ?? 'hidden');

    const waitResult = await this.executeTool(
      'p1_system',
      {
        action: 'wait',
        seconds: waitSeconds,
        tool_execution_id: executionId,
        poll_interval_ms: 1000,
      } as unknown as ToolInput<'p1_system'>,
      agentId,
      {
        timeout: waitTimeoutMs,
        sessionId: waitSessionId,
        reason: `Wait for deferred custom tool execution ${executionId}`,
      }
    );

    if (!waitResult.success) {
      return waitResult;
    }

    const deferredFromFile = this.readDeferredToolResultFromWait(waitResult, waitSessionId);
    return deferredFromFile ?? waitResult;
  }

  private extractDeferredExecutionId(text: string): string | undefined {
    const direct = text.match(/Tool execution ID:\s*([0-9a-f-]{36})/i);
    if (direct?.[1]) return direct[1];
    const inline = text.match(/tool_execution_id:\s*([0-9a-f-]{36})/i);
    if (inline?.[1]) return inline[1];
    return undefined;
  }

  private extractToolUseFilePathFromWait(waitResult: ToolExecutionResult): string | undefined {
    const metaPath = waitResult.rawResult?._meta?.result?.toolUseFilePath;
    if (typeof metaPath === 'string' && metaPath.trim()) {
      return metaPath.trim();
    }
    const textPathMatch = (waitResult.response || '').match(/toolUseFile:\s*(.+)/i);
    if (textPathMatch?.[1]) {
      return textPathMatch[1].trim();
    }
    return undefined;
  }

  private textFromToolResultShape(toolResult: any): string {
    if (!toolResult) return '';
    const content = toolResult?.content;
    if (Array.isArray(content)) {
      return content
        .filter((chunk: any) => chunk?.type === 'text' && typeof chunk?.text === 'string')
        .map((chunk: any) => chunk.text)
        .join('\n');
    }
    if (typeof toolResult?.text === 'string') return toolResult.text;
    if (typeof content === 'string') return content;
    return '';
  }

  private readDeferredToolResultFromWait(
    waitResult: ToolExecutionResult,
    sessionId?: string
  ): ToolExecutionResult | null {
    try {
      const toolUseFilePath = this.extractToolUseFilePathFromWait(waitResult);
      if (!toolUseFilePath || !fs.existsSync(toolUseFilePath)) {
        return null;
      }
      const raw = fs.readFileSync(toolUseFilePath, 'utf-8');
      const record = JSON.parse(raw) as any;
      const toolResponse = record?.response ?? record;
      const text = this.textFromToolResultShape(toolResponse);
      const isError = toolResponse?.isError === true || record?.isError === true;
      return {
        success: !isError,
        response: text,
        error: isError ? text : undefined,
        rawResult: toolResponse,
        sessionId,
      };
    } catch {
      return null;
    }
  }

  /**
   * Execute a tool without type checking.
   * Useful for negative tests or tools without schemas.
   */
  async executeToolUntyped(
    toolName: string,
    args: Record<string, unknown>,
    agentId: string,
    options?: ExecuteToolOptions
  ): Promise<ToolExecutionResult> {
    return this.executeTool(
      toolName as TypedToolId,
      args as ToolInput<TypedToolId>,
      agentId,
      options
    );
  }

  /**
   * Extract windowId from a tool result.
   */
  extractWindowId(result: ToolExecutionResult): string | undefined {
    const meta = result.rawResult?._meta;
    const windowId = meta?.windowId ?? meta?.metadata?.windowId ?? result.rawResult?.windowId;
    if (typeof windowId === 'string' && windowId.trim().length > 0) {
      return windowId.trim();
    }
    return undefined;
  }

  /**
   * Check if a result looks like a provider misconfiguration (missing API key, etc.)
   */
  looksLikeProviderMisconfiguration(result: ToolExecutionResult): boolean {
    const haystack = `${result.error ?? ''} ${result.response ?? ''}`.toLowerCase();
    if (!haystack.trim()) {
      return false;
    }

    const patterns = [
      'provider finished without returning',
      'provider exited with code',
      'api key',
      'authentication',
      'unauthorized',
      'rate limit',
      'quota',
      'access denied',
      'not configured',
      'provider error',
      'missing api key',
      'no provider available',
      'fetch failed',
      'connection refused',
      'cannot connect',
      'econnrefused',
    ];

    return patterns.some(pattern => haystack.includes(pattern));
  }

  /**
   * Parse JSON from a response text, returning null if invalid.
   */
  parseStructuredResponse(responseText: string): any {
    try {
      return JSON.parse(responseText);
    } catch {
      return null;
    }
  }

  private trackSessionId(sessionId?: string): void {
    if (!sessionId || typeof sessionId !== 'string') {
      return;
    }
    const trimmed = sessionId.trim();
    if (!trimmed) {
      return;
    }
    this.trackedSessionIds.add(trimmed);
  }

  private getToolResultData(result: ToolExecutionResult): any {
    const metaResult = result.rawResult?._meta?.result;
    if (metaResult !== undefined) {
      return metaResult;
    }
    const parsed = this.parseStructuredResponse(result.response);
    if (parsed !== null) {
      return parsed;
    }
    return result.rawResult ?? null;
  }
}
