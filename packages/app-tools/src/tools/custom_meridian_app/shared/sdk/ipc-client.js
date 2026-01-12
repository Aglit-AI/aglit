"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolveLocalSdkConfigPath = exports.createIpcFetch = void 0;
exports.callLocalSdkIpc = callLocalSdkIpc;
exports.createLocalClient = createLocalClient;
const crypto_1 = __importDefault(require("crypto"));
const fs_1 = __importDefault(require("fs"));
const net_1 = __importDefault(require("net"));
const os_1 = __importDefault(require("os"));
const path_1 = __importDefault(require("path"));
const child_process_1 = require("child_process");
const desktop_client_1 = require("./desktop-client");
// Default timeout ~24 days (max safe 32-bit signed int) to allow tools requiring user approval
const DEFAULT_TIMEOUT_MS = 2147483647;
const HANDSHAKE_TYPE = 'handshake';
const resolveUserDataPath = () => {
    const override = process.env.AGLIT_USER_DATA_PATH;
    if (override) {
        if (override.startsWith('~/')) {
            return path_1.default.join(os_1.default.homedir(), override.slice(2));
        }
        if (override.startsWith('~')) {
            return path_1.default.join(os_1.default.homedir(), override.slice(1));
        }
        return override;
    }
    return path_1.default.join(os_1.default.homedir(), '.aglit-ai');
};
const resolveConfigPath = (override) => {
    if (override && override.trim()) {
        return path_1.default.resolve(override.trim());
    }
    const ipcDir = process.env.AGLIT_SDK_IPC_DIR?.trim() || path_1.default.join(resolveUserDataPath(), 'ipc');
    return path_1.default.join(ipcDir, 'sdk-ipc.json');
};
const loadConfig = (configPath) => {
    const resolvedPath = resolveConfigPath(configPath);
    if (!fs_1.default.existsSync(resolvedPath)) {
        throw new Error(`Local SDK IPC config not found at ${resolvedPath}. Is the desktop app running?`);
    }
    const raw = fs_1.default.readFileSync(resolvedPath, 'utf8');
    const parsed = JSON.parse(raw);
    const isXpcConfig = parsed?.transport === 'xpc' ||
        Boolean(parsed?.xpcServiceName || parsed?.xpcEndpointPath || parsed?.helperPath);
    if (!isXpcConfig && (!parsed?.endpoint || !parsed?.token)) {
        throw new Error('Local SDK IPC config is missing endpoint or token.');
    }
    return parsed;
};
const buildResponse = (payload, status = 200) => {
    const body = payload === undefined ? '' : JSON.stringify(payload);
    return new Response(body, {
        status,
        headers: { 'content-type': 'application/json' },
    });
};
const normalizeHeaders = (value) => {
    if (!value) {
        return {};
    }
    if (Array.isArray(value)) {
        return value.reduce((acc, [key, val]) => {
            acc[key.toLowerCase()] = String(val);
            return acc;
        }, {});
    }
    if (value instanceof Headers) {
        const record = {};
        value.forEach((val, key) => {
            record[key.toLowerCase()] = val;
        });
        return record;
    }
    return Object.keys(value).reduce((acc, key) => {
        acc[key.toLowerCase()] = String(value[key]);
        return acc;
    }, {});
};
const parseRequestBody = async (body, headers) => {
    if (body === undefined || body === null) {
        return undefined;
    }
    if (typeof body === 'string') {
        const contentType = headers['content-type'] ?? '';
        if (contentType.includes('application/json')) {
            return JSON.parse(body);
        }
        return body;
    }
    if (body instanceof Uint8Array) {
        return Buffer.from(body).toString('base64');
    }
    return body;
};
const isMacOs = process.platform === 'darwin';
const shouldBypassHelper = () => {
    const raw = `${process.env.AGLIT_SDK_BYPASS_XPC ?? ''}`.trim().toLowerCase();
    return raw === '1' || raw === 'true' || raw === 'yes';
};
const resolveHelperPath = (config) => {
    const override = process.env.AGLIT_SDK_IPC_HELPER_PATH?.trim();
    if (override) {
        return override;
    }
    if (config.helperPath && config.helperPath.trim()) {
        return config.helperPath.trim();
    }
    return null;
};
const callViaHelper = async (request, configPath, timeoutMs) => {
    const config = loadConfig(configPath);
    const helperPath = resolveHelperPath(config);
    if (!helperPath || !fs_1.default.existsSync(helperPath)) {
        throw new Error('Local SDK IPC helper not available');
    }
    const payload = JSON.stringify({
        configPath,
        timeoutMs,
        request,
    });
    return new Promise((resolve, reject) => {
        const child = (0, child_process_1.spawn)(helperPath, [], { stdio: ['pipe', 'pipe', 'pipe'] });
        const stdoutChunks = [];
        const stderrChunks = [];
        let settled = false;
        const finalizeError = (error) => {
            if (settled)
                return;
            settled = true;
            reject(error);
        };
        const timer = setTimeout(() => {
            child.kill('SIGKILL');
            finalizeError(new Error(`Local SDK IPC helper timeout after ${timeoutMs}ms`));
        }, timeoutMs);
        child.stdout.on('data', chunk => {
            stdoutChunks.push(Buffer.from(chunk));
        });
        child.stderr.on('data', chunk => {
            stderrChunks.push(Buffer.from(chunk));
        });
        child.on('error', error => {
            clearTimeout(timer);
            finalizeError(error);
        });
        child.on('close', code => {
            if (settled)
                return;
            clearTimeout(timer);
            const stdout = Buffer.concat(stdoutChunks).toString('utf8').trim();
            const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
            if (code !== 0) {
                const detail = stderr ? `: ${stderr}` : '';
                finalizeError(new Error(`Local SDK IPC helper exited with ${code}${detail}`));
                return;
            }
            try {
                const parsed = JSON.parse(stdout);
                if (parsed?.ok === false) {
                    finalizeError(new Error(parsed?.error || 'Local SDK IPC helper error'));
                    return;
                }
                settled = true;
                resolve(parsed?.result);
            }
            catch (error) {
                finalizeError(new Error(`Local SDK IPC helper returned invalid response${stderr ? `: ${stderr}` : ''}`));
            }
        });
        child.stdin.write(payload);
        child.stdin.end();
    });
};
const allowSocketFallback = () => {
    const raw = `${process.env.AGLIT_SDK_ALLOW_SOCKET_FALLBACK ?? ''}`.trim().toLowerCase();
    if (raw === '1' || raw === 'true' || raw === 'yes') {
        return true;
    }
    if (isMacOs) {
        return false;
    }
    return process.env.NODE_ENV === 'development';
};
const isHelperMissingError = (error) => {
    if (!error || typeof error !== 'object') {
        return false;
    }
    const message = error.message || '';
    const code = error.code || '';
    return (message.includes('helper not available') ||
        message.includes('ENOENT') ||
        code === 'ENOENT');
};
const createIpcFetch = (options) => {
    return async (input, init) => {
        const url = typeof input === 'string' ? new URL(input) : new URL(input.toString());
        const method = (init?.method ?? 'GET').toUpperCase();
        const headers = normalizeHeaders(init?.headers);
        const requestBody = await parseRequestBody(init?.body ?? undefined, headers);
        const result = await callLocalSdkIpc({
            method,
            path: `${url.pathname}${url.search}`,
            body: requestBody,
            headers,
        }, options);
        return buildResponse(result, 200);
    };
};
exports.createIpcFetch = createIpcFetch;
class PersistentIpcConnection {
    constructor(configPath) {
        this.configPath = configPath;
        this.socket = null;
        this.pendingResponses = new Map();
        this.buffer = '';
        this.readyPromise = null;
        this.config = loadConfig(configPath);
    }
    ensureConfig() {
        const latest = loadConfig(this.configPath);
        if (!this.config || latest.endpoint !== this.config.endpoint || latest.token !== this.config.token) {
            this.config = latest;
            this.restart();
        }
    }
    restart() {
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
    ensureConnected() {
        if (this.readyPromise) {
            return this.readyPromise;
        }
        this.ensureConfig();
        if (!this.socket) {
            if (!this.config.endpoint) {
                throw new Error('Local SDK IPC endpoint missing.');
            }
            this.socket = net_1.default.createConnection(this.config.endpoint);
            this.socket.setEncoding('utf8');
            this.socket.on('connect', () => this.sendHandshake());
            this.socket.on('data', chunk => this.handleData(chunk));
            this.socket.on('error', error => this.handleError(error));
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
        if (!this.config.token) {
            this.handleError(new Error('Local SDK IPC token missing.'));
            return;
        }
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
            catch (error) {
                this.handleError(error);
                continue;
            }
            if (parsed.type === HANDSHAKE_TYPE) {
                if (parsed.ok === true) {
                    this.readyResolve?.();
                }
                else {
                    this.readyReject?.(new Error(parsed.error || 'Local SDK IPC handshake rejected'));
                    this.restart();
                }
                continue;
            }
            const requestId = typeof parsed.id === 'string' ? parsed.id : String(parsed.id ?? '');
            if (!requestId) {
                continue;
            }
            const pending = this.pendingResponses.get(requestId);
            if (!pending) {
                continue;
            }
            clearTimeout(pending.timer);
            this.pendingResponses.delete(requestId);
            if (parsed.ok === false) {
                pending.reject(new Error(parsed.error || 'Local SDK IPC error'));
                continue;
            }
            pending.resolve(parsed.result);
        }
    }
    handleError(error) {
        this.cleanup(error);
    }
    handleClose() {
        this.cleanup(new Error('Local SDK IPC connection closed'));
    }
    cleanup(error) {
        if (this.socket) {
            this.socket.destroy();
            this.socket = null;
        }
        this.readyPromise = null;
        this.readyResolve = undefined;
        this.readyReject = undefined;
        for (const pending of this.pendingResponses.values()) {
            clearTimeout(pending.timer);
            pending.reject(error);
        }
        this.pendingResponses.clear();
    }
    async send(payload, timeoutMs) {
        await this.ensureConnected();
        if (!this.socket) {
            throw new Error('Local SDK IPC connection is not available');
        }
        return new Promise((resolve, reject) => {
            const envelopeId = payload.id;
            const timer = setTimeout(() => {
                this.pendingResponses.delete(envelopeId);
                reject(new Error(`Local SDK IPC timeout after ${timeoutMs}ms`));
            }, timeoutMs);
            this.pendingResponses.set(envelopeId, { resolve, reject, timer });
            this.socket.write(`${JSON.stringify(payload)}\n`);
        });
    }
}
const connectionPool = new Map();
const getConnection = (configPath) => {
    if (!connectionPool.has(configPath)) {
        connectionPool.set(configPath, new PersistentIpcConnection(configPath));
    }
    return connectionPool.get(configPath);
};
async function callLocalSdkIpc(request, options) {
    const configPath = resolveConfigPath(options?.configPath);
    const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const config = loadConfig(configPath);
    const shouldUseHelper = isMacOs && config.transport === 'xpc' && !shouldBypassHelper();
    if (shouldUseHelper) {
        try {
            return await callViaHelper(request, configPath, timeoutMs);
        }
        catch (error) {
            if (!allowSocketFallback() || !isHelperMissingError(error)) {
                throw error;
            }
        }
    }
    const connection = getConnection(configPath);
    const requestId = typeof crypto_1.default.randomUUID === 'function'
        ? crypto_1.default.randomUUID()
        : crypto_1.default.randomBytes(16).toString('hex');
    const payload = { id: requestId, request };
    return connection.send(payload, timeoutMs);
}
function createLocalClient(options) {
    const fetchImpl = (0, exports.createIpcFetch)(options);
    const baseUrl = 'http://localhost';
    const desktop = (0, desktop_client_1.createDesktopClient)({ baseUrl, fetch: fetchImpl });
    return {
        GET: (path, options) => desktop.GET(path, options),
        POST: (path, options) => desktop.POST(path, options),
        PUT: (path, options) => desktop.PUT(path, options),
        PATCH: (path, options) => desktop.PATCH(path, options),
        DELETE: (path, options) => desktop.DELETE(path, options),
    };
}
exports.resolveLocalSdkConfigPath = resolveConfigPath;
