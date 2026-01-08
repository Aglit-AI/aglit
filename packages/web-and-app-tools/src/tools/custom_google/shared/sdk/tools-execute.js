"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.executeTool = executeTool;
const crypto = require("crypto");
const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");
const DEFAULT_TIMEOUT_MS = 6000;
const HANDSHAKE_TYPE = "handshake";

const resolveUserDataPath = () => {
    const override = process.env.AGLIT_USER_DATA_PATH;
    if (override) {
        if (override.startsWith("~/")) {
            return path.join(os.homedir(), override.slice(2));
        }
        if (override.startsWith("~")) {
            return path.join(os.homedir(), override.slice(1));
        }
        return override;
    }
    return path.join(os.homedir(), ".aglit-ai");
};

const resolveConfigPath = (override) => {
    if (override && override.trim()) {
        return path.resolve(override.trim());
    }
    const ipcDir = (process.env.AGLIT_SDK_IPC_DIR && process.env.AGLIT_SDK_IPC_DIR.trim()) ||
        path.join(resolveUserDataPath(), "ipc");
    return path.join(ipcDir, "sdk-ipc.json");
};

const loadConfig = (configPath) => {
    const resolvedPath = resolveConfigPath(configPath);
    if (!fs.existsSync(resolvedPath)) {
        throw new Error(`Local SDK IPC config not found at ${resolvedPath}. Is the desktop app running?`);
    }
    const raw = fs.readFileSync(resolvedPath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed?.endpoint || !parsed?.token) {
        throw new Error("Local SDK IPC config is missing endpoint or token.");
    }
    return parsed;
};

const callLocalSdkIpc = (request, options) => {
    const config = loadConfig(options?.configPath);
    const requestId = typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : crypto.randomBytes(16).toString("hex");
    const payload = { id: requestId, request };
    const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    return new Promise((resolve, reject) => {
        const socket = net.createConnection(config.endpoint);
        let buffer = "";
        let settled = false;
        const finish = (error, result) => {
            if (settled)
                return;
            settled = true;
            socket.destroy();
            if (error) {
                reject(error);
            }
            else {
                resolve(result);
            }
        };
        const timer = setTimeout(() => {
            finish(new Error(`Local SDK IPC timeout after ${timeoutMs}ms`));
        }, timeoutMs);
        const handleMessage = (message) => {
            if (message.type === HANDSHAKE_TYPE) {
                if (message.ok !== true) {
                    finish(new Error("Local SDK IPC handshake rejected"));
                }
                return;
            }
            if (message.id !== requestId) {
                return;
            }
            if (message.ok === false) {
                finish(new Error(message.error || "Local SDK IPC error"));
                return;
            }
            finish(undefined, message.result);
        };
        socket.on("data", chunk => {
            buffer += chunk.toString("utf8");
            const lines = buffer.split("\n");
            buffer = lines.pop() ?? "";
            for (const line of lines) {
                if (!line.trim()) {
                    continue;
                }
                try {
                    handleMessage(JSON.parse(line));
                }
                catch (error) {
                    finish(error);
                }
            }
        });
        socket.on("error", error => {
            clearTimeout(timer);
            finish(error);
        });
        socket.on("connect", () => {
            clearTimeout(timer);
            socket.write(`${JSON.stringify({ type: HANDSHAKE_TYPE, token: config.token })}\n`);
            socket.write(`${JSON.stringify(payload)}\n`);
        });
        socket.on("close", () => {
            clearTimeout(timer);
        });
    });
};
async function executeTool(params) {
    const reason = params.request.params.arguments?.x_aglit_tool_reason;
    if (typeof reason !== 'string' || reason.trim().length === 0) {
        throw new Error('x_aglit_tool_reason is required to execute tools');
    }
    const result = await callLocalSdkIpc({
        method: "POST",
        path: `/agents/${encodeURIComponent(params.agentId)}/tools/execute`,
        body: params.request,
        headers: params.headers,
    });
    const response = new Response(JSON.stringify(result ?? null), {
        status: 200,
        headers: { "content-type": "application/json" },
    });
    return { data: result ?? null, response };
}
