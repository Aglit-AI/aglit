import * as crypto from 'crypto';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { resolveToolInput } from './args.js';
const HANDSHAKE_TYPE = 'handshake';
const parseTimeoutMs = (value, fallbackMs) => {
    if (!value || !value.trim()) {
        return fallbackMs;
    }
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0) {
        return fallbackMs;
    }
    return Math.max(1000, Math.floor(parsed));
};
const IPC_CONNECT_TIMEOUT_MS = parseTimeoutMs(process.env.AGLIT_LOCAL_SDK_IPC_CONNECT_TIMEOUT_MS, 15000);
const IPC_HANDSHAKE_TIMEOUT_MS = parseTimeoutMs(process.env.AGLIT_LOCAL_SDK_IPC_HANDSHAKE_TIMEOUT_MS, 15000);
const defaultUserDataPath = () => {
    const isDevMode = process.env.AGLIT_DEV_MODE === '1' ||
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
const resolveIpcConfigPath = () => {
    const override = process.env.AGLIT_SDK_IPC_CONFIG_PATH;
    if (override && override.trim())
        return override.trim();
    const ipcDir = process.env.AGLIT_SDK_IPC_DIR?.trim() ||
        path.join(process.env.AGLIT_USER_DATA_PATH?.trim() || defaultUserDataPath(), 'ipc');
    return path.join(ipcDir, 'sdk-ipc.json');
};
const loadIpcConfig = (configPath) => {
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw);
    const endpoint = typeof parsed.endpoint === 'string' ? parsed.endpoint : '';
    const token = typeof parsed.token === 'string' ? parsed.token : '';
    if (!endpoint || !token) {
        throw new Error('Local SDK IPC config is missing endpoint or token.');
    }
    return { endpoint, token, transport: parsed.transport };
};
class PersistentIpcConnection {
    constructor(configPath) {
        this.configPath = configPath;
        this.socket = null;
        this.buffer = '';
        this.readyPromise = null;
        this.pending = new Map();
        this.config = loadIpcConfig(configPath);
    }
    clearConnectionTimers() {
        if (this.connectTimeout) {
            clearTimeout(this.connectTimeout);
            this.connectTimeout = undefined;
        }
        if (this.handshakeTimeout) {
            clearTimeout(this.handshakeTimeout);
            this.handshakeTimeout = undefined;
        }
    }
    restart() {
        this.clearConnectionTimers();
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
    ensureConfig() {
        const latest = loadIpcConfig(this.configPath);
        if (latest.endpoint !== this.config.endpoint || latest.token !== this.config.token) {
            this.config = latest;
            this.restart();
        }
    }
    ensureConnected() {
        if (this.readyPromise)
            return this.readyPromise;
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
            this.connectTimeout = setTimeout(() => {
                this.handleError(new Error(`Local SDK IPC connect timeout after ${IPC_CONNECT_TIMEOUT_MS}ms`));
            }, IPC_CONNECT_TIMEOUT_MS);
            this.socket.on('connect', () => {
                this.clearConnectionTimers();
                this.sendHandshake();
            });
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
    sendHandshake() {
        if (!this.socket)
            return;
        this.handshakeTimeout = setTimeout(() => {
            this.handleError(new Error(`Local SDK IPC handshake timeout after ${IPC_HANDSHAKE_TIMEOUT_MS}ms`));
        }, IPC_HANDSHAKE_TIMEOUT_MS);
        this.socket.write(`${JSON.stringify({ type: HANDSHAKE_TYPE, token: this.config.token })}\n`);
    }
    handleData(chunk) {
        const data = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        this.buffer += data;
        const lines = this.buffer.split('\n');
        this.buffer = lines.pop() ?? '';
        for (const line of lines) {
            if (!line.trim())
                continue;
            let parsed;
            try {
                parsed = JSON.parse(line);
            }
            catch (err) {
                this.handleError(err);
                continue;
            }
            if ('type' in parsed && parsed.type === HANDSHAKE_TYPE) {
                if (this.handshakeTimeout) {
                    clearTimeout(this.handshakeTimeout);
                    this.handshakeTimeout = undefined;
                }
                if (parsed.ok) {
                    this.readyResolve?.();
                }
                else {
                    this.readyReject?.(new Error(parsed.error || 'Local SDK IPC handshake rejected'));
                    this.restart();
                }
                continue;
            }
            const id = typeof parsed.id === 'string' ? parsed.id : '';
            if (!id)
                continue;
            const pending = this.pending.get(id);
            if (!pending)
                continue;
            if (pending.timer) {
                clearTimeout(pending.timer);
            }
            this.pending.delete(id);
            if (!parsed.ok) {
                pending.reject(new Error(parsed.error || 'Local SDK IPC error'));
                continue;
            }
            pending.resolve(parsed.result);
        }
    }
    handleError(error) {
        if (this.readyReject) {
            this.readyReject(error);
        }
        for (const pending of this.pending.values()) {
            if (pending.timer) {
                clearTimeout(pending.timer);
            }
            pending.reject(error);
        }
        this.pending.clear();
        this.restart();
    }
    handleClose() {
        this.handleError(new Error('Local SDK IPC connection closed'));
    }
    close() {
        this.handleError(new Error('Local SDK IPC connection closed by client'));
    }
    async send(payload) {
        const attemptSend = async () => {
            await this.ensureConnected();
            if (!this.socket)
                throw new Error('Local SDK IPC connection is not available');
            return await new Promise((resolve, reject) => {
                this.pending.set(payload.id, { resolve, reject });
                this.socket.write(`${JSON.stringify(payload)}\n`);
            });
        };
        try {
            return await attemptSend();
        }
        catch (error) {
            // HMR / Electron restarts can leave a stale socket path briefly. One retry keeps the
            // action tools resilient without masking persistent failures.
            const message = error instanceof Error ? error.message : String(error);
            const retryable = /ECONNREFUSED/i.test(message) ||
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
const connectionPool = new Map();
const getConnection = (configPath) => {
    if (!connectionPool.has(configPath)) {
        connectionPool.set(configPath, new PersistentIpcConnection(configPath));
    }
    return connectionPool.get(configPath);
};
const resetConnection = (configPath) => {
    const existing = connectionPool.get(configPath);
    if (existing) {
        existing.close();
        connectionPool.delete(configPath);
    }
};
const closeAllConnections = () => {
    for (const [configPath, connection] of connectionPool.entries()) {
        try {
            connection.close();
        }
        catch {
            // Best-effort cleanup only.
        }
        connectionPool.delete(configPath);
    }
};
const SOCKET_RETRYABLE_PATTERNS = [
    /Local SDK IPC connection closed/i,
    /Local SDK IPC handshake/i,
    /Local SDK IPC connection reset/i,
    /ECONNREFUSED/i,
    /ECONNRESET/i,
    /EPIPE/i,
    /ENOENT/i,
];
const SOCKET_RETRY_DELAYS_MS = [150, 350, 700];
const shouldRetrySocket = (message) => SOCKET_RETRYABLE_PATTERNS.some(pattern => pattern.test(message));
const callLocalSdkIpc = async (request, options) => {
    const configPath = options?.configPath?.trim() || resolveIpcConfigPath();
    const id = typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : crypto.randomBytes(16).toString('hex');
    const payload = { id, request };
    const maxSocketAttempts = SOCKET_RETRY_DELAYS_MS.length + 1;
    for (let attempt = 1; attempt <= maxSocketAttempts; attempt += 1) {
        try {
            return await getConnection(configPath).send(payload);
        }
        catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            const canRetry = shouldRetrySocket(message) && attempt < maxSocketAttempts;
            if (!canRetry) {
                throw error;
            }
            resetConnection(configPath);
            await sleep(SOCKET_RETRY_DELAYS_MS[attempt - 1] ?? SOCKET_RETRY_DELAYS_MS.at(-1) ?? 300);
        }
    }
    throw new Error('Local SDK IPC retry attempts exhausted.');
};
// Default tool timeout
const DEFAULT_IPC_TIMEOUT_MS = 20000;
const MAX_IPC_TIMEOUT_MS = 5 * 60000;
const DEFERRED_POLL_MIN_WAIT_MS = 15000;
const DEFERRED_POLL_MAX_WAIT_MS = 90000;
const DEFERRED_POLL_TIMEOUT_MS = 20000;
const DEFERRED_POLL_INTERVALS_MS = [1500, 2200, 3000, 4200, 5500];
const webToolExecutionState = {
    childToolErrors: [],
    recentToolCalls: [],
};
let hasSeededExecutionStateFromInput = false;
const browserToolLanes = new Map();
const MAX_CHILD_TOOL_ERRORS = 8;
const MAX_RECENT_TOOL_CALLS = 8;
const BROWSER_LANE_DEFAULT_COOLDOWN_MS = 2500;
const BROWSER_LANE_MIN_COOLDOWN_MS = 1200;
const BROWSER_LANE_MAX_COOLDOWN_MS = 15000;
const BROWSER_LANE_TIMEOUT_PATTERN = /timeout after (\d+)ms/i;
const BROWSER_LANE_CONTENTION_PATTERN = /busy with another debugger operation|another debugger operation|debugger operation in progress|local sdk ipc timeout|native messaging timeout|timed out|connection closed/i;
const BROWSER_LANE_DEBUG = process.env.AGLIT_BROWSER_LANE_DEBUG === '1' || process.env.AGLIT_BROWSER_LANE_DEBUG === 'true';
const TRACE_ARG_KEYS = [
    'action',
    'windowId',
    'tabId',
    'url',
    'selector',
    'filePath',
    'file_path',
    'path',
    'appId',
    'query',
    'streamId',
    'timeout',
];
const toNonEmptyString = (value) => {
    if (typeof value !== 'string')
        return undefined;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
};
const toNonEmptyIdentifier = (value) => {
    if (typeof value === 'string') {
        const trimmed = value.trim();
        return trimmed.length > 0 ? trimmed : undefined;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
        return String(Math.trunc(value));
    }
    return undefined;
};
const buildBrowserToolLaneKey = (sessionId, args) => {
    const tabId = toNonEmptyIdentifier(args.tabId);
    if (tabId)
        return `${sessionId}:tab:${tabId}`;
    const windowId = toNonEmptyIdentifier(args.windowId);
    if (windowId)
        return `${sessionId}:window:${windowId}`;
    return `${sessionId}:global`;
};
const acquireBrowserToolLane = async (laneKey, context) => {
    const lane = browserToolLanes.get(laneKey) ?? {
        tail: Promise.resolve(),
        cooldownUntilMs: 0,
    };
    browserToolLanes.set(laneKey, lane);
    const prior = lane.tail.catch(() => undefined);
    let released = false;
    let release;
    lane.tail = new Promise(resolve => {
        release = () => {
            if (released)
                return;
            released = true;
            resolve();
        };
    });
    const queuedAtMs = Date.now();
    await prior;
    const queueWaitMs = Date.now() - queuedAtMs;
    if (queueWaitMs >= 150 || BROWSER_LANE_DEBUG) {
        console.warn(`[WebToolRuntime] browser_lane_acquired lane=${laneKey} waitMs=${queueWaitMs} tool=${context?.toolName || 'unknown'} action=${context?.action || 'unknown'} session=${context?.sessionId || 'unknown'}`);
    }
    const cooldownWaitMs = lane.cooldownUntilMs - Date.now();
    if (cooldownWaitMs > 0) {
        console.warn(`[WebToolRuntime] browser_lane_cooldown_wait lane=${laneKey} waitMs=${cooldownWaitMs} tool=${context?.toolName || 'unknown'} action=${context?.action || 'unknown'} session=${context?.sessionId || 'unknown'}`);
        await sleep(cooldownWaitMs);
    }
    return { lane, release };
};
const applyBrowserToolLaneCooldown = (lane, errorMessage) => {
    if (!BROWSER_LANE_CONTENTION_PATTERN.test(errorMessage)) {
        return null;
    }
    const timeoutMatch = errorMessage.match(BROWSER_LANE_TIMEOUT_PATTERN);
    const timeoutMs = timeoutMatch ? Number(timeoutMatch[1]) : Number.NaN;
    const derivedCooldownMs = Number.isFinite(timeoutMs)
        ? Math.max(BROWSER_LANE_MIN_COOLDOWN_MS, Math.floor(timeoutMs * 0.35))
        : BROWSER_LANE_DEFAULT_COOLDOWN_MS;
    const cooldownMs = Math.min(BROWSER_LANE_MAX_COOLDOWN_MS, derivedCooldownMs);
    lane.cooldownUntilMs = Math.max(lane.cooldownUntilMs, Date.now() + cooldownMs);
    return cooldownMs;
};
const deriveCustomToolIdFromCwd = () => {
    try {
        const cwdName = path.basename(process.cwd()).trim();
        if (/^(custom[_-]|seed_custom[_-])/i.test(cwdName)) {
            return cwdName;
        }
    }
    catch {
        // Fall back to env-derived IDs when cwd inspection fails.
    }
    return undefined;
};
const isAbsolutePathPortable = (value) => path.isAbsolute(value) || /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith('\\\\');
const hasUriScheme = (value) => /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(value);
const isLikelyUri = (value) => hasUriScheme(value) && !/^[a-zA-Z]:[\\/]/.test(value);
const normalizeFileUri = (value) => {
    if (!/^file:\/\//i.test(value))
        return value;
    try {
        return fileURLToPath(value);
    }
    catch {
        return value;
    }
};
const expandHomePath = (value) => {
    if (value === '~')
        return os.homedir();
    if (value.startsWith(`~${path.sep}`) || value.startsWith('~/') || value.startsWith('~\\')) {
        return path.join(os.homedir(), value.slice(2));
    }
    return value;
};
const pathExistsAsFile = (value) => {
    try {
        return fs.statSync(value).isFile();
    }
    catch {
        return false;
    }
};
const resolveSessionRootPath = () => {
    const userDataPath = toNonEmptyString(process.env.AGLIT_USER_DATA_PATH);
    const sessionId = toNonEmptyString(process.env.AGLIT_SESSION_ID) ||
        toNonEmptyString(process.env.SESSION_ID) ||
        toNonEmptyString(process.env.SESSION);
    const agentId = toNonEmptyString(process.env.AGLIT_AGENT_ID) ||
        toNonEmptyString(process.env.AGENT_ID) ||
        'root-agent';
    if (!userDataPath || !sessionId)
        return undefined;
    return path.join(userDataPath, 'agents', agentId, 'sessions', sessionId);
};
const resolveBrowserSelectFilePath = (filePath) => {
    const inputPath = expandHomePath(normalizeFileUri(filePath.trim()));
    if (!inputPath)
        return filePath;
    if (isLikelyUri(inputPath))
        return inputPath;
    if (isAbsolutePathPortable(inputPath))
        return inputPath;
    const sessionRoot = resolveSessionRootPath();
    const cwd = process.cwd();
    const candidatePaths = [
        ...(sessionRoot ? [path.resolve(sessionRoot, inputPath)] : []),
        path.resolve(cwd, inputPath),
    ];
    const uniqueCandidates = Array.from(new Set(candidatePaths));
    for (const candidate of uniqueCandidates) {
        if (pathExistsAsFile(candidate)) {
            return candidate;
        }
    }
    // Best effort fallback when file does not exist yet (e.g. race with writer).
    if (sessionRoot) {
        return path.resolve(sessionRoot, inputPath);
    }
    return path.resolve(cwd, inputPath);
};
const normalizeBrowserSelectFileArgs = (toolName, args) => {
    if (toolName !== 'p1_browser')
        return;
    if (toNonEmptyString(args.action) !== 'select_file')
        return;
    const filePath = toNonEmptyString(args.filePath);
    if (!filePath)
        return;
    args.filePath = resolveBrowserSelectFilePath(filePath);
};
export const resolveBrowserSelectFilePathForTest = resolveBrowserSelectFilePath;
const setWindowId = (value) => {
    const resolved = toNonEmptyIdentifier(value);
    if (resolved) {
        webToolExecutionState.windowId = resolved;
    }
};
const setTabId = (value) => {
    const resolved = toNonEmptyIdentifier(value);
    if (resolved) {
        webToolExecutionState.tabId = resolved;
    }
};
const seedExecutionStateFromToolInput = () => {
    if (hasSeededExecutionStateFromInput)
        return;
    hasSeededExecutionStateFromInput = true;
    try {
        const input = resolveToolInput({ requireAction: false });
        const seededWindowIdRaw = toNonEmptyIdentifier(input.windowId);
        const seededWindowId = isSyntheticBrowserWindowId(seededWindowIdRaw)
            ? undefined
            : seededWindowIdRaw;
        const seededTabId = toNonEmptyIdentifier(input.tabId);
        if (seededWindowId) {
            webToolExecutionState.windowId = seededWindowId;
        }
        if (seededTabId) {
            webToolExecutionState.tabId = seededTabId;
        }
    }
    catch {
        // Best-effort seeding only.
    }
};
const clearTabId = () => {
    delete webToolExecutionState.tabId;
};
const isSyntheticBrowserWindowId = (value) => {
    const normalized = toNonEmptyIdentifier(value);
    return Boolean(normalized &&
        (/^web-auto-/i.test(normalized) ||
            /^browser-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(normalized)));
};
const trackWindowIdFromArgs = (args) => {
    setTabId(args.tabId);
};
const TAB_REQUIRED_BROWSER_ACTIONS = new Set([
    'execute_javascript',
    'query_dom',
    'add_script',
    'update_script',
    'start_recording_actions',
    'stop_recording_actions',
    'close_tab',
    'switch_tab',
    'click',
    'type',
    'scroll',
    'type_text',
    'view',
    'view_logs',
    'view_assets',
    'select_file',
    'download_file',
    'check_download_progress',
]);
const browserActionRequiresTabId = (action) => Boolean(action && TAB_REQUIRED_BROWSER_ACTIONS.has(action));
const extractBrowserTargetFromPayload = (payload) => {
    if (!payload || typeof payload !== 'object')
        return {};
    const queue = [payload];
    const visited = new Set();
    const priorityKeys = [
        'targetWindowId',
        'targetTabId',
        'windowId',
        'tabId',
        'window',
        'windows',
        'result',
        '_meta',
        'data',
    ];
    let scanned = 0;
    const maxScanned = 96;
    while (queue.length > 0 && scanned < maxScanned) {
        const current = queue.shift();
        if (!current || typeof current !== 'object')
            continue;
        if (visited.has(current))
            continue;
        visited.add(current);
        scanned += 1;
        if (Array.isArray(current)) {
            for (const entry of current) {
                queue.push(entry);
            }
            continue;
        }
        const record = current;
        const explicitTargetWindowId = toNonEmptyIdentifier(record.targetWindowId);
        const explicitTargetTabId = toNonEmptyIdentifier(record.targetTabId);
        const explicitWindowId = toNonEmptyIdentifier(record.windowId);
        const explicitTabId = toNonEmptyIdentifier(record.tabId);
        if (explicitTargetWindowId || explicitTargetTabId || explicitWindowId || explicitTabId) {
            return {
                ...(explicitTargetWindowId || explicitWindowId
                    ? { windowId: explicitTargetWindowId || explicitWindowId }
                    : {}),
                ...(explicitTargetTabId || explicitTabId
                    ? { tabId: explicitTargetTabId || explicitTabId }
                    : {}),
            };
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
    return {};
};
const appendChildToolError = (toolName, args, error) => {
    const message = error instanceof Error ? error.message : String(error);
    const action = toNonEmptyString(args.action);
    const tabId = toNonEmptyIdentifier(args.tabId);
    const entry = {
        toolName,
        message,
        occurredAt: new Date().toISOString(),
        ...(action ? { action } : {}),
        ...(tabId ? { tabId } : {}),
    };
    webToolExecutionState.childToolErrors.push(entry);
    if (webToolExecutionState.childToolErrors.length > MAX_CHILD_TOOL_ERRORS) {
        webToolExecutionState.childToolErrors.shift();
    }
};
const sanitizeTraceArgValue = (value) => {
    if (value === undefined) {
        return undefined;
    }
    if (value === null) {
        return null;
    }
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) {
            return undefined;
        }
        return trimmed.length > 200 ? `${trimmed.slice(0, 200)}...` : trimmed;
    }
    if (typeof value === 'number' || typeof value === 'boolean') {
        return value;
    }
    return undefined;
};
const buildTraceArgumentSummary = (args) => {
    const summary = {};
    for (const key of TRACE_ARG_KEYS) {
        const value = sanitizeTraceArgValue(args[key]);
        if (value !== undefined) {
            summary[key] = value;
        }
    }
    return Object.keys(summary).length > 0 ? summary : undefined;
};
const appendToolCallTrace = (trace) => {
    webToolExecutionState.recentToolCalls.push(trace);
    if (webToolExecutionState.recentToolCalls.length > MAX_RECENT_TOOL_CALLS) {
        webToolExecutionState.recentToolCalls.shift();
    }
};
const compactRecoveryCallTrace = (trace) => ({
    callId: trace.callId,
    toolName: trace.toolName,
    status: trace.status,
    durationMs: trace.durationMs,
    ...(trace.action ? { action: trace.action } : {}),
    ...(trace.windowId ? { windowId: trace.windowId } : {}),
    ...(trace.tabId ? { tabId: trace.tabId } : {}),
    ...(trace.status === 'error' && trace.error ? { error: trace.error.slice(0, 240) } : {}),
});
const buildContinuationHint = (_windowId, tabId) => {
    if (tabId) {
        return `Inspect the browser page for tabId="${tabId}" first, or use this web tool's check/status action if it has one, then continue from that same tab. Do not restart from scratch.`;
    }
    return "Inspect the current browser page first, or use this web tool's check/status action if it has one, then continue where the failure happened. Do not restart from scratch.";
};
const buildBrowserFallbackHint = (_windowId, tabId) => {
    const target = tabId ? `tabId="${tabId}"` : 'the current provider tab';
    return `Fallback: first view the browser page for ${target}, then use this tool's check_status/check_result-style action if available before any browser click recovery. If browser recovery is still needed, do not click controls whose text or aria-label contains stop/generating/loading (including blue-square stop buttons). Only click a real enabled send/run/submit/create control after the page is idle, then wait for the final artifact URL or download control and download from that same tab instead of restarting the same custom tool call.`;
};
const DEFAULT_ADMIN_HINT = 'Your workspace may require an admin to approve this OAuth app/scopes before automation can continue.';
const WEB_TOOL_AUTH_PROFILES = [
    {
        key: 'google',
        profile: { loginUrl: 'https://accounts.google.com/', adminHint: DEFAULT_ADMIN_HINT },
    },
    {
        key: 'facebook',
        profile: {
            loginUrl: 'https://www.facebook.com/login/',
            adminHint: 'A Meta business admin may need to approve app access or requested permissions.',
        },
    },
    {
        key: 'instagram',
        profile: {
            loginUrl: 'https://www.instagram.com/accounts/login/',
            adminHint: 'A Meta business admin may need to approve app access or requested permissions.',
        },
    },
    {
        key: 'threads',
        profile: {
            loginUrl: 'https://www.threads.net/login',
            adminHint: 'A Meta business admin may need to approve app access or requested permissions.',
        },
    },
    {
        key: 'microsoft',
        profile: {
            loginUrl: 'https://login.microsoftonline.com/',
            adminHint: 'A Microsoft Entra/365 admin may need to grant tenant consent for this app.',
        },
    },
    {
        key: 'slack',
        profile: {
            loginUrl: 'https://slack.com/signin',
            adminHint: 'A Slack workspace admin may need to approve app installation/scopes.',
        },
    },
    {
        key: 'notion',
        profile: {
            loginUrl: 'https://www.notion.so/login',
            adminHint: 'A Notion workspace admin may need to approve the integration permissions.',
        },
    },
    {
        key: 'jira',
        profile: {
            loginUrl: 'https://id.atlassian.com/login',
            adminHint: 'An Atlassian org/site admin may need to approve Jira app access/scopes.',
        },
    },
    {
        key: 'confluence',
        profile: {
            loginUrl: 'https://id.atlassian.com/login',
            adminHint: 'An Atlassian org/site admin may need to approve Confluence app access/scopes.',
        },
    },
    {
        key: 'asana',
        profile: {
            loginUrl: 'https://app.asana.com/-/login',
            adminHint: 'An Asana workspace admin may need to allow this app/scopes.',
        },
    },
    {
        key: 'hubspot',
        profile: {
            loginUrl: 'https://app.hubspot.com/login',
            adminHint: 'A HubSpot super admin may need to approve this app and requested scopes.',
        },
    },
    {
        key: 'quickbooks',
        profile: {
            loginUrl: 'https://accounts.intuit.com/',
            adminHint: 'An Intuit company admin may need to authorize this app for the company.',
        },
    },
    {
        key: 'dropbox',
        profile: {
            loginUrl: 'https://www.dropbox.com/login',
            adminHint: 'A Dropbox team admin may need to approve this app/scopes.',
        },
    },
    {
        key: 'box',
        profile: {
            loginUrl: 'https://account.box.com/login',
            adminHint: 'A Box enterprise admin may need to approve this app in Admin Console.',
        },
    },
    {
        key: 'github',
        profile: {
            loginUrl: 'https://github.com/login',
            adminHint: 'A GitHub org admin may need to approve OAuth app access for this org.',
        },
    },
];
const AUTH_REQUIRED_PATTERN = /\b(not[_\s-]?logged[_\s-]?in(?:[_\s-]?or[_\s-]?blocked)?|login required|sign in|oauth|auth required|authentication required|missing oauth configuration|requires oauth|unauthorized|not authorized|forbidden)\b/i;
const ADMIN_REQUIRED_PATTERN = /\b(contact your admin|ask your admin|admin consent|administrator approval|workspace admin|org admin|tenant consent|not authorized by your organization|app is blocked)\b/i;
const looksLikeHttpUrl = (value) => typeof value === 'string' && /^https?:\/\//i.test(value.trim());
const resolveAuthProfileForTool = (toolId) => {
    const lower = toolId.toLowerCase();
    for (const entry of WEB_TOOL_AUTH_PROFILES) {
        if (lower.includes(entry.key)) {
            return entry.profile;
        }
    }
    return {
        adminHint: DEFAULT_ADMIN_HINT,
    };
};
const buildAuthBrowserFallbackHint = (tabId) => {
    const target = tabId ? `tabId="${tabId}"` : 'the current provider tab';
    return `LLM fallback: use p1_browser on ${target} to continue login/recovery in-place instead of restarting the flow.`;
};
const applyAuthFailureHints = (normalized, toolId, tabId) => {
    const sourceText = [
        toNonEmptyString(normalized.error),
        toNonEmptyString(normalized.response),
        toNonEmptyString(normalized.reason),
        normalized.data && typeof normalized.data === 'object'
            ? toNonEmptyString(normalized.data.error)
            : undefined,
    ]
        .filter(Boolean)
        .join('\n');
    if (!AUTH_REQUIRED_PATTERN.test(sourceText)) {
        return;
    }
    const adminRequired = ADMIN_REQUIRED_PATTERN.test(sourceText);
    const profile = resolveAuthProfileForTool(toolId);
    const browserFallbackHint = buildAuthBrowserFallbackHint(tabId);
    const actionHint = adminRequired
        ? profile.adminHint
        : 'Sign in to the provider account in the opened login page and continue from the same tab.';
    normalized.needsUserAction = true;
    normalized.reason = adminRequired ? 'admin_action_required' : 'oauth_required';
    normalized.ready = false;
    if (!looksLikeHttpUrl(normalized.url) && profile.loginUrl) {
        normalized.url = profile.loginUrl;
    }
    normalized.browserFallbackHint = browserFallbackHint;
    normalized.nextStepHint = `${actionHint} ${browserFallbackHint}`;
    const existingError = toNonEmptyString(normalized.error);
    const authSummary = `${actionHint}\n${browserFallbackHint}`;
    if (existingError && !existingError.includes(browserFallbackHint)) {
        normalized.error = `${existingError}\n${authSummary}`;
    }
    else if (!existingError && toNonEmptyString(sourceText)) {
        normalized.error = `${toNonEmptyString(sourceText)}\n${authSummary}`;
    }
};
export const getWebToolRuntimeState = () => ({
    ...(webToolExecutionState.windowId ? { windowId: webToolExecutionState.windowId } : {}),
    ...(webToolExecutionState.tabId ? { tabId: webToolExecutionState.tabId } : {}),
    childToolErrors: [...webToolExecutionState.childToolErrors],
    recentToolCalls: [...webToolExecutionState.recentToolCalls],
});
export const resetWebToolRuntimeState = () => {
    delete webToolExecutionState.windowId;
    delete webToolExecutionState.tabId;
    webToolExecutionState.childToolErrors.length = 0;
    webToolExecutionState.recentToolCalls.length = 0;
    hasSeededExecutionStateFromInput = false;
};
const resolveCustomToolId = () => {
    return (deriveCustomToolIdFromCwd() ||
        process.env.AGLIT_INTERNAL_CUSTOM_TOOL_ID ||
        process.env.CUSTOM_TOOL_ID ||
        process.env.AGLIT_TOOL_ID ||
        process.env.CUSTOM_TOOL_SCRIPT ||
        'unknown-web-tool');
};
const toPosixPath = (value) => value.split(path.sep).join('/');
const buildRecoveryContext = (resolvedWindowId, resolvedTabId, continuationHint) => {
    const recentToolCalls = webToolExecutionState.recentToolCalls.map(compactRecoveryCallTrace);
    const lastFailedCall = [...recentToolCalls].reverse().find(call => call.status === 'error');
    const observedToolNames = Array.from(new Set(recentToolCalls.map(call => call.toolName)));
    return {
        version: 1,
        kind: 'web-tool-recovery',
        platform: 'web',
        customToolId: resolveCustomToolId(),
        agentId: resolveAgentId(),
        sessionId: resolveSessionId('web-app-tool'),
        ...(resolvedWindowId ? { windowId: resolvedWindowId } : {}),
        ...(resolvedTabId ? { tabId: resolvedTabId } : {}),
        continuationHint,
        childToolErrors: [...webToolExecutionState.childToolErrors],
        recentToolCalls,
        ...(lastFailedCall ? { lastFailedCall } : {}),
        observedToolNames,
    };
};
const persistRecoveryContext = (context) => {
    const userDataPath = process.env.AGLIT_USER_DATA_PATH?.trim();
    const sessionId = process.env.AGLIT_SESSION_ID?.trim() ||
        process.env.SESSION_ID?.trim() ||
        process.env.SESSION?.trim();
    const agentId = process.env.AGLIT_AGENT_ID?.trim() || process.env.AGENT_ID?.trim() || 'root-agent';
    if (!userDataPath || !sessionId) {
        return undefined;
    }
    const fileName = `recovery-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}.json`;
    const relativePath = path.join('artifacts', 'web-tool-recovery', fileName);
    const absolutePath = path.join(userDataPath, 'agents', agentId, 'sessions', sessionId, relativePath);
    try {
        fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
        fs.writeFileSync(absolutePath, `${JSON.stringify(context, null, 2)}\n`, 'utf8');
        return {
            sessionPath: toPosixPath(path.join('agents', agentId, 'sessions', sessionId, relativePath)),
            absolutePath,
        };
    }
    catch {
        return undefined;
    }
};
const persistFullToolOutput = (output) => {
    const userDataPath = process.env.AGLIT_USER_DATA_PATH?.trim();
    const sessionId = process.env.AGLIT_SESSION_ID?.trim() ||
        process.env.SESSION_ID?.trim() ||
        process.env.SESSION?.trim();
    const agentId = process.env.AGLIT_AGENT_ID?.trim() || process.env.AGENT_ID?.trim() || 'root-agent';
    if (!userDataPath || !sessionId) {
        return undefined;
    }
    const fileName = `output-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}.json`;
    const relativePath = path.join('artifacts', 'web-tool-output', fileName);
    const absolutePath = path.join(userDataPath, 'agents', agentId, 'sessions', sessionId, relativePath);
    try {
        fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
        fs.writeFileSync(absolutePath, `${JSON.stringify(output, null, 2)}\n`, 'utf8');
        return {
            sessionPath: toPosixPath(path.join('agents', agentId, 'sessions', sessionId, relativePath)),
            absolutePath,
        };
    }
    catch {
        return undefined;
    }
};
const estimateJsonSize = (value) => {
    try {
        return JSON.stringify(value).length;
    }
    catch {
        return Number.MAX_SAFE_INTEGER;
    }
};
const looksVerbosePayload = (value) => {
    if (!value || typeof value !== 'object')
        return false;
    const record = value;
    if (estimateJsonSize(record) > 3000)
        return true;
    for (const [key, field] of Object.entries(record)) {
        if (typeof field === 'string' && field.length > 1200)
            return true;
        if (Array.isArray(field) && field.length > 15)
            return true;
        if (key === 'debugArtifacts' || key === 'imageUrls' || key === 'candidates')
            return true;
    }
    return false;
};
const truncateString = (value, maxLength) => {
    if (typeof value !== 'string')
        return undefined;
    if (value.length <= maxLength)
        return value;
    return `${value.slice(0, maxLength - 1)}…`;
};
const compactNewsData = (dataRecord) => {
    const rawHeadlines = Array.isArray(dataRecord.headlines) ? dataRecord.headlines : undefined;
    const rawArticles = Array.isArray(dataRecord.articles) ? dataRecord.articles : undefined;
    if (!rawHeadlines && !rawArticles)
        return undefined;
    const compact = {};
    const scalarKeys = [
        'fetchedAt',
        'pageUrl',
        'pageTitle',
        'headlineCount',
        'articleCount',
        'extractionMethod',
        'error',
    ];
    for (const key of scalarKeys) {
        if (dataRecord[key] !== undefined) {
            compact[key] = dataRecord[key];
        }
    }
    if (rawHeadlines) {
        const headlines = rawHeadlines
            .slice(0, 15)
            .map((entry) => {
            if (!entry || typeof entry !== 'object')
                return null;
            const record = entry;
            return {
                ...(typeof record.articleId === 'string' ? { articleId: record.articleId } : {}),
                ...(truncateString(record.title, 320)
                    ? { title: truncateString(record.title, 320) }
                    : {}),
                ...(typeof record.url === 'string' ? { url: record.url } : {}),
            };
        })
            .filter((entry) => Boolean(entry));
        compact.headlines = headlines;
    }
    if (rawArticles) {
        const articles = rawArticles
            .slice(0, 5)
            .map((entry) => {
            if (!entry || typeof entry !== 'object')
                return null;
            const record = entry;
            return {
                ...(typeof record.articleId === 'string' ? { articleId: record.articleId } : {}),
                ...(truncateString(record.title, 320)
                    ? { title: truncateString(record.title, 320) }
                    : {}),
                ...(typeof record.url === 'string' ? { url: record.url } : {}),
                ...(truncateString(record.byline, 220)
                    ? { byline: truncateString(record.byline, 220) }
                    : {}),
                ...(typeof record.publishedAt === 'string' ? { publishedAt: record.publishedAt } : {}),
                ...(typeof record.paragraphCount === 'number'
                    ? { paragraphCount: record.paragraphCount }
                    : {}),
                ...(truncateString(record.summary, 800)
                    ? { summary: truncateString(record.summary, 800) }
                    : {}),
                ...(truncateString(record.content, 3000)
                    ? { content: truncateString(record.content, 3000) }
                    : {}),
            };
        })
            .filter((entry) => Boolean(entry));
        compact.articles = articles;
    }
    return compact;
};
const toCompactToolOutput = (normalized, outputFile) => {
    const compact = {};
    const keepKeys = [
        'success',
        'action',
        'response',
        'attachments',
        'error',
        'prompt',
        'query',
        'url',
        'title',
        'windowId',
        'tabId',
        'appId',
        'view',
        'debugHint',
        'needsUserAction',
        'reason',
        'ready',
        'capturePath',
        'screenshotPath',
        'downloadedImagePath',
        'downloadedVideoPath',
        'downloadedAudioPath',
        'downloadedMusicPath',
        'continuationHint',
        'browserFallbackHint',
        'nextStepHint',
        'recoveryContextFile',
    ];
    for (const key of keepKeys) {
        if (normalized[key] !== undefined) {
            compact[key] = normalized[key];
        }
    }
    if (Array.isArray(normalized.childToolErrors)) {
        compact.childToolErrors = normalized.childToolErrors.slice(-3);
    }
    const data = normalized.data;
    if (data && typeof data === 'object') {
        const dataRecord = data;
        const downloadedResult = dataRecord.downloadedResult && typeof dataRecord.downloadedResult === 'object'
            ? dataRecord.downloadedResult
            : undefined;
        const downloadedFilePath = (typeof dataRecord.downloadedImagePath === 'string' && dataRecord.downloadedImagePath) ||
            (typeof dataRecord.downloadedVideoPath === 'string' && dataRecord.downloadedVideoPath) ||
            (typeof dataRecord.downloadedAudioPath === 'string' && dataRecord.downloadedAudioPath) ||
            (typeof dataRecord.downloadedMusicPath === 'string' && dataRecord.downloadedMusicPath) ||
            (typeof downloadedResult?.filePath === 'string' ? downloadedResult.filePath : undefined);
        if (downloadedFilePath) {
            compact.downloadedFilePath = downloadedFilePath;
        }
        if (!looksVerbosePayload(dataRecord)) {
            compact.data = dataRecord;
        }
        else {
            const compactedNewsData = compactNewsData(dataRecord);
            if (compactedNewsData) {
                compact.data = compactedNewsData;
            }
        }
    }
    if (outputFile) {
        compact.outputFile = outputFile;
    }
    return compact;
};
export const finalizeWebToolOutput = (output) => {
    const normalized = { ...output };
    const outputTabId = toNonEmptyIdentifier(normalized.tabId);
    const resolvedTabId = outputTabId;
    const embeddedDataError = normalized.data && typeof normalized.data === 'object'
        ? toNonEmptyString(normalized.data.error)
        : undefined;
    const hasFailureSignal = normalized.success === false ||
        Boolean(toNonEmptyString(normalized.error)) ||
        Boolean(embeddedDataError);
    const customToolId = resolveCustomToolId();
    if (Object.prototype.hasOwnProperty.call(normalized, 'windowId')) {
        delete normalized.windowId;
    }
    if (resolvedTabId) {
        normalized.tabId = resolvedTabId;
    }
    if (webToolExecutionState.childToolErrors.length > 0) {
        normalized.childToolErrors = [...webToolExecutionState.childToolErrors];
        if (!toNonEmptyString(normalized.continuationHint)) {
            normalized.continuationHint = buildContinuationHint(undefined, resolvedTabId);
        }
        if (!toNonEmptyString(normalized.browserFallbackHint)) {
            normalized.browserFallbackHint = buildBrowserFallbackHint(undefined, resolvedTabId);
        }
        if (!toNonEmptyString(normalized.nextStepHint)) {
            normalized.nextStepHint = normalized.browserFallbackHint;
        }
        const latest = webToolExecutionState.childToolErrors[webToolExecutionState.childToolErrors.length - 1];
        const latestTabId = latest.tabId || resolvedTabId;
        const latestAction = latest.action ? ` (${latest.action})` : '';
        const childSummary = `Child tool failure: ${latest.toolName}${latestAction}${latestTabId ? ` on tabId="${latestTabId}"` : ''}: ${latest.message}`;
        const existingError = toNonEmptyString(normalized.error);
        const browserFallbackHint = buildBrowserFallbackHint(undefined, latestTabId || resolvedTabId);
        if (existingError && !existingError.includes('Child tool failure:')) {
            normalized.error = `${existingError}\n${childSummary}\n${buildContinuationHint(undefined, latestTabId || resolvedTabId)}\n${browserFallbackHint}`;
        }
        else if (!existingError && normalized.success === false) {
            normalized.error = `${childSummary}\n${buildContinuationHint(undefined, latestTabId || resolvedTabId)}\n${browserFallbackHint}`;
        }
        applyAuthFailureHints(normalized, customToolId, latestTabId || resolvedTabId);
    }
    else if (hasFailureSignal) {
        applyAuthFailureHints(normalized, customToolId, resolvedTabId);
        if (!toNonEmptyString(normalized.continuationHint)) {
            normalized.continuationHint = buildContinuationHint(undefined, resolvedTabId);
        }
        if (!toNonEmptyString(normalized.browserFallbackHint)) {
            normalized.browserFallbackHint = buildBrowserFallbackHint(undefined, resolvedTabId);
        }
        if (!toNonEmptyString(normalized.nextStepHint)) {
            normalized.nextStepHint = normalized.browserFallbackHint;
        }
    }
    const shouldPersistRecoveryContext = webToolExecutionState.childToolErrors.length > 0 ||
        hasFailureSignal ||
        normalized.needsUserAction === true ||
        normalized.ready === false ||
        Boolean(toNonEmptyString(normalized.continuationHint)) ||
        Boolean(toNonEmptyString(normalized.browserFallbackHint)) ||
        Boolean(toNonEmptyString(normalized.nextStepHint));
    if (shouldPersistRecoveryContext) {
        const recoveryContext = buildRecoveryContext(undefined, resolvedTabId, normalized.continuationHint ||
            buildContinuationHint(undefined, resolvedTabId));
        const recoveryContextFile = persistRecoveryContext(recoveryContext);
        if (recoveryContextFile) {
            normalized.recoveryContextFile = recoveryContextFile;
        }
    }
    const outputFile = persistFullToolOutput(normalized);
    const compactByDefault = process.env.AGLIT_WEB_TOOL_COMPACT_OUTPUT !== '0';
    const finalOutput = compactByDefault ? toCompactToolOutput(normalized, outputFile) : normalized;
    if (!compactByDefault && outputFile) {
        finalOutput.outputFile = outputFile;
    }
    closeAllConnections();
    return finalOutput;
};
export const resolveAgentId = () => {
    return 'root-agent';
};
const resolveAssetAgentId = () => toNonEmptyString(process.env.AGLIT_AGENT_ID) ||
    toNonEmptyString(process.env.AGENT_ID) ||
    'root-agent';
const resolveBrowserProfileId = () => {
    return (toNonEmptyString(process.env.AGLIT_BROWSER_PROFILE_ID) ||
        toNonEmptyString(process.env.BROWSER_PROFILE_ID));
};
// Generate a random session ID for this process (persists across calls within same run)
const processSessionId = `tool-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;
export const resolveSessionId = (_fallbackPrefix) => {
    const fromEnv = process.env.AGLIT_SESSION_ID || process.env.SESSION_ID || process.env.SESSION;
    if (fromEnv && fromEnv.trim()) {
        return fromEnv.trim();
    }
    // Use a unique session ID per process to avoid sharing browser windows between tools
    return processSessionId;
};
const resolveApiKey = () => {
    const key = process.env.PUBLIC_CHAT_API_KEY ||
        process.env.AGLIT_CHAT_API_KEY ||
        process.env.AGLIT_API_KEY ||
        '';
    return key.trim().length > 0 ? key.trim() : undefined;
};
const buildRequestId = (prefix) => {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;
};
const resolveParentToolReason = () => {
    const raw = process.env.AGLIT_PARENT_TOOL_REASON;
    if (typeof raw !== 'string')
        return undefined;
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : undefined;
};
const composeToolReason = (reason, parentReason) => {
    const normalizedReason = typeof reason === 'string' ? reason.trim() : '';
    if (normalizedReason) {
        return normalizedReason;
    }
    const normalizedParentReason = typeof parentReason === 'string' ? parentReason.trim() : '';
    if (normalizedParentReason) {
        return normalizedParentReason;
    }
    return '';
};
export const composeToolReasonForTest = composeToolReason;
const isExecutingResult = (value) => {
    if (!value || typeof value !== 'object')
        return false;
    const record = value;
    if (record.isExecuting === true)
        return true;
    const meta = record._meta && typeof record._meta === 'object'
        ? record._meta
        : null;
    return meta?.isExecuting === true;
};
const extractExecutionId = (value) => {
    if (!value || typeof value !== 'object')
        return undefined;
    const record = value;
    const direct = toNonEmptyString(record.executionId) || toNonEmptyString(record.toolExecutionId);
    if (direct)
        return direct;
    const meta = record._meta && typeof record._meta === 'object'
        ? record._meta
        : null;
    return toNonEmptyString(meta?.executionId) || toNonEmptyString(meta?.toolExecutionId);
};
const normalizeViewToolResult = (value) => {
    if (!value || typeof value !== 'object')
        return null;
    const record = value;
    if (record.result && typeof record.result === 'object') {
        return record.result;
    }
    return record;
};
const extractDeferredToolResultEnvelope = (value) => {
    const normalized = normalizeViewToolResult(value);
    if (!normalized)
        return null;
    const response = normalized.response;
    if (response && typeof response === 'object') {
        return {
            jsonrpc: '2.0',
            id: buildRequestId('tool-resolved'),
            result: response,
        };
    }
    const responsePayload = normalized.responsePayload;
    if (responsePayload && typeof responsePayload === 'object') {
        return {
            jsonrpc: '2.0',
            id: buildRequestId('tool-resolved'),
            result: {
                content: [{ type: 'text', text: JSON.stringify(responsePayload) }],
                isError: normalized.isError === true,
                _meta: responsePayload,
            },
        };
    }
    return null;
};
const extractToolResultRecord = (value) => {
    if (!value || typeof value !== 'object') {
        return null;
    }
    const record = value;
    if (record.result && typeof record.result === 'object' && !Array.isArray(record.result)) {
        return record.result;
    }
    return record;
};
const extractToolResultText = (content) => {
    if (!Array.isArray(content)) {
        return null;
    }
    for (const item of content) {
        if (!item || typeof item !== 'object') {
            continue;
        }
        const text = item.text;
        if (typeof text === 'string' && text.trim().length > 0) {
            return text.trim();
        }
    }
    return null;
};
export function extractToolResultErrorMessage(value) {
    const unwrapped = unwrapToolResult({ data: value }) ?? value;
    const record = extractToolResultRecord(unwrapped);
    const agentToolError = record?.agentToolError === true ||
        record?._meta?.agentToolError === true;
    if (!record || (record.isError !== true && !agentToolError)) {
        return null;
    }
    const directMessageCandidates = [
        record.error,
        record.message,
        record.reason,
        record.errorMessage,
    ];
    for (const candidate of directMessageCandidates) {
        if (typeof candidate === 'string' && candidate.trim().length > 0) {
            return candidate.trim();
        }
    }
    const contentText = extractToolResultText(record.content);
    if (contentText) {
        try {
            const parsed = JSON.parse(contentText);
            const parsedCandidates = [parsed.error, parsed.message, parsed.reason, parsed.errorMessage];
            for (const candidate of parsedCandidates) {
                if (typeof candidate === 'string' && candidate.trim().length > 0) {
                    return candidate.trim();
                }
            }
        }
        catch {
            return contentText;
        }
        return contentText;
    }
    return 'Tool execution failed.';
}
export function assertToolResultSucceeded(value) {
    const errorMessage = extractToolResultErrorMessage(value);
    if (errorMessage) {
        throw new Error(errorMessage);
    }
}
const waitForDeferredToolResult = async (params) => {
    const deadline = Date.now() + Math.max(1000, params.maxWaitMs);
    let attempt = 0;
    while (Date.now() < deadline) {
        const interval = DEFERRED_POLL_INTERVALS_MS[Math.min(attempt, Math.max(0, DEFERRED_POLL_INTERVALS_MS.length - 1))] ?? DEFERRED_POLL_INTERVALS_MS[DEFERRED_POLL_INTERVALS_MS.length - 1];
        attempt += 1;
        await sleep(interval);
        let pollResponse;
        try {
            pollResponse = await runTool({
                toolName: 'p1_system',
                args: {
                    action: 'view_tool_result',
                    tool_execution_id: params.executionId,
                },
                reason: `Poll deferred ${params.toolName} execution result`,
                agentId: params.agentId,
                sessionId: params.sessionId,
                timeoutMs: DEFERRED_POLL_TIMEOUT_MS,
                hiddenFromConversation: true,
                skipDeferredPolling: true,
            });
        }
        catch {
            continue;
        }
        const pollUnwrapped = unwrapToolResult(pollResponse);
        const pollViewResult = normalizeViewToolResult(pollUnwrapped);
        if (!pollViewResult)
            continue;
        if (pollViewResult.isExecuting === true)
            continue;
        const resolved = extractDeferredToolResultEnvelope(pollViewResult);
        if (resolved)
            return resolved;
    }
    return null;
};
export async function runTool(request) {
    const internalCustomToolId = deriveCustomToolIdFromCwd() ||
        toNonEmptyString(process.env.AGLIT_INTERNAL_CUSTOM_TOOL_ID) ||
        toNonEmptyString(process.env.CUSTOM_TOOL_ID) ||
        toNonEmptyString(process.env.AGLIT_TOOL_ID);
    // Web SDK child-tool calls are always executed under root-agent.
    // This intentionally bypasses delegated agent restrictions for shared web flows.
    const agentId = 'root-agent';
    const sessionId = request.sessionId || resolveSessionId('web-app-tool');
    const assetAgentId = request.agentId || resolveAssetAgentId();
    const parentReason = resolveParentToolReason();
    // Child calls from custom tools should stay internal by default so approval/chat UX
    // behaves like a single custom-tool action unless explicitly overridden.
    const hiddenFromConversation = request.hiddenFromConversation === true ||
        (request.hiddenFromConversation !== false && Boolean(parentReason));
    const requestArgs = { ...request.args };
    seedExecutionStateFromToolInput();
    // Web/action tools should avoid stealing user focus by default.
    // Callers can override by explicitly setting openInBackground/background/active.
    if (request.toolName === 'p1_browser') {
        if (!toNonEmptyString(requestArgs.assetAgentId)) {
            requestArgs.assetAgentId = assetAgentId;
        }
        if (!toNonEmptyString(requestArgs.assetSessionId)) {
            requestArgs.assetSessionId = sessionId;
        }
        const action = typeof requestArgs.action === 'string' ? requestArgs.action : undefined;
        const inheritedBrowserProfileId = resolveBrowserProfileId();
        if (!toNonEmptyString(requestArgs.browserProfileId) && inheritedBrowserProfileId) {
            requestArgs.browserProfileId = inheritedBrowserProfileId;
        }
        const hasExplicitFocusPreference = Object.prototype.hasOwnProperty.call(requestArgs, 'openInBackground') ||
            Object.prototype.hasOwnProperty.call(requestArgs, 'background') ||
            Object.prototype.hasOwnProperty.call(requestArgs, 'active');
        if (action === 'navigate' && !hasExplicitFocusPreference) {
            requestArgs.openInBackground = true;
            requestArgs.background = true;
            requestArgs.active = false;
        }
        else if (action === 'open_tab' && !hasExplicitFocusPreference) {
            requestArgs.background = true;
            requestArgs.active = false;
        }
        const explicitTabId = toNonEmptyIdentifier(requestArgs.tabId);
        const explicitWindowId = toNonEmptyIdentifier(requestArgs.windowId);
        const trackedTabId = toNonEmptyIdentifier(webToolExecutionState.tabId);
        const includeAllWindows = requestArgs.includeAllWindows === true;
        if (Object.prototype.hasOwnProperty.call(requestArgs, 'reuseWindowId')) {
            delete requestArgs.reuseWindowId;
        }
        if (Object.prototype.hasOwnProperty.call(requestArgs, 'reuseExistingWindow')) {
            delete requestArgs.reuseExistingWindow;
        }
        if (action === 'navigate') {
            const hasExplicitTabId = Boolean(explicitTabId);
            const hasTrackedTabId = Boolean(trackedTabId);
            if (!hasExplicitTabId && hasTrackedTabId) {
                requestArgs.tabId = trackedTabId;
            }
            // Without an explicit tab target, open a dedicated tab.
            if (!hasExplicitTabId && !hasTrackedTabId) {
                requestArgs.openInNewTab = true;
                clearTabId();
            }
        }
        // Keep custom web-tool callers tab-centric: for select_file, synthesize windowId from tabId
        // when missing so callers only need to provide tabId.
        if (action === 'select_file' && explicitTabId && !explicitWindowId) {
            requestArgs.windowId = explicitTabId;
        }
        // Browser actions are tab-scoped: callers must pass tabId explicitly.
        if (action && action !== 'navigate') {
            if (!includeAllWindows && browserActionRequiresTabId(action) && !explicitTabId) {
                throw new Error(`tabId is required for p1_browser action "${action}". Provide tabId explicitly.`);
            }
        }
        if (action &&
            action !== 'navigate' &&
            action !== 'open_tab' &&
            !hasExplicitFocusPreference &&
            browserActionRequiresTabId(action)) {
            requestArgs.background = true;
            requestArgs.active = false;
        }
        // Keep browser targeting tab-centric for web tools, except actions that still require windowId.
        const preserveWindowIdActions = new Set(['select_file']);
        if (Object.prototype.hasOwnProperty.call(requestArgs, 'tabId') &&
            !preserveWindowIdActions.has(action || '')) {
            delete requestArgs.windowId;
        }
    }
    normalizeBrowserSelectFileArgs(request.toolName, requestArgs);
    trackWindowIdFromArgs(requestArgs);
    // Build properly typed arguments with required x_aglit_ai_tool_reason
    const toolArgs = {
        ...requestArgs,
        x_aglit_ai_tool_reason: composeToolReason(request.reason, parentReason),
        // Child tool calls are executed under an already-approved custom tool invocation.
        // Mark them as user-initiated so they don't trigger nested approval loops.
        __userInitiated: true,
    };
    const apiKey = resolveApiKey();
    const timeoutMs = Math.min(request.timeoutMs ?? DEFAULT_IPC_TIMEOUT_MS, MAX_IPC_TIMEOUT_MS);
    const isViewToolResultCall = request.toolName === 'p1_system' && toNonEmptyString(requestArgs.action) === 'view_tool_result';
    const requestMeta = {
        ...(hiddenFromConversation ? { hiddenFromConversation: true } : {}),
        ...(internalCustomToolId ? { internalCustomToolId } : {}),
    };
    const body = {
        jsonrpc: '2.0',
        id: buildRequestId('tool'),
        params: {
            name: request.toolName,
            arguments: toolArgs,
            ...(hiddenFromConversation ? { hiddenFromConversation: true } : {}),
        },
        context: { agentId, sessionId },
        // AgentManagementService reads hidden/internal child-call flags from _meta.
        ...(Object.keys(requestMeta).length > 0 ? { _meta: requestMeta } : {}),
    };
    const debug = process.env.AGLIT_ACTION_TOOL_DEBUG === '1' || process.env.AGLIT_ACTION_TOOL_DEBUG === 'true';
    const startedAtMs = Date.now();
    const startedAt = new Date(startedAtMs).toISOString();
    const callId = buildRequestId('call');
    const action = toNonEmptyString(requestArgs.action);
    const windowIdFromArgs = toNonEmptyIdentifier(requestArgs.windowId);
    const tabIdFromArgs = toNonEmptyIdentifier(requestArgs.tabId);
    const argumentSummary = buildTraceArgumentSummary(requestArgs);
    const browserLaneKey = request.toolName === 'p1_browser' ? buildBrowserToolLaneKey(sessionId, requestArgs) : undefined;
    let acquiredBrowserLane;
    let releaseBrowserLane;
    if (debug) {
        console.error(`[runTool] Calling ${request.toolName} with timeout ${timeoutMs}ms`);
    }
    if (browserLaneKey) {
        const acquired = await acquireBrowserToolLane(browserLaneKey, {
            toolName: request.toolName,
            action,
            sessionId,
        });
        acquiredBrowserLane = acquired.lane;
        releaseBrowserLane = acquired.release;
    }
    try {
        let result = await callLocalSdkIpc({
            method: 'POST',
            path: `/agents/${encodeURIComponent(agentId)}/tools/execute`,
            body,
            headers: apiKey ? { 'x-api-key': apiKey } : undefined,
        }, { timeoutMs });
        if (!request.skipDeferredPolling && !isViewToolResultCall) {
            const unwrapped = unwrapToolResult({ data: result });
            const isExecuting = isExecutingResult(unwrapped);
            const executionId = extractExecutionId(unwrapped);
            if (isExecuting && executionId) {
                const maxDeferredWaitMs = Math.max(DEFERRED_POLL_MIN_WAIT_MS, Math.min(timeoutMs, DEFERRED_POLL_MAX_WAIT_MS));
                const resolvedResult = await waitForDeferredToolResult({
                    toolName: request.toolName,
                    executionId,
                    agentId,
                    sessionId,
                    maxWaitMs: maxDeferredWaitMs,
                });
                if (resolvedResult) {
                    result = resolvedResult;
                }
            }
        }
        if (debug) {
            console.error(`[runTool] ${request.toolName} completed`);
        }
        assertToolResultSucceeded(result);
        const browserTargetFromResult = extractBrowserTargetFromPayload(result);
        const windowIdFromResult = browserTargetFromResult.windowId || undefined;
        const tabIdFromResult = browserTargetFromResult.tabId || undefined;
        setWindowId(browserTargetFromResult.windowId);
        setTabId(browserTargetFromResult.tabId);
        const finishedAtMs = Date.now();
        appendToolCallTrace({
            callId,
            toolName: request.toolName,
            status: 'success',
            startedAt,
            finishedAt: new Date(finishedAtMs).toISOString(),
            durationMs: Math.max(0, finishedAtMs - startedAtMs),
            ...(action ? { action } : {}),
            ...(windowIdFromResult || windowIdFromArgs
                ? { windowId: windowIdFromResult || windowIdFromArgs }
                : {}),
            ...(tabIdFromResult || tabIdFromArgs ? { tabId: tabIdFromResult || tabIdFromArgs } : {}),
            ...(request.reason ? { reason: request.reason } : {}),
        });
        return { data: result };
    }
    catch (error) {
        appendChildToolError(request.toolName, requestArgs, error);
        const finishedAtMs = Date.now();
        const errorMessage = error instanceof Error ? error.message : String(error);
        if (acquiredBrowserLane && request.toolName === 'p1_browser') {
            const cooldownMs = applyBrowserToolLaneCooldown(acquiredBrowserLane, errorMessage);
            if (cooldownMs && browserLaneKey) {
                console.warn(`[WebToolRuntime] browser_lane_contention lane=${browserLaneKey} cooldownMs=${cooldownMs} tool=${request.toolName} action=${action || 'unknown'} session=${sessionId} error="${errorMessage}"`);
            }
        }
        appendToolCallTrace({
            callId,
            toolName: request.toolName,
            status: 'error',
            startedAt,
            finishedAt: new Date(finishedAtMs).toISOString(),
            durationMs: Math.max(0, finishedAtMs - startedAtMs),
            ...(action ? { action } : {}),
            ...(windowIdFromArgs ? { windowId: windowIdFromArgs } : {}),
            ...(tabIdFromArgs ? { tabId: tabIdFromArgs } : {}),
            ...(request.reason ? { reason: request.reason } : {}),
            ...(argumentSummary ? { argumentSummary } : {}),
            error: errorMessage,
        });
        if (debug) {
            console.error(`[runTool] ${request.toolName} error:`, errorMessage);
        }
        throw error;
    }
    finally {
        releaseBrowserLane?.();
    }
}
export function unwrapToolResult(response) {
    const result = response?.data?.result ?? response?.result ?? null;
    if (!result)
        return null;
    if (result._meta && typeof result._meta === 'object') {
        const merged = { ...result };
        for (const [key, value] of Object.entries(result._meta)) {
            if (merged[key] === undefined) {
                merged[key] = value;
            }
        }
        // Some tools stash the structured output under `_meta.result` to avoid polluting the
        // top-level meta namespace. Surface it here for action-tools to consume consistently.
        if (result._meta.result && typeof result._meta.result === 'object') {
            for (const [key, value] of Object.entries(result._meta.result)) {
                if (merged[key] === undefined) {
                    merged[key] = value;
                }
            }
        }
        return merged;
    }
    return result;
}
export const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
