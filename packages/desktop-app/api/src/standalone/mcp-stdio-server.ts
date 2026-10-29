#!/usr/bin/env node

/**
 * Standalone MCP Server for Claude Desktop Integration
 *
 * This server acts as a bridge between Claude Desktop (stdio MCP protocol)
 * and your existing HTTP-based MCP implementation. It allows Claude Desktop
 * to access your tools while keeping your existing frontend/backend architecture.
 */

import {
  LOCAL_SDK_HTTP_PINNED_CONFIG_VERSION,
  callLocalSdkHttp,
  closeLocalSdkIpcConnections,
  executeTool,
  resolveLocalSdkConfigPath,
} from '@aglit-ai/sdk';
import type { AgentToolContext, ExtendedJSONSchema, P1Agent_GetOutput } from '@aglit-ai/types';
import { getToolSchema } from '@aglit-ai/types';
import { exactActionSchema } from './mcp-exact-action-schema';
import { executeWithMcpTransportDeadline, resolveMcpTransportDeadline } from './mcp-tool-transport';
import { formatMcpTransportError } from './mcp-transport-error';
import { getRoleToolActions, resolveOrgRole } from '@aglit-ai/types';
import { ALWAYS_ENABLED_TOOL_IDS } from '@aglit-ai/types/tool-types';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { AnyObjectSchema } from '@modelcontextprotocol/sdk/server/zod-compat.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { URL } from 'url';
import { DEFAULT_MAX_TOOL_RESPONSE_SIZE } from '../services/tool/tool-response-size';
import { runWithLoggingContext } from '../utils/logging-context';
import { sanitizeToolResponseForStorage } from '../utils/sanitize-tool-response';
import { shouldDisableMcpDescriptorApprovalForTool } from '../utils/mcp-descriptor-approval';
import { PathManager } from '../utils/path-manager';
import { addFrameworkParamsToSchema } from '../utils/tool-reason-schema';
import {
  assertDeployCanaryCall,
  resolveMcpCatalogToolIds,
} from '../utils/mcp-deploy-canary-policy';
import { McpRuntimeGenerationTracker } from './mcp-runtime-generation';
import { isMcpHttpHealthReady, readPublishedMcpHttpPort } from './mcp-http-discovery';
import { normalizeMcpBusinessOutput } from './mcp-tool-business-output';
import {
  applyAlwaysAllowedActionsForTool,
  filterInputSchemaByAllowedActions,
  listSchemaActionNames,
  resolveAllowedActionsFromToolContexts,
} from '../utils/tool-action-allowlist';
import { listToolIdentifierCandidates } from '../utils/tool-identifier-candidates';
import {
  materializeLocalImageResourceLinks,
  McpStdioResponseSizeLimiter,
} from './mcp-stdio-response-size';
import { resolveMcpStdioSessionPath } from './mcp-stdio-session-path';

// Report the capability of the SDK compiled into this exact MCP executable.
// Packaged MCP embeds the SDK; a separate node_modules package is not required.
if (process.argv.includes('--sdk-capabilities')) {
  process.stdout.write(
    JSON.stringify({ httpPinnedConfigVersion: LOCAL_SDK_HTTP_PINNED_CONFIG_VERSION }) + '\n'
  );
  process.exit(0);
}

// Configuration
const SERVER_HOST = process.env.SERVER_HOST || 'localhost'; // Use localhost to support both IPv4/IPv6
const DEFAULT_AGENT_ID = 'executive-assistant';
const SDK_TOOL_TIMEOUT_MS = 2147483647;
const SDK_TRANSPORT_WATCHDOG_MS =
  Number.parseInt(process.env.AGLIT_MCP_SDK_TRANSPORT_WATCHDOG_MS || '', 10) || 60_000;
const SDK_HANDOFF_GRACE_MS =
  Number.parseInt(process.env.AGLIT_MCP_SDK_HANDOFF_GRACE_MS || '', 10) || 2_000;
process.env.AGLIT_SDK_BYPASS_XPC = process.env.AGLIT_SDK_BYPASS_XPC || '1';
process.env.AGLIT_SDK_ALLOW_SOCKET_FALLBACK = process.env.AGLIT_SDK_ALLOW_SOCKET_FALLBACK || '0';
process.env.AGLIT_SDK_TRANSPORT = process.env.AGLIT_SDK_TRANSPORT || 'http';

const configuredSdkHttpPort = (() => {
  const configured = process.env.AGLIT_SDK_HTTP_BASE_URL?.trim();
  if (!configured) return '';
  try {
    const url = new URL(configured);
    return url.port;
  } catch {
    return '';
  }
})();
// Supervised generations use the stable controller. An unsupervised source-dev runtime has no
// generation behind that controller, so its adapter passes its own typed localhost endpoint.
const STABLE_SUPERVISOR_PORT =
  configuredSdkHttpPort || process.env.AGLIT_RUNTIME_SUPERVISOR_PORT || '49118';
// MCP/SDK clients know exactly one address. Generation ports stay private to the supervisor so a
// runtime promotion cannot make a long-lived stdio bridge follow stale discovery or session state.
let SERVER_PORT = STABLE_SUPERVISOR_PORT;
const portDiscoveryCompleted = false;
let portRefreshPromise: Promise<boolean> | null = null;
const runtimeGenerationTracker = new McpRuntimeGenerationTracker();

const asMcpRequestSchema = (schema: unknown): AnyObjectSchema => {
  return schema as AnyObjectSchema;
};

const SHOULD_LOG_VERBATIM_TOOL_SCHEMAS = process.env.AGLIT_LOG_MCP_TOOL_SCHEMAS === '1';
const runtimeHandoffListeners = new Set<() => void>();
const RUNTIME_HANDOFF = Symbol('runtime-handoff');
let runtimeHandoffEpoch = 0;

// Initialization reads use the same bounded transport, without replaying the request.
const executeToolWithTransportWatchdog = async (
  params: Parameters<typeof executeTool>[0],
  label: string
): ReturnType<typeof executeTool> =>
  executeWithMcpTransportDeadline(
    signal => executeTool({ ...params, signal }),
    SDK_TRANSPORT_WATCHDOG_MS,
    typeof params.request._meta?.requestedToolExecutionId === 'string'
      ? params.request._meta.requestedToolExecutionId
      : label
  );

const isReadOnlyTaskToolAction = (toolId: string, args: Record<string, unknown>): boolean =>
  toolId === 'p1_task' &&
  (args.action === 'list' ||
    args.action === 'get' ||
    args.action === 'list_runs' ||
    args.action === 'get_run');

const executeReadOnlyToolAcrossRuntimeHandoff = async (
  params: Parameters<typeof executeTool>[0],
  label: string
): ReturnType<typeof executeTool> => {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const attemptHandoffEpoch = runtimeHandoffEpoch;
    let resolveHandoff!: (value: typeof RUNTIME_HANDOFF) => void;
    const handoff = new Promise<typeof RUNTIME_HANDOFF>(resolve => {
      resolveHandoff = resolve;
    });
    const notifyHandoff = () => resolveHandoff(RUNTIME_HANDOFF);
    runtimeHandoffListeners.add(notifyHandoff);
    const controller = new AbortController();
    const invocation = executeTool({
      ...params,
      signal: params.signal
        ? AbortSignal.any([params.signal, controller.signal])
        : controller.signal,
    });
    if (runtimeHandoffEpoch !== attemptHandoffEpoch) {
      notifyHandoff();
    }

    try {
      const outcome = await Promise.race([invocation, handoff]);
      if (outcome !== RUNTIME_HANDOFF) {
        return outcome;
      }

      process.stderr.write(
        `🔄 [MCP Stdio] ${label} observed a runtime handoff; allowing ${SDK_HANDOFF_GRACE_MS}ms for the in-flight call to finish against the promoted supervisor\n`
      );
      const afterGrace = await Promise.race([
        invocation.then(
          value => ({ kind: 'result' as const, value }),
          error => ({ kind: 'error' as const, error })
        ),
        new Promise<{ kind: 'grace' }>(resolve => {
          setTimeout(() => resolve({ kind: 'grace' }), Math.max(1, SDK_HANDOFF_GRACE_MS));
        }),
      ]);
      if (afterGrace.kind === 'result') {
        return afterGrace.value;
      }
      if (afterGrace.kind === 'error') {
        throw afterGrace.error;
      }

      // Abort this HTTP request before retrying the read. Closing legacy IPC connections
      // cannot release a localhost HTTP request.
      process.stderr.write(
        `⚠️ [MCP Stdio] ${label} did not settle after handoff; aborting its HTTP request before retry ${attempt + 1}\n`
      );
      controller.abort(new Error(`${label} read superseded by runtime handoff`));
      // Preserve explicit legacy IPC handoffs; the default HTTP path now cancels its own request.
      if (['ipc', 'unix', 'xpc', 'socket'].includes(process.env.AGLIT_SDK_TRANSPORT || '')) {
        closeLocalSdkIpcConnections();
      }
      await invocation.catch(() => undefined);
      if (attempt >= 2) {
        throw new Error(`${label} did not settle across runtime handoff`);
      }
      await new Promise(resolve => setTimeout(resolve, 150));
    } finally {
      controller.abort();
      runtimeHandoffListeners.delete(notifyHandoff);
    }
  }

  throw new Error(`${label} runtime handoff attempts exhausted`);
};

const logVerbatimToolSchemas = (
  tools: Array<{
    name: string;
    description: string;
    inputSchema: unknown;
    metadata?: Record<string, unknown>;
  }>
): void => {
  if (!SHOULD_LOG_VERBATIM_TOOL_SCHEMAS) {
    return;
  }
  try {
    process.stderr.write(
      `📦 [MCP Stdio] BEGIN tools/list verbatim payload (${tools.length} tools)\n`
    );
    process.stderr.write(`${JSON.stringify({ tools }, null, 2)}\n`);
    process.stderr.write(`📦 [MCP Stdio] END tools/list verbatim payload\n`);
  } catch (error) {
    process.stderr.write(
      `⚠️ [MCP Stdio] Failed to log tools/list verbatim payload: ${
        error instanceof Error ? error.message : String(error)
      }\n`
    );
  }
};

/**
 * Check whether a local Aglit API server is healthy on the given port.
 */
async function probeServerPort(
  port: string,
  timeoutMs = 1000
): Promise<{ healthy: boolean; activeGenerationId: string | null }> {
  const testUrl = `http://${SERVER_HOST}:${port}/health`;
  return new Promise(resolve => {
    const req = http.request(testUrl, { method: 'GET', timeout: timeoutMs }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => {
        if (body.length < 64_000) body += chunk;
      });
      res.on('end', () => {
        let activeGenerationId: string | null = null;
        let healthy = false;
        try {
          const parsed = JSON.parse(body) as { activeGenerationId?: unknown };
          healthy = isMcpHttpHealthReady(res.statusCode, parsed);
          if (typeof parsed.activeGenerationId === 'string' && parsed.activeGenerationId.trim()) {
            activeGenerationId = parsed.activeGenerationId.trim();
          }
        } catch {
          // A healthy non-supervisor endpoint may not return generation metadata.
        }
        resolve({ healthy, activeGenerationId });
      });
    });
    req.on('error', () => resolve({ healthy: false, activeGenerationId: null }));
    req.on('timeout', () => {
      req.destroy();
      resolve({ healthy: false, activeGenerationId: null });
    });
    req.end();
  });
}

/**
 * Discover the stable supervisor port. Generation-specific ports are intentionally not read from
 * deploy.json: the supervisor owns the atomic current-target switch and keeps this endpoint stable
 * across generation transitions.
 */
async function discoverServerPort(): Promise<{ port: string; generationChanged: boolean }> {
  // Match the SDK's authoritative endpoint ordering, including unsupervised bundled runtimes.
  let publishedPort: string | null = null;
  try {
    publishedPort = readPublishedMcpHttpPort(
      JSON.parse(fs.readFileSync(resolveLocalSdkConfigPath(), 'utf8'))
    );
  } catch {
    // With no published endpoint, use the explicitly configured/stable target only.
  }
  const targetPort = publishedPort ?? STABLE_SUPERVISOR_PORT;
  const deadline = Date.now() + 60_000;
  let probe = await probeServerPort(targetPort);
  while (!probe.healthy && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 1000));
    probe = await probeServerPort(targetPort);
  }
  if (!probe.healthy) {
    throw new Error(
      `Local SDK endpoint on port ${targetPort} is not SDK-ready; remote-access health alone is insufficient`
    );
  }
  process.stderr.write(`✅ [MCP Stdio] Local SDK endpoint is healthy on port ${targetPort}\n`);
  SERVER_PORT = targetPort;
  process.env.SERVER_PORT = targetPort;
  process.env.AGLIT_SDK_HTTP_BASE_URL = `http://${SERVER_HOST}:${SERVER_PORT}`;
  const generation = runtimeGenerationTracker.observe(probe.activeGenerationId);
  if (generation.changed) {
    notifyRuntimeGenerationChanged(
      generation.previousGenerationId!,
      generation.activeGenerationId!
    );
  }
  return { port: SERVER_PORT, generationChanged: generation.changed };
}

async function refreshActiveServerPort(): Promise<boolean> {
  if (portRefreshPromise) {
    return portRefreshPromise;
  }

  portRefreshPromise = (async () => {
    const discovery = await discoverServerPort();
    SERVER_PORT = discovery.port;
    process.env.SERVER_PORT = discovery.port;
    process.env.AGLIT_SDK_HTTP_BASE_URL = `http://${SERVER_HOST}:${discovery.port}`;
    updateApiBaseAfterDiscovery();
    process.stderr.write(`🔄 [MCP Stdio] Confirmed local SDK target on port ${SERVER_PORT}\n`);
    return discovery.generationChanged;
  })().finally(() => {
    portRefreshPromise = null;
  });

  return portRefreshPromise;
}

// Providers now run on the host, so disable container prewarming for the standalone MCP server.

/**
 * Configure logging so MCP standalone output is captured in the same log directory
 * as the main desktop app (~/Library/Logs/@aglit-ai/desktop-app on macOS, etc.).
 */
const resolveLogDirectory = (): string => {
  if (process.env.AGLIT_DESKTOP_LOG_DIR && process.env.AGLIT_DESKTOP_LOG_DIR.trim().length > 0) {
    return process.env.AGLIT_DESKTOP_LOG_DIR.trim();
  }

  return path.join(PathManager.getUserDataPath(), 'logs');
};

const originalStderrWrite = process.stderr.write.bind(process.stderr);
const logDirectory = resolveLogDirectory();
const enableFileLogging = /^(1|true|yes)$/i.test(
  `${process.env.AGLIT_ENABLE_MCP_FILE_LOG ?? ''}`.trim()
);
const MCP_DEBUG_LOG_MAX_BYTES = 10 * 1024 * 1024;
const MCP_DEBUG_LOG_CHUNK_CHARACTERS = 16 * 1024;
let fileLoggingDisabled = !enableFileLogging;

// Every MCP process shares one bounded optional diagnostic file. A short,
// nonwaiting lock serializes the size check and append across providers.
// Full stderr still goes to its original consumer below.
function appendMcpDebugLog(snippet: string): void {
  if (fileLoggingDisabled || !snippet.trim()) return;
  let fd: number | undefined;
  let lock: { path: string; dev: number; ino: number } | undefined;
  try {
    fs.mkdirSync(logDirectory, { recursive: true, mode: 0o700 });
    const directory = fs.realpathSync(logDirectory);
    const logFilePath = path.join(directory, 'mcp-stdio.log');
    const lockPath = path.join(directory, 'mcp-stdio.log.lock');
    try {
      fs.mkdirSync(lockPath, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return;
      throw error;
    }
    const heldLock = fs.lstatSync(lockPath);
    lock = { path: lockPath, dev: heldLock.dev, ino: heldLock.ino };
    const existing = fs.lstatSync(logFilePath, { throwIfNoEntry: false });
    if (existing && (!existing.isFile() || existing.isSymbolicLink() || existing.nlink !== 1)) {
      throw new Error('Unsafe MCP diagnostic file');
    }
    fd = fs.openSync(
      logFilePath,
      fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT |
        (fs.constants.O_NOFOLLOW ?? 0),
      0o600
    );
    const current = fs.fstatSync(fd);
    const selected = fs.lstatSync(logFilePath);
    if (!current.isFile() || current.nlink !== 1 || selected.isSymbolicLink() ||
        current.dev !== selected.dev || current.ino !== selected.ino ||
        (process.getuid && current.uid !== process.getuid())) {
      throw new Error('MCP diagnostic file changed');
    }
    const timestamp = new Date().toISOString();
    const lines = snippet.slice(0, MCP_DEBUG_LOG_CHUNK_CHARACTERS).split(/\r?\n/).slice(0, 8);
    const record = lines.filter(line => line.trim()).map(line => {
      const trimmed = line.trim();
      const capped = trimmed.length > 2_000
        ? `${trimmed.slice(0, 2_000)}… [truncated log line]` : trimmed;
      return `[${timestamp}] ${capped}\n`;
    }).join('');
    const bytes = Buffer.from(record, 'utf8');
    if (current.size + bytes.length > MCP_DEBUG_LOG_MAX_BYTES) {
      fileLoggingDisabled = true;
      return;
    }
    fs.writeSync(fd, bytes);
  } catch {
    fileLoggingDisabled = true;
    originalStderrWrite('⚠️ [MCP Stdio] Optional diagnostic file unavailable; stderr continues.\n');
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { fileLoggingDisabled = true; }
    }
    if (lock) {
      try {
        const current = fs.lstatSync(lock.path);
        if (current.dev === lock.dev && current.ino === lock.ino) fs.rmdirSync(lock.path);
        else fileLoggingDisabled = true;
      } catch { fileLoggingDisabled = true; }
    }
  }
}

if (enableFileLogging) appendMcpDebugLog('📝 [MCP Stdio] Optional diagnostic capture initialized');

process.stderr.write = ((
  chunk: any,
  encoding?: BufferEncoding,
  callback?: (err?: Error) => void
) => {
  if (!fileLoggingDisabled) {
    try {
      const snippet = typeof chunk === 'string'
        ? chunk.slice(0, MCP_DEBUG_LOG_CHUNK_CHARACTERS)
        : Buffer.isBuffer(chunk)
          ? chunk.subarray(0, MCP_DEBUG_LOG_CHUNK_CHARACTERS)
              .toString(typeof encoding === 'string' ? encoding : 'utf8')
          : String(chunk).slice(0, MCP_DEBUG_LOG_CHUNK_CHARACTERS);
      appendMcpDebugLog(snippet);
    } catch {
      fileLoggingDisabled = true;
    }
  }
  return originalStderrWrite(chunk as any, encoding as any, callback as any);
}) as any;

// Redirect console.log/warn/error to stderr to prevent corrupting JSON-RPC on stdout
// This is critical because Codex expects only JSON-RPC messages on stdout
const redirectConsoleToStderr = () => {
  console.log = (...args: any[]) => {
    process.stderr.write(`[console.log] ${args.join(' ')}\n`);
  };
  console.warn = (...args: any[]) => {
    process.stderr.write(`[console.warn] ${args.join(' ')}\n`);
  };
  console.error = (...args: any[]) => {
    process.stderr.write(`[console.error] ${args.join(' ')}\n`);
  };
  console.info = (...args: any[]) => {
    process.stderr.write(`[console.info] ${args.join(' ')}\n`);
  };
};

redirectConsoleToStderr();

// Log script load immediately (before any async operations)
process.stderr.write(`\n🔵 [MCP Stdio] Script loaded at ${new Date().toISOString()}\n`);
process.stderr.write(`🔵 [MCP Stdio] Process ID: ${process.pid}\n`);
process.stderr.write(`🔵 [MCP Stdio] Command line: ${process.argv.join(' ')}\n`);
process.stderr.write(`🔵 [MCP Stdio] Tool transport: ${process.env.AGLIT_SDK_TRANSPORT}\n`);

const toolAliasByOriginal = new Map<string, string>();
const originalToolByAlias = new Map<string, string>();
const toolRequiresApprovalMap = new Map<string, boolean>();

const sanitizeToolName = (name: string): string => {
  if (!name || typeof name !== 'string') {
    return 'tool';
  }

  const allowed = name.replace(/[^a-zA-Z0-9_.:-]/g, '_');
  let sanitized = allowed.length > 0 ? allowed : 'tool';

  if (sanitized.length > 64) {
    sanitized = sanitized.slice(0, 64);
  }

  return sanitized || 'tool';
};

const registerToolAlias = (originalName: string): string => {
  if (toolAliasByOriginal.has(originalName)) {
    return toolAliasByOriginal.get(originalName)!;
  }

  const base = sanitizeToolName(originalName);
  let alias = base;
  let suffix = 1;
  while (originalToolByAlias.has(alias) && originalToolByAlias.get(alias) !== originalName) {
    const candidate = `${base}_${suffix++}`;
    alias = candidate.length > 64 ? candidate.slice(0, 64) : candidate;
  }

  toolAliasByOriginal.set(originalName, alias);
  originalToolByAlias.set(alias, originalName);
  return alias;
};

const resolveOriginalToolName = (aliasOrOriginal: string): string => {
  if (!aliasOrOriginal) {
    return aliasOrOriginal;
  }
  return originalToolByAlias.get(aliasOrOriginal) || aliasOrOriginal;
};

const removeApprovalRequestFromSchema = (
  schema: ExtendedJSONSchema | undefined
): ExtendedJSONSchema => {
  if (!schema || typeof schema !== 'object') {
    return (schema ?? { type: 'object' }) as ExtendedJSONSchema;
  }
  const candidate = schema as ExtendedJSONSchema;
  const properties =
    candidate.properties && typeof candidate.properties === 'object'
      ? { ...candidate.properties }
      : null;
  if (properties && 'x_aglit_ai_approval_request' in properties) {
    delete properties.x_aglit_ai_approval_request;
  }
  const required = Array.isArray(candidate.required)
    ? candidate.required.filter(
        field => typeof field === 'string' && field !== 'x_aglit_ai_approval_request'
      )
    : undefined;
  const nextSchema: ExtendedJSONSchema = {
    ...candidate,
    ...(properties ? { properties } : {}),
  };
  if (required !== undefined) {
    nextSchema.required = required;
  }
  return nextSchema;
};

type ToolExecutionResponse = {
  result?: Record<string, unknown>;
  error?: { message?: string; data?: unknown };
};

const buildToolErrorResult = (error: ToolExecutionResponse['error']) => {
  const message =
    typeof error?.message === 'string' && error.message.trim().length > 0
      ? error.message.trim()
      : 'Tool execution failed';
  const dataText = error?.data !== undefined ? `\n\n${JSON.stringify(error.data, null, 2)}` : '';
  return {
    content: [
      {
        type: 'text',
        text: `${message}${dataText}`,
      },
    ],
    isError: true,
  };
};

const normalizeToolResult = (response: ToolExecutionResponse | null | undefined) => {
  if (!response) {
    return {
      content: [{ type: 'text', text: 'Tool execution failed (no response)' }],
      isError: true,
    };
  }
  if (response.error) {
    return buildToolErrorResult(response.error);
  }
  const result = response.result as any;
  if (result && typeof result === 'object' && Array.isArray(result.content)) {
    return normalizeMcpBusinessOutput(result);
  }
  const text = typeof result === 'string' ? result : JSON.stringify(result ?? null, null, 2);
  return {
    content: [{ type: 'text', text }],
    isError: (result as any)?.isError === true,
  };
};

const responseSizeLimiter = new McpStdioResponseSizeLimiter();

const getConfiguredMaxToolResponseSize = (): number | null | undefined => {
  if (
    cachedAgentConfig &&
    Object.prototype.hasOwnProperty.call(cachedAgentConfig, 'maxToolResponseSize')
  ) {
    return cachedAgentConfig.maxToolResponseSize;
  }

  const configFilePath = process.env.AGLIT_AGENT_CONFIG_FILE;
  if (configFilePath) {
    try {
      const parsed = JSON.parse(fs.readFileSync(configFilePath, 'utf8'));
      cachedAgentConfig = parsed;
      return parsed.maxToolResponseSize;
    } catch (error) {
      process.stderr.write(
        `⚠️ [MCP Stdio] Failed to read maxToolResponseSize from config file: ${error}\n`
      );
    }
  }

  const envAgentConfig = process.env.AGLIT_AGENT_CONFIG;
  if (envAgentConfig) {
    try {
      const parsed = JSON.parse(envAgentConfig);
      cachedAgentConfig = parsed;
      return parsed.maxToolResponseSize;
    } catch (error) {
      process.stderr.write(
        `⚠️ [MCP Stdio] Failed to parse maxToolResponseSize from env config: ${error}\n`
      );
    }
  }

  return undefined;
};

// Parse command line arguments
const args = process.argv.slice(2);
let agentId = DEFAULT_AGENT_ID;
let agentVersion: string | undefined;
let sessionPath: string | undefined;
let sessionIdArg: string | undefined;
let useDesktopApprovals = false;
let deployCanary = false;

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--agent-id' && i + 1 < args.length) {
    agentId = args[i + 1];
  } else if (args[i] === '--version' && i + 1 < args.length) {
    agentVersion = args[i + 1];
  } else if (args[i] === '--session-path' && i + 1 < args.length) {
    sessionPath = args[i + 1];
  } else if (args[i] === '--session-id' && i + 1 < args.length) {
    sessionIdArg = args[i + 1];
  } else if (args[i] === '--deploy-canary') {
    deployCanary = true;
  } else if (args[i] === '--use-desktop-approvals') {
    useDesktopApprovals = true;
  } else if (args[i] === '--compressed-tools' && i + 1 < args.length) {
    // Ignore the obsolete switch in older persisted session configs; tools stay canonical.
    i += 1;
  }
}

if (deployCanary && agentId === 'root-agent')
  throw new Error('Deployment verification requires a configured non-root employee');

process.stderr.write(
  `🔵 [MCP Stdio] Parsed args - Agent: ${agentId}, Version: ${agentVersion || 'latest'}, Session: ${sessionIdArg || 'N/A'}, UseDesktopApprovals: ${useDesktopApprovals}\n`
);

const resolveApiBase = (): URL => {
  const candidates = [
    process.env.AGLIT_REMOTE_API_BASE_URL,
    process.env.AGLIT_API_URL,
    process.env.REMOTE_API_BASE_URL,
    process.env.AGLIT_REMOTE_ACCESS_BASE_URL,
    process.env.AGLIT_API_ENDPOINT,
    `http://${SERVER_HOST}:${SERVER_PORT}`,
  ];

  for (const raw of candidates) {
    if (!raw) {
      continue;
    }
    try {
      const normalized = raw.endsWith('/') ? raw : `${raw}/`;
      return new URL(normalized);
    } catch {
      // ignore invalid candidate
    }
  }

  return new URL(`http://${SERVER_HOST}:${SERVER_PORT}/`);
};

// These are mutable so they can be updated after port discovery
let API_BASE_URL = resolveApiBase();
let API_BASE_DISPLAY = API_BASE_URL.toString().replace(/\/+$/, '');

/**
 * Update the API base URL after port discovery.
 * Must be called after discoverServerPort() completes.
 */
function updateApiBaseAfterDiscovery(): void {
  API_BASE_URL = resolveApiBase();
  API_BASE_DISPLAY = API_BASE_URL.toString().replace(/\/+$/, '');
  process.stderr.write(`🌐 [MCP Stdio] API base resolved to ${API_BASE_DISPLAY}\n`);
}

function resolveTargetUrl(pathOrUrl: string): URL {
  if (/^https?:\/\//i.test(pathOrUrl)) {
    return new URL(pathOrUrl);
  }
  const relativePath = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`;
  return new URL(relativePath, API_BASE_URL);
}

// HTTP client helper function
function makeHttpRequest(pathOrUrl: string, options: any = {}): Promise<any> {
  const parsedUrl = resolveTargetUrl(pathOrUrl);
  const normalizedHostname = parsedUrl.hostname.toLowerCase();
  const isLocalSdkTarget =
    normalizedHostname === 'localhost' ||
    normalizedHostname === '127.0.0.1' ||
    normalizedHostname === '::1' ||
    normalizedHostname === '[::1]';

  // Tool discovery, settings, version checks, and cleanup are SDK-scoped routes too. Keep them
  // on the same authenticated, token-rotation-aware localhost transport as tool execution.
  if (isLocalSdkTarget) {
    return callLocalSdkHttp({
      method: options.method || 'GET',
      path: parsedUrl.pathname + parsedUrl.search,
      body: options.body,
      headers: options.headers,
    });
  }

  return new Promise((resolve, reject) => {
    const requestOptions = {
      hostname: parsedUrl.hostname,
      port: parsedUrl.port || (parsedUrl.protocol === 'https:' ? 443 : 80),
      path: parsedUrl.pathname + parsedUrl.search,
      method: options.method || 'GET',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...options.headers,
      },
    };

    const transport = parsedUrl.protocol === 'https:' ? https : http;

    const req = transport.request(requestOptions, res => {
      let data = '';
      res.on('data', chunk => {
        data += chunk;
      });

      res.on('end', () => {
        try {
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            const result = data ? JSON.parse(data) : {};
            resolve(result);
          } else {
            reject(new Error(`HTTP ${res.statusCode}: ${data}`));
          }
        } catch (error) {
          reject(new Error(`Failed to parse response: ${error}`));
        }
      });
    });

    req.on('error', error => {
      const err = error as NodeJS.ErrnoException;
      if (err.code === 'ECONNREFUSED') {
        reject(
          new Error(
            `Cannot connect to backend at ${parsedUrl.href}. Is the Aglit AI desktop app running?`
          )
        );
      } else {
        reject(error);
      }
    });

    if (options.body) {
      req.write(JSON.stringify(options.body));
    }

    req.end();
  });
}

// Get agent configuration for proper naming
let agentName = 'Aglit AI';

// Cached agent config to avoid duplicate fetches in list_tools
let cachedAgentConfig: any = null;
let agentConfigPromise: Promise<any> | null = null;

// Keep the actual request in flight until it settles. A startup naming timeout must never
// replace this promise with null and make tools/list dispatch a second configuration request.
function loadAgentConfig(): Promise<any> {
  if (cachedAgentConfig) return Promise.resolve(cachedAgentConfig);
  if (!agentConfigPromise) {
    agentConfigPromise = getAgentConfig().finally(() => {
      agentConfigPromise = null;
    });
  }
  return agentConfigPromise;
}

// Pre-fetched tools cache to speed up tools/list
let prefetchedTools: any[] | null = null;
let prefetchedToolsPromise: Promise<any[]> | null = null;
const TOOL_METADATA_FETCH_TIMEOUT_MS = 8_000;

const notifyRuntimeGenerationChanged = (previousId: string, nextId: string): void => {
  prefetchedTools = null;
  prefetchedToolsPromise = null;
  runtimeHandoffEpoch += 1;
  for (const notifyHandoff of runtimeHandoffListeners) notifyHandoff();
  process.stderr.write(
    `🔄 [MCP Stdio] Runtime generation changed ${previousId} -> ${nextId}; invalidated tool schemas\n`
  );
  if (server) {
    void server.sendToolListChanged().catch(error => {
      process.stderr.write(
        `⚠️ [MCP Stdio] Failed to notify client that tool schemas changed: ${
          error instanceof Error ? error.message : String(error)
        }\n`
      );
    });
  }
};

const toolMetadataMatchesStableId = (toolMetadata: any, stableId: string): boolean => {
  if (!toolMetadata || typeof toolMetadata !== 'object') {
    return false;
  }
  const stableCandidates = new Set(
    listToolIdentifierCandidates(stableId).map(candidate => candidate.toLowerCase())
  );
  const metadataCandidates = [
    ...listToolIdentifierCandidates(
      typeof toolMetadata.id === 'string' ? toolMetadata.id : undefined
    ),
    ...listToolIdentifierCandidates(
      typeof toolMetadata.name === 'string' ? toolMetadata.name : undefined
    ),
  ].map(candidate => candidate.toLowerCase());
  return metadataCandidates.some(candidate => stableCandidates.has(candidate));
};

const findMissingToolMetadataIds = (stableIds: string[], allTools: any[]): string[] => {
  return stableIds.filter(
    stableId => !allTools.some(tool => toolMetadataMatchesStableId(tool, stableId))
  );
};

const normalizeToolsResponseForMcp = (response: any): any[] => {
  const standardTools = response.tools || [];
  const customTools = (response.customTools || []).map((ct: any) => ({
    ...ct.tool,
    id: ct.id || ct.tool?.id,
    name: ct.tool?.name || ct.id,
  }));
  return [...standardTools, ...customTools];
};

type ToolApprovalMode = 'all' | 'read_only' | 'intelligent' | 'none';

const withTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string
): Promise<T> => {
  let timeout: NodeJS.Timeout | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timeout = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
};

const getToolApprovalModeForMcp = async (): Promise<ToolApprovalMode> => {
  try {
    const settingsUrl = resolveTargetUrl('/system/settings');
    const settingsResponse = await withTimeout(
      makeHttpRequest(settingsUrl.toString()),
      TOOL_METADATA_FETCH_TIMEOUT_MS,
      `Timed out fetching tool approval mode after ${TOOL_METADATA_FETCH_TIMEOUT_MS}ms`
    );
    const mode = settingsResponse?.settings?.toolApprovalMode;
    if (mode === 'all' || mode === 'read_only' || mode === 'intelligent' || mode === 'none') {
      return mode;
    }
  } catch (error) {
    process.stderr.write(
      `⚠️ [MCP Stdio] Failed to read tool approval mode; defaulting to intelligent: ${
        error instanceof Error ? error.message : String(error)
      }\n`
    );
  }

  return 'intelligent';
};

// Native Codex sessions discover vendor tools directly. No renamed wrapper fallback.
const isNativeCodexWrapper = (id: string): boolean =>
  process.env.AGLIT_CODEX_NATIVE_LIFECYCLE === '1' &&
  (id === 'p1_codex_browser' || id === 'p1_codex_computer');

const fetchToolsForMcp = async (toolIds: string[]): Promise<any[]> => {
  const toolsUrlBase = resolveTargetUrl('/user/tools');
  toolsUrlBase.searchParams.set('minimalSchema', 'true');
  toolsUrlBase.searchParams.set('agentId', agentId);
  if (toolIds.length > 0) {
    toolsUrlBase.searchParams.set('toolIds', toolIds.join(','));
  }
  const allToolsResponse = await withTimeout(
    makeHttpRequest(toolsUrlBase.toString()),
    TOOL_METADATA_FETCH_TIMEOUT_MS,
    `Timed out fetching tool metadata after ${TOOL_METADATA_FETCH_TIMEOUT_MS}ms`
  );
  return normalizeToolsResponseForMcp(allToolsResponse);
};

// Start pre-fetching tools as soon as we have agent config
function startToolsPrefetch() {
  if (prefetchedToolsPromise) return; // Already prefetching

  const config = cachedAgentConfig;
  if (!config?.toolIds?.length) return; // No config yet

  const toolIds = resolveMcpCatalogToolIds(config.toolIds, ALWAYS_ENABLED_TOOL_IDS, deployCanary)
    .filter(id => !getToolSchema(id)?.isRetired && !isNativeCodexWrapper(id));
  process.stderr.write(`🚀 [MCP Stdio] Pre-fetching ${toolIds.length} tools...\n`);
  const startTime = Date.now();

  prefetchedToolsPromise = fetchToolsForMcp(toolIds)
    .then((response: any) => {
      prefetchedTools = Array.isArray(response) ? response : normalizeToolsResponseForMcp(response);
      const missing = findMissingToolMetadataIds(toolIds, prefetchedTools);
      if (missing.length > 0) {
        process.stderr.write(
          `⚠️ [MCP Stdio] Pre-fetched tools are missing metadata for ${missing.length} configured IDs: ${missing
            .slice(0, 8)
            .join(', ')}${missing.length > 8 ? ', ...' : ''}\n`
        );
      }
      process.stderr.write(
        `✅ [MCP Stdio] Pre-fetched ${prefetchedTools.length} tools in ${Date.now() - startTime}ms\n`
      );
      return prefetchedTools;
    })
    .catch((err: any) => {
      process.stderr.write(`⚠️ [MCP Stdio] Tools pre-fetch failed: ${err}\n`);
      return [];
    });
}

async function getAgentConfig() {
  if (deployCanary)
    throw new Error('Deploy canary cannot fetch configuration through a root SDK tool');
  try {
    // Fetch agent config via p1_agent tool using SDK (type-safe)
    const effectiveSessionPath = await ensureSessionPath();
    process.stderr.write(`📡 [MCP Stdio] Fetching agent name via SDK p1_agent tool...\n`);
    process.stderr.write(
      `📡 [MCP Stdio] AGLIT_USER_DATA_PATH: ${process.env.AGLIT_USER_DATA_PATH || 'NOT SET'}\n`
    );
    process.stderr.write(
      `📡 [MCP Stdio] AGLIT_SDK_IPC_DIR: ${process.env.AGLIT_SDK_IPC_DIR || 'NOT SET'}\n`
    );
    const reqStart = Date.now();
    const configDeadline = reqStart + 15_000;

    // Always use root-agent for SDK calls - custom agents may not have permission to execute p1_agent tool
    const sdkAgentId = 'root-agent';
    process.stderr.write(`📡 [MCP Stdio] Calling executeTool with agentId: ${sdkAgentId}...\n`);
    const { data: toolResponse } = await executeToolWithTransportWatchdog(
      {
        agentId: sdkAgentId,
        timeoutMs: Math.max(1, configDeadline - Date.now()),
        request: {
          method: 'tools/call',
          params: {
            name: 'p1_agent',
            arguments: {
              action: 'get',
              agentId, // Still fetch the config for the target agent
              x_aglit_ai_tool_reason: 'MCP: Fetching agent name for server initialization',
            },
          },
          _meta: {
            sessionId: mcpSessionId,
            sessionPath: effectiveSessionPath,
          },
        },
      },
      'agent config'
    );

    const reqDuration = Date.now() - reqStart;
    process.stderr.write(`📡 [MCP Stdio] Agent config request completed (${reqDuration}ms)\n`);

    // MCP CallToolResult has the typed output in _meta.result, not directly in result
    // result = { content: [...], _meta: { result: { agent: {...} } } }
    const callToolResult = toolResponse?.result as {
      _meta?: { result?: unknown; deferred?: boolean; executionId?: string };
      structuredContent?: unknown;
      isError?: boolean;
    } | undefined;
    if (callToolResult?.isError) throw new Error('Agent configuration request failed');
    let toolResult = (callToolResult?._meta?.result ?? callToolResult?.structuredContent) as
      P1Agent_GetOutput | undefined;
    if (!toolResult?.agent && callToolResult?._meta?.deferred) {
      const executionId = callToolResult._meta.executionId;
      if (!executionId || !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(executionId)) {
        throw new Error('Deferred agent configuration execution identity missing');
      }
      const until = configDeadline;
      while (Date.now() < until) {
        const { data: observed } = await executeToolWithTransportWatchdog({
          agentId: sdkAgentId,
          timeoutMs: Math.max(1, until - Date.now()),
          request: {
            method: 'tools/call',
            params: { name: 'p1_system', arguments: {
              action: 'view_tool_result', toolExecutionId: executionId,
              sessionId: mcpSessionId, agentId: sdkAgentId,
              x_aglit_ai_tool_reason: 'Reading agent configuration result',
            } },
            _meta: { sessionId: mcpSessionId, sessionPath: effectiveSessionPath },
          },
        }, 'agent configuration result');
        const result = observed?.result as { _meta?: { result?: any }; structuredContent?: any } | undefined;
        const receipt = result?._meta?.result ?? result?.structuredContent;
        if (!receipt || receipt.success !== true || receipt.action !== 'view_tool_result' ||
            typeof receipt.isExecuting !== 'boolean' || typeof receipt.isError !== 'boolean' ||
            receipt.agentId !== sdkAgentId || receipt.sessionId !== mcpSessionId ||
            receipt.toolExecutionId !== executionId || receipt.toolName !== 'p1_agent') {
          throw new Error('Agent configuration result ownership unresolved');
        }
        if (receipt.isError) throw new Error('Deferred agent configuration failed');
        if (!receipt.isExecuting) {
          toolResult = receipt.responsePayload as P1Agent_GetOutput | undefined;
          break;
        }
        await new Promise(resolve => setTimeout(resolve, Math.min(250, Math.max(1, until - Date.now()))));
      }
    }
    const agentResponse = toolResult?.agent;
    if (toolResult?.success !== true || toolResult.action !== 'get' ||
        toolResult.found === false || !agentResponse || agentResponse.id !== agentId ||
        !Array.isArray(agentResponse.toolIds) ||
        agentResponse.toolIds.some(id => typeof id !== 'string' || !id.trim())) {
      throw new Error('Cannot cache unresolved or invalid agent configuration');
    }
    agentName = agentResponse.name || 'Executive Assistant';
    // Cache the full agent config for list_tools handler
    cachedAgentConfig = agentResponse;
    process.stderr.write(`✅ [MCP Stdio] Loaded and cached agent config: ${agentName}\n`);
    return agentResponse;
  } catch (error) {
    process.stderr.write(
      `⚠️  [MCP Stdio] Could not load agent config, using default name: ${error}\n`
    );
    process.stderr.write(
      `⚠️  [MCP Stdio] Error details: ${error instanceof Error ? error.stack : 'N/A'}\n`
    );
    return null;
  }
}

// Server will be created after loading agent config
let server: Server | null = null;

// Use AGLIT_SESSION_ID from environment if available, otherwise generate random UUID
// This allows sessions to persist across conversation resumes
const crypto = require('crypto');
const mcpSessionId =
  sessionIdArg ||
  process.env.AGLIT_SESSION_ID ||
  sessionPath?.split('/').pop() ||
  crypto.randomUUID();
process.stderr.write(
  `📝 [MCP Stdio] Session ID: ${mcpSessionId}${process.env.AGLIT_SESSION_ID ? ' (from AGLIT_SESSION_ID env)' : sessionPath ? ' (from session path)' : ' (random UUID)'}\n`
);

let resolvedSessionPath: string | null = null;
let resolvingSessionPath: Promise<string | undefined> | null = null;

async function ensureSessionPath(): Promise<string | undefined> {
  if (resolvedSessionPath !== null) {
    return resolvedSessionPath || undefined;
  }

  if (!resolvingSessionPath) {
    resolvingSessionPath = (async () => {
      const candidateSessionId = sessionIdArg || mcpSessionId;

      if (!candidateSessionId) {
        return process.env.AGLIT_SESSION_PATH;
      }

      try {
        const derivedPath = await resolveMcpStdioSessionPath({
          userDataPath: PathManager.getUserDataPath(),
          agentId,
          sessionId: candidateSessionId,
          explicitSessionPath: sessionPath ?? process.env.AGLIT_SESSION_PATH,
        });
        resolvedSessionPath = derivedPath;
        return derivedPath;
      } catch (error) {
        process.stderr.write(
          `⚠️  [MCP Stdio] Failed to resolve session path from session ID: ${error}\n`
        );
        const fallback = process.env.AGLIT_SESSION_PATH;
        resolvedSessionPath = fallback ?? null;
        return fallback;
      }
    })();
  }

  return resolvingSessionPath;
}

// Setup MCP handlers function
function setupMCPHandlers(server: Server) {
  server.setRequestHandler(asMcpRequestSchema(ListToolsRequestSchema), async () => {
    const startTime = Date.now();
    try {
      await refreshActiveServerPort();
      process.stderr.write(
        `🔍 [MCP Stdio] Fetching tools for agent: ${agentId}${agentVersion ? ` version: ${agentVersion}` : ''}\n`
      );
      process.stderr.write(`🔍 [MCP Stdio] Backend URL: ${API_BASE_DISPLAY}\n`);
      // Settings and catalog resolution are independent authenticated reads. Overlap them
      // instead of adding a settings round trip after all tool metadata has arrived.
      const toolApprovalModePromise = getToolApprovalModeForMcp();

      // Use agent config from env var (fastest), cache, or fetch via SDK
      const agentConfigStart = Date.now();
      let agentResponse = cachedAgentConfig;

      // Check if agent config was passed via file or env var (saves ~1 second)
      const configFilePath = process.env.AGLIT_AGENT_CONFIG_FILE;
      const envAgentConfig = process.env.AGLIT_AGENT_CONFIG;

      if (!agentResponse && configFilePath) {
        try {
          const configContent = fs.readFileSync(configFilePath, 'utf8');
          agentResponse = JSON.parse(configContent);
          cachedAgentConfig = agentResponse; // Cache for subsequent calls
          agentName = agentResponse.displayName || agentName;
          process.stderr.write(`✅ [MCP Stdio] Using agent config from file (${agentName})\n`);
        } catch (e) {
          process.stderr.write(`⚠️ [MCP Stdio] Failed to read AGLIT_AGENT_CONFIG_FILE: ${e}\n`);
        }
      }

      if (!agentResponse && envAgentConfig) {
        try {
          agentResponse = JSON.parse(envAgentConfig);
          cachedAgentConfig = agentResponse; // Cache for subsequent calls
          agentName = agentResponse.displayName || agentName;
          process.stderr.write(`✅ [MCP Stdio] Using agent config from env var (${agentName})\n`);
        } catch (e) {
          process.stderr.write(`⚠️ [MCP Stdio] Failed to parse AGLIT_AGENT_CONFIG: ${e}\n`);
        }
      }

      if (!agentResponse) {
        process.stderr.write(`📡 [MCP Stdio] Resolving shared agent config request...\n`);
        agentResponse = await loadAgentConfig();
        if (!agentResponse) {
          throw new Error('Cannot list tools without resolved agent configuration');
        }
      } else if (cachedAgentConfig && !envAgentConfig) {
        process.stderr.write(`✅ [MCP Stdio] Using cached agent config (${agentName})\n`);
      }
      process.stderr.write(
        `⏱️  [MCP Stdio] Agent config resolution took ${Date.now() - agentConfigStart}ms\n`
      );

      // Extract tools from agent configuration and include always-enabled tools
      const agentToolIds = agentResponse.toolIds || [];
      // Always include core tools (respond_to_user, todo tools) that cannot be disabled
      const toolIdSet = new Set<string>(
        resolveMcpCatalogToolIds(agentToolIds, ALWAYS_ENABLED_TOOL_IDS, deployCanary)
          .filter(id => !getToolSchema(id)?.isRetired && !isNativeCodexWrapper(id))
      );
      // Type the tool contexts map properly for access to AgentToolContext properties
      const toolContexts: Partial<Record<string, Partial<AgentToolContext>>> =
        agentResponse.toolIdToAgentSpecificToolContext || {};

      // Filter out tools marked as remote_mcp_only (these are only for remote MCP access, not local sessions)
      // This applies to tools like "copy assistant messages", "copy user messages", "copy system prompt"
      // which are only useful when accessed via the remote MCP server
      const allToolIds = Array.from(toolIdSet);
      const remoteMcpOnlyCount = allToolIds.filter(id => {
        const ctx = toolContexts[id];
        return ctx?.remote_mcp_only === true;
      }).length;
      const toolIds = allToolIds.filter(id => {
        const ctx = toolContexts[id];
        return ctx?.remote_mcp_only !== true && !getToolSchema(id)?.isRetired;
      });
      if (remoteMcpOnlyCount > 0) {
        process.stderr.write(
          `🚫 [MCP Stdio] Filtered out ${remoteMcpOnlyCount} remote_mcp_only tools (not available in local sessions)\n`
        );
      }
      process.stderr.write(
        `📋 [MCP Stdio] Agent has ${agentToolIds.length} configured + ${ALWAYS_ENABLED_TOOL_IDS.length} core tools = ${toolIds.length} available tool IDs\n`
      );

      // Use pre-fetched tools if available (fast path), otherwise fetch
      const toolsFetchStart = Date.now();
      let allTools: any[];

      if (prefetchedTools) {
        // Use pre-fetched tools (0ms)
        allTools = prefetchedTools;
        process.stderr.write(
          `✅ [MCP Stdio] Using pre-fetched tools (${allTools.length} tools, 0ms)\n`
        );
      } else if (prefetchedToolsPromise) {
        // Wait for in-progress pre-fetch
        process.stderr.write(`⏳ [MCP Stdio] Waiting for in-progress tools pre-fetch...\n`);
        allTools = await prefetchedToolsPromise;
        process.stderr.write(
          `✅ [MCP Stdio] Pre-fetch completed (${allTools.length} tools, ${Date.now() - toolsFetchStart}ms)\n`
        );
      } else {
        // Fallback: fetch tools (slow path)
        process.stderr.write(`📡 [MCP Stdio] Fetching ${toolIds.length} tools (no pre-fetch)...\n`);
        allTools = await fetchToolsForMcp(toolIds);
        process.stderr.write(
          `⏱️  [MCP Stdio] Tools fetch took ${Date.now() - toolsFetchStart}ms\n`
        );
      }
      const missingToolMetadataIds = findMissingToolMetadataIds(toolIds, allTools);
      if (missingToolMetadataIds.length > 0) {
        process.stderr.write(
          `⚠️ [MCP Stdio] Detected missing tool metadata for ${missingToolMetadataIds.length} configured IDs; refreshing tools registry...\n`
        );
        try {
          allTools = await fetchToolsForMcp(toolIds);
          prefetchedTools = allTools;
        } catch (error) {
          process.stderr.write(
            `⚠️ [MCP Stdio] Tool metadata refresh failed; continuing with fallback schemas: ${
              error instanceof Error ? error.message : String(error)
            }\n`
          );
        }
        const remainingMissingToolMetadataIds = findMissingToolMetadataIds(toolIds, allTools);
        if (remainingMissingToolMetadataIds.length > 0) {
          process.stderr.write(
            `⚠️ [MCP Stdio] Still missing ${remainingMissingToolMetadataIds.length} tool metadata entries after refresh: ${remainingMissingToolMetadataIds
              .slice(0, 8)
              .join(', ')}${remainingMissingToolMetadataIds.length > 8 ? ', ...' : ''}\n`
          );
        } else {
          process.stderr.write(
            `✅ [MCP Stdio] Tools registry refresh restored full metadata coverage\n`
          );
        }
      }
      process.stderr.write(`✅ [MCP Stdio] Tools registry has ${allTools.length} total tools\n`);
      const toolApprovalMode = await toolApprovalModePromise;
      process.stderr.write(
        `🛡️  [MCP Stdio] Tool approval mode for descriptors: ${toolApprovalMode}\n`
      );

      const tools = toolIds.flatMap((stableId: string, index: number) => {
        // Type context as Partial<AgentToolContext> for proper property access
        const context: Partial<AgentToolContext> = toolContexts[stableId] || {};
        const defaultContext: Partial<AgentToolContext> = toolContexts.__default__ || {};
        const toolMetadata = allTools.find((t: any) => toolMetadataMatchesStableId(t, stableId));

        if (!toolMetadata && index < 3) {
          process.stderr.write(`⚠️  [MCP Stdio] No metadata found for tool: ${stableId}\n`);
        }

        const normalizedStableId =
          typeof stableId === 'string' ? stableId.trim().toLowerCase() : '';
        const shouldUseStableToolIdAsName = normalizedStableId.startsWith('custom_');
        const fullToolName = shouldUseStableToolIdAsName
          ? stableId
          : toolMetadata?.name || stableId;
        const sanitizedName = registerToolAlias(fullToolName);
        const requiresApprovalFlag =
          context?.requires_approval === true &&
          !shouldDisableMcpDescriptorApprovalForTool(stableId);
        const effectiveRequiresApproval =
          requiresApprovalFlag && useDesktopApprovals && toolApprovalMode === 'all';
        toolRequiresApprovalMap.set(sanitizedName, effectiveRequiresApproval);
        if (effectiveRequiresApproval) {
          process.stderr.write(
            `🛡️  [MCP Stdio] Tool ${sanitizedName} requires manual approval before execution\n`
          );
        }
        const fallbackDescription =
          context.customDescription || toolMetadata?.description || `Tool: ${fullToolName}`;
        const decoratedDescription = effectiveRequiresApproval
          ? `${fallbackDescription}\n\n⚠️ This tool requires manual approval before it will run.`
          : fallbackDescription;

        const rawReasonMetadata = context.reason;
        const rawDefaultReasonMetadata = defaultContext.reason;
        const stringReason =
          typeof rawReasonMetadata === 'string' ? rawReasonMetadata.trim() : undefined;
        const defaultStringReason =
          typeof rawDefaultReasonMetadata === 'string'
            ? rawDefaultReasonMetadata.trim()
            : undefined;
        const baseSchema =
          toolMetadata?.inputSchema ||
          ({
            type: 'object',
            properties: {},
            required: [],
          } as any);
        const allowedActions = deployCanary
          ? ['computer_metrics']
          : applyAlwaysAllowedActionsForTool(
              stableId,
              resolveAllowedActionsFromToolContexts(context, defaultContext) ??
                getRoleToolActions(
                  resolveOrgRole({
                    orgRole: (cachedAgentConfig as { orgRole?: string | null } | null)?.orgRole,
                  }),
                  stableId
                )
            );
        if (Array.isArray(allowedActions) && allowedActions.length === 0) {
          return [];
        }
        const propertiesByAction = toolMetadata?.propertiesByAction;
        const actionFilteredSchema =
          allowedActions !== null
            ? filterInputSchemaByAllowedActions(baseSchema, allowedActions, {
                propertiesByAction,
              })
            : baseSchema;
        // For AI-facing schemas, add x_aglit_ai framework parameters and require key fields.
        const frameworkParams = {
          reasonDescription:
            stringReason && stringReason.toLowerCase() !== 'required'
              ? stringReason
              : defaultStringReason && defaultStringReason.toLowerCase() !== 'required'
                ? defaultStringReason
                : undefined,
          includeApprovalRequest: true,
          requiredParams: effectiveRequiresApproval
            ? ['x_aglit_ai_tool_reason', 'x_aglit_ai_approval_request']
            : ['x_aglit_ai_tool_reason'],
        };
        const exactSchemas = getToolSchema(stableId)?.actionInputSchemas;
        const catalogActions = listSchemaActionNames(actionFilteredSchema);
        const exactActions = exactSchemas
          ? catalogActions.filter(action => !!exactSchemas[action])
          : [];
        if (exactSchemas && exactActions.length !== catalogActions.length) {
          process.stderr.write(
            `⚠️ [MCP Stdio] Omitting actions without exact contracts for ${stableId}: ${catalogActions.filter(action => !exactSchemas[action]).join(',')}\n`
          );
        }
        if (exactSchemas && !exactActions.length) return [];
        const inputSchema = exactSchemas
          ? exactActionSchema(exactActions, exactSchemas, schema =>
              addFrameworkParamsToSchema(schema, frameworkParams)
            )
          : addFrameworkParamsToSchema(actionFilteredSchema, frameworkParams);
        const descriptor = {
          description: decoratedDescription,
          metadata: {
            ...(toolMetadata?.metadata || {}),
            requires_approval: effectiveRequiresApproval,
          },
        };
        return [
          {
            name: sanitizedName,
            ...descriptor,
            inputSchema,
          },
        ];
      });

      process.stderr.write(
        `✅ [MCP Stdio] Retrieved ${tools.length} tools for agent ${agentId} names=${tools.map((tool: { name?: string }) => tool.name).join(',')}\n`
      );
      logVerbatimToolSchemas(
        tools.map(tool => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
          metadata: tool.metadata as Record<string, unknown> | undefined,
        }))
      );
      process.stderr.write(
        `⏱️  [MCP Stdio] Total tools/list handler took ${Date.now() - startTime}ms\n`
      );

      return {
        tools,
      };
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      process.stderr.write(`❌ [MCP Stdio] Failed to fetch tools: ${errorMsg}\n`);
      throw new Error(`Failed to fetch tools: ${errorMsg}`);
    }
  });

  server.setRequestHandler(asMcpRequestSchema(CallToolRequestSchema), async (request: any) => {
    return runWithLoggingContext({ sessionId: mcpSessionId, agentId }, async () => {
      try {
        const aliasName = request.params.name;
        const resolvedName = resolveOriginalToolName(aliasName);
        const toolId = resolvedName;
        if (isNativeCodexWrapper(toolId)) throw new Error('Use the native Codex tools in this conversation.');
        const args = { ...(request.params.arguments || {}) };
        if (deployCanary) assertDeployCanaryCall(toolId, args);
        const buildFriendlyReason = (toolName: string, toolArgs: Record<string, any>): string => {
          const action = typeof toolArgs.action === 'string' ? toolArgs.action.toLowerCase() : '';
          const normalized = toolName.toLowerCase();

          if (normalized === 'p1_codex_browser' || normalized.startsWith('p1_browser')) {
            if (action === 'navigate') return 'Opening a web page';
            if (action === 'execute_javascript') return 'Reading the page';
            return action
              ? `Using the browser (${action.replace(/_/g, ' ')})`
              : 'Using the browser';
          }
          if (normalized === 'p1_codex_computer' || normalized.startsWith('p1_desktop')) {
            return 'Working on the desktop';
          }
          if (normalized.startsWith('p1_terminal')) {
            const rawCommand = typeof toolArgs.command === 'string' ? toolArgs.command.trim() : '';
            const rawText = typeof toolArgs.text === 'string' ? toolArgs.text.trim() : '';
            const command = rawCommand || rawText;
            if (command) {
              const firstLine = command.split('\n')[0]?.trim();
              const clipped =
                firstLine && firstLine.length > 80 ? `${firstLine.slice(0, 77)}...` : firstLine;
              if (clipped) {
                return `Run ${clipped}`;
              }
            }
            if (action === 'open') return 'Opening a terminal';
            if (action === 'type') return 'Running a terminal command';
            return 'Using the terminal';
          }
          if (normalized.startsWith('p1_file')) {
            if (action === 'view' || action === 'read') return 'Reading a file';
            if (
              action === 'write' ||
              action === 'update' ||
              action === 'append' ||
              action === 'revert'
            ) {
              return 'Saving a file';
            }
            if (action === 'delete') return 'Deleting a file';
            return 'Working with files';
          }
          if (normalized.startsWith('p1_system')) {
            if (action === 'speak') return 'Speaking';
            if (action === 'respond_to_user') return 'Wrapping up';
            if (action === 'request_user_input') return 'Asking for input';
            return 'Using system tools';
          }
          if (normalized.startsWith('mcp_')) {
            return 'Using an external tool';
          }
          return 'Using a tool';
        };

        const aliasSuffix = aliasName && aliasName !== toolId ? ` (alias: ${aliasName})` : '';
        process.stderr.write(
          `🔧 [MCP Stdio] Executing tool: ${toolId}${aliasSuffix} with args: ${JSON.stringify(sanitizeToolResponseForStorage(args)).substring(0, 100)}${agentVersion ? ` (version: ${agentVersion})` : ''}\n`
        );
        if (toolRequiresApprovalMap.get(aliasName || toolId)) {
          if (useDesktopApprovals) {
            process.stderr.write(
              `🛡️  [MCP Stdio] This tool is flagged for manual approval; expect the desktop app to pause execution\n`
            );
          } else {
            process.stderr.write(
              `🔓 [MCP Stdio] Tool requires approval but desktop approvals not enabled; executing directly\n`
            );
          }
        }

        // Note: Tool approval is handled by the desktop app via SSE streaming for desktop sessions.
        // MCP clients (like Claude CLI) execute tools directly without approval checks.
        // The desktop app's ChatDialog detects tool_start events and shows approval UI when needed.

        // Call the agent tool execution endpoint with version support
        const effectiveSessionPath = deployCanary ? undefined : await ensureSessionPath();

        process.stderr.write(
          `📡 [MCP Stdio] POST local-http:/agents/${agentId}${agentVersion ? `/${agentVersion}` : ''}/tools/execute\n`
        );
        process.stderr.write(`🔑 [MCP Stdio] Session ID: ${mcpSessionId}\n`);
        process.stderr.write(`📂 [MCP Stdio] Session path: ${effectiveSessionPath || 'NONE'}\n`);

        const requestedToolExecutionId = randomUUID();
        const executeToolRequest: Parameters<typeof executeTool>[0] = {
          agentId,
          agentVersion,
          timeoutMs: SDK_TOOL_TIMEOUT_MS,
          request: {
            jsonrpc: '2.0',
            id: '1',
            method: 'tools/call',
            params: {
              name: toolId,
              arguments: {
                ...args,
                x_aglit_ai_tool_reason:
                  args.x_aglit_ai_tool_reason || buildFriendlyReason(toolId, args),
              },
            },
            context: {
              sessionId: mcpSessionId,
              agentId: agentId,
            },
            _meta: {
              source: 'mcp_stdio',
              sessionId: mcpSessionId,
              conversationSessionId: mcpSessionId,
              // Readiness observes this device without creating synthetic chat artifacts.
              ...(deployCanary ? { persistExecution: false } : {
                userId: '3p-integration',
                sessionPath: effectiveSessionPath,
                conversationSessionPath: effectiveSessionPath,
                useDesktopApprovals,
                requestedToolExecutionId,
              }),
            },
          },
        };
        const generationChanged = await refreshActiveServerPort();
        if (generationChanged) {
          // The supervisor already advertised the promoted generation. This call has not been
          // sent yet, so execute it against the stable target instead of failing the tool and
          // asking the model to retry.
          process.stderr.write(
            `🔄 [MCP Stdio] Runtime generation changed before ${toolId}; continuing against the promoted supervisor target\n`
          );
        }
        const transportDeadlineMs = resolveMcpTransportDeadline(
          toolId,
          args,
          toolRequiresApprovalMap.get(aliasName || toolId) === true,
          SDK_TRANSPORT_WATCHDOG_MS
        );
        const response = (
          await executeWithMcpTransportDeadline(
            signal =>
              isReadOnlyTaskToolAction(toolId, args)
                ? executeReadOnlyToolAcrossRuntimeHandoff(
                    { ...executeToolRequest, signal },
                    `tool p1_task ${String(args.action)}`
                  )
                : executeTool({ ...executeToolRequest, signal }),
            transportDeadlineMs,
            requestedToolExecutionId
          )
        ).data;

        process.stderr.write(`✅ [MCP Stdio] Tool execution completed: ${toolId}\n`);

        const normalizedResult = normalizeToolResult(response as ToolExecutionResponse);
        const configuredMaxToolResponseSize = getConfiguredMaxToolResponseSize();
        const limitedResult = await responseSizeLimiter.apply(normalizedResult, {
          agentId,
          sessionId: mcpSessionId,
          sessionPath: effectiveSessionPath,
          toolId,
          action: typeof args.action === 'string' ? args.action : undefined,
          maxToolResponseSize:
            configuredMaxToolResponseSize === undefined
              ? DEFAULT_MAX_TOOL_RESPONSE_SIZE
              : configuredMaxToolResponseSize,
        });
        if (limitedResult !== normalizedResult) {
          process.stderr.write(
            `✂️ [MCP Stdio] Truncated tool response for ${toolId} to fit stdio payload limits\n`
          );
        }
        return materializeLocalImageResourceLinks(limitedResult);
      } catch (error) {
        const errorMsg = formatMcpTransportError(error);
        process.stderr.write(`❌ [MCP Stdio] Tool execution failed: ${errorMsg}\n`);

        // Return error in MCP format
        return {
          content: [
            {
              type: 'text',
              text: `Tool execution failed: ${errorMsg}`,
            },
          ],
          isError: true,
        };
      }
    });
  });

  server.setRequestHandler(asMcpRequestSchema(ListResourcesRequestSchema), async () => {
    return { resources: [] };
  });

  server.setRequestHandler(asMcpRequestSchema(ReadResourceRequestSchema), async () => {
    throw new Error('Resource reading not implemented');
  });
}

const delay = (ms: number): Promise<void> =>
  new Promise(resolvePromise => setTimeout(resolvePromise, ms));

// Start the server
async function main() {
  try {
    const startTime = Date.now();
    process.stderr.write(
      `⏱️  [MCP Stdio] Process age before main (includes bundle loading): ${Math.round(process.uptime() * 1000)}ms\n`
    );
    process.stderr.write(`\n⏰ [MCP Stdio] Startup timestamp: ${new Date().toISOString()}\n`);
    process.stderr.write(`📍 [MCP Stdio] Script started: ${__filename}\n`);
    process.stderr.write(
      `🚀 [MCP Stdio] Starting MCP server for agent: ${agentId}${agentVersion ? ` (version: ${agentVersion})` : ' (latest)'}\n`
    );
    process.stderr.write(`🆔 [MCP Stdio] Session ID: ${mcpSessionId}\n`);
    process.stderr.write(`📂 [MCP Stdio] Session path: ${sessionPath || 'NONE'}\n`);
    process.stderr.write(`🔧 [MCP Stdio] Node version: ${process.version}\n`);
    process.stderr.write(`💻 [MCP Stdio] Platform: ${process.platform}\n`);

    // Discover the actual server port if not explicitly set
    await discoverServerPort();
    updateApiBaseAfterDiscovery();
    process.stderr.write(`🔗 [MCP Stdio] Backend URL: ${API_BASE_DISPLAY}\n`);

    // Load agent configuration - check env var first (fastest), then fetch in background
    // Use agent ID as default name, update later if fetch succeeds
    process.stderr.write(`🔍 [MCP Stdio] Loading agent configuration...\n`);
    agentName = agentId.replace(/-/g, ' ').replace(/\b\w/g, l => l.toUpperCase()); // Convert agent-id to Agent Id

    // Check for agent config - prefer file (avoids Windows ENAMETOOLONG), fall back to env var
    const configFilePath = process.env.AGLIT_AGENT_CONFIG_FILE;
    const startupEnvConfig = process.env.AGLIT_AGENT_CONFIG;

    if (configFilePath) {
      try {
        const configContent = fs.readFileSync(configFilePath, 'utf8');
        const parsed = JSON.parse(configContent);
        cachedAgentConfig = parsed;
        agentName = parsed.displayName || agentName;
        process.stderr.write(
          `✅ [MCP Stdio] Loaded agent config from file at startup (${agentName})\n`
        );
        // Start pre-fetching tools immediately to overlap with Claude's startup
        startToolsPrefetch();
      } catch (e) {
        process.stderr.write(
          `⚠️ [MCP Stdio] Failed to read AGLIT_AGENT_CONFIG_FILE (${configFilePath}): ${e}\n`
        );
      }
    } else if (startupEnvConfig) {
      try {
        const parsed = JSON.parse(startupEnvConfig);
        cachedAgentConfig = parsed;
        agentName = parsed.displayName || agentName;
        process.stderr.write(
          `✅ [MCP Stdio] Loaded agent config from env var at startup (${agentName})\n`
        );
        // Start pre-fetching tools immediately to overlap with Claude's startup
        startToolsPrefetch();
      } catch (e) {
        process.stderr.write(
          `⚠️ [MCP Stdio] Failed to parse AGLIT_AGENT_CONFIG at startup: ${e}\n`
        );
      }
    }

    // Only fetch from SDK if env var wasn't available
    if (!cachedAgentConfig && deployCanary)
      throw new Error('Deploy canary requires supplied agent configuration');
    if (!cachedAgentConfig) {
      process.stderr.write(
        `🔍 [MCP Stdio] No env config, fetching agent config (non-blocking)...\n`
      );
      // Server initialization does not wait for the name. Catalog requests share the actual
      // in-flight operation, including when backend contention makes it take over two seconds.
      void loadAgentConfig();
    }

    // Validate version if specified
    if (agentVersion && agentVersion !== 'latest') {
      try {
        const versionsUrl = resolveTargetUrl(`/agents/${agentId}/versions`).toString();
        const versionsResponse = await makeHttpRequest(versionsUrl);

        const availableVersions =
          versionsResponse.availableVersions?.map((v: any) => v.version) || [];
        if (!availableVersions.includes(agentVersion)) {
          process.stderr.write(
            `⚠️  [MCP Stdio] Warning: Version ${agentVersion} not found for agent ${agentId}\n`
          );
          process.stderr.write(
            `📋 [MCP Stdio] Available versions: ${availableVersions.join(', ')}\n`
          );
          process.stderr.write(`🔄 [MCP Stdio] Falling back to latest version\n`);
        } else {
          process.stderr.write(
            `✅ [MCP Stdio] Version ${agentVersion} validated for agent ${agentId}\n`
          );
        }
      } catch (error) {
        process.stderr.write(`⚠️  [MCP Stdio] Could not validate version, continuing: ${error}\n`);
      }
    }

    // Create server with proper agent name
    process.stderr.write(`🔧 [MCP Stdio] Creating MCP Server instance...\n`);
    const serverName = agentName.toLowerCase().replace(/\s+/g, '-');
    server = new Server(
      {
        name: serverName,
        version: '1.0.0',
      },
      {
        capabilities: {
          tools: { listChanged: true },
          resources: {},
        },
      }
    );
    process.stderr.write(`✅ [MCP Stdio] Server instance created\n`);

    // Setup handlers
    process.stderr.write(`🔧 [MCP Stdio] Setting up MCP handlers...\n`);
    setupMCPHandlers(server);
    process.stderr.write(`✅ [MCP Stdio] Handlers configured\n`);

    process.stderr.write(`🔌 [MCP Stdio] Creating stdio transport...\n`);
    const transport = new StdioServerTransport();
    process.stderr.write(`🔌 [MCP Stdio] Connecting server to transport...\n`);
    await server.connect(transport);

    const totalDuration = Date.now() - startTime;
    process.stderr.write(
      `\n✅ [MCP Stdio] MCP server connected via stdio (total startup: ${totalDuration}ms, process age: ${Math.round(process.uptime() * 1000)}ms)\n`
    );
    process.stderr.write(
      `📋 [MCP Stdio] Agent: ${agentName} (${agentId}${agentVersion ? ` v${agentVersion}` : ' latest'})\n`
    );
    process.stderr.write(
      `🔧 [MCP Stdio] Use this server with Claude Desktop by adding it to your config\n`
    );
    process.stderr.write(`🎉 [MCP Stdio] Ready to receive requests!\n\n`);
  } catch (error) {
    process.stderr.write(`\n❌ [MCP Stdio] Failed to start server: ${error}\n`);
    process.stderr.write(
      `❌ [MCP Stdio] Error type: ${error instanceof Error ? error.constructor.name : typeof error}\n`
    );
    process.stderr.write(
      `❌ [MCP Stdio] Error message: ${error instanceof Error ? error.message : String(error)}\n`
    );
    process.stderr.write(
      `❌ [MCP Stdio] Stack trace:\n${error instanceof Error ? error.stack : 'N/A'}\n`
    );
    process.exit(1);
  }
}

// A bridge owns its stdio/SDK connections, not global session housekeeping. EOF is common
// between provider turns and must not dispatch a global cleanup request into the runtime.
let stdinCloseCalled = false;
const handleStdinClose = async () => {
  if (stdinCloseCalled) return;
  stdinCloseCalled = true;

  process.stderr.write(`🛑 [MCP Stdio] stdin closed (parent process exited), shutting down...\n`);

  try {
    await server?.close();
  } catch (error) {
    process.stderr.write(`⚠️ [MCP Stdio] Could not close owned stdio transport: ${error}\n`);
  } finally {
    closeLocalSdkIpcConnections();
    process.exit(0);
  }
};

process.stdin.on('close', handleStdinClose);
process.stdin.on('end', handleStdinClose);

// Handle graceful shutdown
process.on('SIGINT', () => {
  void handleStdinClose();
});

let transportRecoveryPromise: Promise<void> | null = null;

const recoverLongLivedTransport = (signal: 'SIGHUP' | 'SIGTERM'): Promise<void> => {
  runtimeHandoffEpoch += 1;
  for (const notifyHandoff of runtimeHandoffListeners) {
    notifyHandoff();
  }
  if (transportRecoveryPromise) {
    return transportRecoveryPromise;
  }

  transportRecoveryPromise = (async () => {
    process.stderr.write(
      `\n🔄 [MCP Stdio] Received ${signal}; preserving stdio and rehydrating runtime transport...\n`
    );
    // Do not close the SDK socket here. It may own an already-accepted tool request.
    // The IPC client keeps that request alive and reloads sdk-ipc.json if the previous
    // generation closes its socket; proactively closing it can duplicate or abort work.
    await refreshActiveServerPort().catch(error => {
      process.stderr.write(
        `⚠️ [MCP Stdio] Runtime target refresh after ${signal} failed: ${
          error instanceof Error ? error.message : String(error)
        }\n`
      );
    });
    process.stderr.write(
      `✅ [MCP Stdio] Runtime transport rehydrated after ${signal}; stdio remains connected\n`
    );
  })().finally(() => {
    transportRecoveryPromise = null;
  });

  return transportRecoveryPromise;
};

process.on('SIGHUP', () => {
  void recoverLongLivedTransport('SIGHUP');
});

process.on('SIGTERM', () => {
  void recoverLongLivedTransport('SIGTERM');
});

// Start the server
// Note: This is always run when the module is loaded, whether directly or via the runtime shim.
// This is intentional - the MCP stdio server should always start when loaded.
process.stderr.write(`🔵 [MCP Stdio] Calling main() to start server...\n`);
main().catch(error => {
  process.stderr.write(`\n❌ [MCP Stdio] Unhandled startup error: ${error}\n`);
  process.stderr.write(
    `❌ [MCP Stdio] Error type: ${error instanceof Error ? error.constructor.name : typeof error}\n`
  );
  process.stderr.write(`❌ [MCP Stdio] Stack:\n${error instanceof Error ? error.stack : 'N/A'}\n`);
  process.exit(1);
});
