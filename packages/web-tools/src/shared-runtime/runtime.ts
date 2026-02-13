import * as crypto from 'crypto';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';

// Minimal Local SDK IPC client for action-tools.
// We intentionally keep this dependency-free (no @aglit-ai/sdk import) because action-tools are
// executed in multiple contexts (dev/prod, bundled/unbundled) and a copied/minified SDK client has
// previously caused "awaited call exits early" failures. This client speaks the same JSONL protocol.

type LocalSdkIpcConfig = {
  endpoint: string;
  token: string;
  transport?: string;
};

type IpcEnvelope = {
  id: string;
  request: { method: string; path: string; body?: unknown; headers?: Record<string, string> };
};

type IpcResponse =
  | { type: 'handshake'; ok: boolean; error?: string }
  | { id: string; ok: boolean; result?: unknown; error?: string };

const HANDSHAKE_TYPE = 'handshake';

const defaultUserDataPath = (): string => {
  const isDevMode =
    process.env.AGLIT_DEV_MODE === '1' ||
    process.env.NODE_ENV === 'development' ||
    process.env.AGLIT_ENV === 'development';

  if (process.platform === 'darwin') {
    const dev = path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI (Dev)');
    const prod = path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI');
    return isDevMode ? dev : prod;
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, isDevMode ? 'Aglit AI (Dev)' : 'Aglit AI');
  }
  return path.join(os.homedir(), '.config', isDevMode ? 'Aglit AI (Dev)' : 'Aglit AI');
};

const resolveIpcConfigPath = (): string => {
  const override = process.env.AGLIT_SDK_IPC_CONFIG_PATH;
  if (override && override.trim()) return override.trim();

  const ipcDir =
    process.env.AGLIT_SDK_IPC_DIR?.trim() ||
    path.join(process.env.AGLIT_USER_DATA_PATH?.trim() || defaultUserDataPath(), 'ipc');
  return path.join(ipcDir, 'sdk-ipc.json');
};

const loadIpcConfig = (configPath: string): LocalSdkIpcConfig => {
  const raw = fs.readFileSync(configPath, 'utf8');
  const parsed = JSON.parse(raw) as Partial<LocalSdkIpcConfig>;
  const endpoint = typeof parsed.endpoint === 'string' ? parsed.endpoint : '';
  const token = typeof parsed.token === 'string' ? parsed.token : '';
  if (!endpoint || !token) {
    throw new Error('Local SDK IPC config is missing endpoint or token.');
  }
  return { endpoint, token, transport: parsed.transport };
};

class PersistentIpcConnection {
  private socket: net.Socket | null = null;
  private buffer = '';
  private readyPromise: Promise<void> | null = null;
  private readyResolve?: () => void;
  private readyReject?: (err: Error) => void;
  private config: LocalSdkIpcConfig;
  private pending = new Map<
    string,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();

  constructor(private configPath: string) {
    this.config = loadIpcConfig(configPath);
  }

  private restart(): void {
    if (this.socket) {
      this.socket.destroy();
      this.socket = null;
    }
    if (this.readyReject) {
      this.readyReject(new Error('Local SDK IPC connection reset'));
    }
    this.readyPromise = null;
    this.readyResolve = undefined;
    this.readyReject = undefined;
  }

  private ensureConfig(): void {
    const latest = loadIpcConfig(this.configPath);
    if (latest.endpoint !== this.config.endpoint || latest.token !== this.config.token) {
      this.config = latest;
      this.restart();
    }
  }

  private ensureConnected(): Promise<void> {
    if (this.readyPromise) return this.readyPromise;
    this.ensureConfig();

    if (!this.socket) {
      this.socket = net.createConnection(this.config.endpoint);
      // IMPORTANT:
      // Do NOT call socket.unref() here.
      //
      // These action tools are short-lived, but Node can exit even while there are unresolved
      // Promises if the only remaining "handles" are unref'd. That caused tools to terminate
      // immediately after sending the IPC request, returning only the first log line:
      //   "[runTool] Calling ..."
      //
      // We rely on the IPC socket to keep the event loop alive until the response arrives.
      this.socket.setEncoding('utf8');
      this.socket.on('connect', () => this.sendHandshake());
      this.socket.on('data', chunk => this.handleData(chunk));
      this.socket.on('error', err => this.handleError(err));
      this.socket.on('close', () => this.handleClose());
    }

    this.readyPromise = new Promise((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    return this.readyPromise;
  }

  private sendHandshake(): void {
    if (!this.socket) return;
    this.socket.write(`${JSON.stringify({ type: HANDSHAKE_TYPE, token: this.config.token })}\n`);
  }

  private handleData(chunk: string | Buffer): void {
    const data = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    this.buffer += data;
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() ?? '';

    for (const line of lines) {
      if (!line.trim()) continue;
      let parsed: IpcResponse;
      try {
        parsed = JSON.parse(line) as IpcResponse;
      } catch (err) {
        this.handleError(err as Error);
        continue;
      }

      if ('type' in parsed && parsed.type === HANDSHAKE_TYPE) {
        if (parsed.ok) {
          this.readyResolve?.();
        } else {
          this.readyReject?.(new Error(parsed.error || 'Local SDK IPC handshake rejected'));
          this.restart();
        }
        continue;
      }

      const id = typeof (parsed as any).id === 'string' ? (parsed as any).id : '';
      if (!id) continue;

      const pending = this.pending.get(id);
      if (!pending) continue;

      clearTimeout(pending.timer);
      this.pending.delete(id);

      if (!(parsed as any).ok) {
        pending.reject(new Error((parsed as any).error || 'Local SDK IPC error'));
        continue;
      }

      pending.resolve((parsed as any).result);
    }
  }

  private handleError(error: Error): void {
    if (this.readyReject) {
      this.readyReject(error);
    }
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.restart();
  }

  private handleClose(): void {
    this.handleError(new Error('Local SDK IPC connection closed'));
  }

  async send(payload: IpcEnvelope, timeoutMs: number): Promise<unknown> {
    const attemptSend = async (): Promise<unknown> => {
      await this.ensureConnected();
      if (!this.socket) throw new Error('Local SDK IPC connection is not available');

      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pending.delete(payload.id);
          reject(new Error(`Local SDK IPC timeout after ${timeoutMs}ms`));
        }, timeoutMs);

        this.pending.set(payload.id, { resolve, reject, timer });
        this.socket!.write(`${JSON.stringify(payload)}\n`);
      });
    };

    try {
      return await attemptSend();
    } catch (error) {
      // HMR / Electron restarts can leave a stale socket path briefly. One retry keeps the
      // action tools resilient without masking persistent failures.
      const message = error instanceof Error ? error.message : String(error);
      const retryable =
        /ECONNREFUSED/i.test(message) ||
        /ENOENT/i.test(message) ||
        /handshake/i.test(message) ||
        /connection closed/i.test(message);
      if (!retryable) {
        throw error;
      }
      this.restart();
      await sleep(150);
      return await attemptSend();
    }
  }
}

const connectionPool = new Map<string, PersistentIpcConnection>();
const getConnection = (configPath: string): PersistentIpcConnection => {
  if (!connectionPool.has(configPath)) {
    connectionPool.set(configPath, new PersistentIpcConnection(configPath));
  }
  return connectionPool.get(configPath)!;
};

const callLocalSdkIpc = async (
  request: IpcEnvelope['request'],
  options?: { timeoutMs?: number; configPath?: string }
): Promise<unknown> => {
  const configPath = options?.configPath?.trim() || resolveIpcConfigPath();
  const timeoutMs = options?.timeoutMs ?? 30_000;
  const id =
    typeof (crypto as any).randomUUID === 'function'
      ? (crypto as any).randomUUID()
      : crypto.randomBytes(16).toString('hex');
  return await getConnection(configPath).send({ id, request }, timeoutMs);
};

/** Arguments type that includes the required x_aglit_ai_tool_reason field */
type ToolArguments = { x_aglit_ai_tool_reason: string } & Record<string, unknown>;

// Default tool timeout
const DEFAULT_IPC_TIMEOUT_MS = 60_000;
const MAX_IPC_TIMEOUT_MS = 5 * 60_000;

export type ToolRunRequest = {
  toolName: string;
  args: Record<string, unknown>;
  reason: string;
  agentId?: string;
  sessionId?: string;
  timeoutMs?: number;
  hiddenFromConversation?: boolean;
};

export type WebToolChildError = {
  toolName: string;
  message: string;
  occurredAt: string;
  action?: string;
  windowId?: string;
};

type WebToolExecutionState = {
  windowId?: string;
  childToolErrors: WebToolChildError[];
};

const webToolExecutionState: WebToolExecutionState = {
  childToolErrors: [],
};

const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const setWindowId = (value: unknown): void => {
  const resolved = toNonEmptyString(value);
  if (resolved) {
    webToolExecutionState.windowId = resolved;
  }
};

const trackWindowIdFromArgs = (args: Record<string, unknown>): void => {
  setWindowId(args.windowId);
  setWindowId(args.tabId);
};

const extractWindowIdFromPayload = (payload: unknown): string | undefined => {
  if (!payload || typeof payload !== 'object') return undefined;

  const queue: unknown[] = [payload];
  const visited = new Set<unknown>();
  const priorityKeys = ['windowId', 'tabId', 'window', 'windows', 'result', '_meta', 'data'];
  let scanned = 0;
  const maxScanned = 96;

  while (queue.length > 0 && scanned < maxScanned) {
    const current = queue.shift();
    if (!current || typeof current !== 'object') continue;
    if (visited.has(current)) continue;
    visited.add(current);
    scanned += 1;

    if (Array.isArray(current)) {
      for (const entry of current) {
        queue.push(entry);
      }
      continue;
    }

    const record = current as Record<string, unknown>;
    const explicitWindowId = toNonEmptyString(record.windowId) || toNonEmptyString(record.tabId);
    if (explicitWindowId) {
      return explicitWindowId;
    }

    for (const key of priorityKeys) {
      if (record[key] !== undefined) {
        queue.push(record[key]);
      }
    }

    for (const value of Object.values(record)) {
      if (value && typeof value === 'object') {
        queue.push(value);
      }
    }
  }

  return undefined;
};

const appendChildToolError = (
  toolName: string,
  args: Record<string, unknown>,
  error: unknown
): void => {
  const message = error instanceof Error ? error.message : String(error);
  const action = toNonEmptyString(args.action);
  const windowId = toNonEmptyString(args.windowId) || toNonEmptyString(args.tabId);
  const entry: WebToolChildError = {
    toolName,
    message,
    occurredAt: new Date().toISOString(),
    ...(action ? { action } : {}),
    ...(windowId || webToolExecutionState.windowId
      ? { windowId: windowId || webToolExecutionState.windowId }
      : {}),
  };
  webToolExecutionState.childToolErrors.push(entry);
  if (webToolExecutionState.childToolErrors.length > 8) {
    webToolExecutionState.childToolErrors.shift();
  }
};

const buildContinuationHint = (windowId?: string): string => {
  if (windowId) {
    return `Debug using windowId="${windowId}" and continue from that tab/window. Do not restart from scratch.`;
  }
  return 'Debug using the existing tab/window context and continue where the failure happened. Do not restart from scratch.';
};

export const getWebToolRuntimeState = (): {
  windowId?: string;
  childToolErrors: WebToolChildError[];
} => ({
  ...(webToolExecutionState.windowId ? { windowId: webToolExecutionState.windowId } : {}),
  childToolErrors: [...webToolExecutionState.childToolErrors],
});

export const resetWebToolRuntimeState = (): void => {
  delete webToolExecutionState.windowId;
  webToolExecutionState.childToolErrors.length = 0;
};

export const finalizeWebToolOutput = <T extends object>(
  output: T
): T & {
  tabId?: string;
  childToolErrors?: WebToolChildError[];
  continuationHint?: string;
} => {
  const normalized: Record<string, unknown> = { ...(output as Record<string, unknown>) };
  const outputWindowId =
    toNonEmptyString(normalized.windowId) || toNonEmptyString(normalized.tabId);
  const resolvedWindowId = outputWindowId || webToolExecutionState.windowId;

  if (resolvedWindowId) {
    normalized.windowId = resolvedWindowId;
    if (!toNonEmptyString(normalized.tabId)) {
      normalized.tabId = resolvedWindowId;
    }
  }

  if (webToolExecutionState.childToolErrors.length > 0) {
    normalized.childToolErrors = [...webToolExecutionState.childToolErrors];
    normalized.continuationHint = buildContinuationHint(resolvedWindowId);

    const latest =
      webToolExecutionState.childToolErrors[webToolExecutionState.childToolErrors.length - 1];
    const latestWindowId = latest.windowId || resolvedWindowId;
    const latestAction = latest.action ? ` (${latest.action})` : '';
    const childSummary = `Child tool failure: ${latest.toolName}${latestAction}${latestWindowId ? ` on windowId="${latestWindowId}"` : ''}: ${latest.message}`;
    const existingError = toNonEmptyString(normalized.error);
    if (existingError && !existingError.includes('Child tool failure:')) {
      normalized.error = `${existingError}\n${childSummary}\n${buildContinuationHint(latestWindowId)}`;
    } else if (!existingError && normalized.success === false) {
      normalized.error = `${childSummary}\n${buildContinuationHint(latestWindowId)}`;
    }
  } else if (normalized.success === false) {
    normalized.continuationHint = buildContinuationHint(resolvedWindowId);
  }

  return normalized as T & {
    tabId?: string;
    childToolErrors?: WebToolChildError[];
    continuationHint?: string;
  };
};

export const resolveAgentId = (): string => {
  return process.env.AGLIT_AGENT_ID || process.env.AGENT_ID || 'root-agent';
};

// Generate a random session ID for this process (persists across calls within same run)
const processSessionId = `tool-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;

export const resolveSessionId = (_fallbackPrefix: string): string => {
  const fromEnv = process.env.AGLIT_SESSION_ID || process.env.SESSION_ID || process.env.SESSION;
  if (fromEnv && fromEnv.trim()) {
    return fromEnv.trim();
  }
  // Use a unique session ID per process to avoid sharing browser windows between tools
  return processSessionId;
};

const resolveApiKey = (): string | undefined => {
  const key =
    process.env.PUBLIC_CHAT_API_KEY ||
    process.env.AGLIT_CHAT_API_KEY ||
    process.env.AGLIT_API_KEY ||
    '';
  return key.trim().length > 0 ? key.trim() : undefined;
};

const buildRequestId = (prefix: string): string => {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;
};

const resolveParentToolReason = (): string | undefined => {
  const raw = process.env.AGLIT_PARENT_TOOL_REASON;
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const composeToolReason = (reason: string, parentReason?: string): string => {
  const normalizedReason = reason.trim();
  if (!parentReason) {
    return normalizedReason;
  }
  // For custom tools, keep child tool calls pinned to the parent reason to avoid
  // per-subtool reason churn in chat/live-stream UI.
  return parentReason;
};

export const composeToolReasonForTest = composeToolReason;

export async function runTool(request: ToolRunRequest): Promise<unknown> {
  const agentId = request.agentId || resolveAgentId();
  const sessionId = request.sessionId || resolveSessionId('web-app-tool');
  const parentReason = resolveParentToolReason();
  const requestArgs: Record<string, unknown> = { ...request.args };
  trackWindowIdFromArgs(requestArgs);

  // Web/action tools should avoid stealing user focus by default.
  // Callers can override by explicitly setting openInBackground/background/active.
  if (request.toolName === 'p1_browser') {
    const action = typeof requestArgs.action === 'string' ? requestArgs.action : undefined;
    const hasExplicitFocusPreference =
      Object.prototype.hasOwnProperty.call(requestArgs, 'openInBackground') ||
      Object.prototype.hasOwnProperty.call(requestArgs, 'background') ||
      Object.prototype.hasOwnProperty.call(requestArgs, 'active');

    if (action === 'navigate' && !hasExplicitFocusPreference) {
      requestArgs.openInBackground = true;
    } else if (action === 'open_tab' && !hasExplicitFocusPreference) {
      requestArgs.background = true;
      requestArgs.active = false;
    }
  }

  // Build properly typed arguments with required x_aglit_ai_tool_reason
  const toolArgs: ToolArguments = {
    ...requestArgs,
    x_aglit_ai_tool_reason: composeToolReason(request.reason, parentReason),
  };

  const apiKey = resolveApiKey();
  const timeoutMs = Math.min(request.timeoutMs ?? DEFAULT_IPC_TIMEOUT_MS, MAX_IPC_TIMEOUT_MS);

  const body = {
    jsonrpc: '2.0',
    id: buildRequestId('tool'),
    params: {
      name: request.toolName,
      arguments: toolArgs,
      ...(request.hiddenFromConversation === true ? { hiddenFromConversation: true } : {}),
    },
    context: { agentId, sessionId },
  };

  const debug =
    process.env.AGLIT_ACTION_TOOL_DEBUG === '1' || process.env.AGLIT_ACTION_TOOL_DEBUG === 'true';
  if (debug) {
    console.error(`[runTool] Calling ${request.toolName} with timeout ${timeoutMs}ms`);
  }
  try {
    const result = await callLocalSdkIpc(
      {
        method: 'POST',
        path: `/agents/${encodeURIComponent(agentId)}/tools/execute`,
        body,
        headers: apiKey ? { 'x-api-key': apiKey } : undefined,
      },
      { timeoutMs }
    );
    if (debug) {
      console.error(`[runTool] ${request.toolName} completed`);
    }
    setWindowId(extractWindowIdFromPayload(result));

    return { data: result };
  } catch (error) {
    appendChildToolError(request.toolName, requestArgs, error);
    if (debug) {
      console.error(
        `[runTool] ${request.toolName} error:`,
        error instanceof Error ? error.message : String(error)
      );
    }
    throw error;
  }
}

export function unwrapToolResult(response: any): any | null {
  const result = response?.data?.result ?? response?.result ?? null;
  if (!result) return null;
  if (result._meta && typeof result._meta === 'object') {
    const merged: any = { ...result, ...result._meta };
    // Some tools stash the structured output under `_meta.result` to avoid polluting the
    // top-level meta namespace. Surface it here for action-tools to consume consistently.
    if (result._meta.result && typeof result._meta.result === 'object') {
      Object.assign(merged, result._meta.result);
    }
    return merged;
  }
  return result;
}

export const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
