'use strict';
var __importDefault =
  (this && this.__importDefault) ||
  function (mod) {
    return mod && mod.__esModule ? mod : { default: mod };
  };
Object.defineProperty(exports, '__esModule', { value: true });
exports.ToolRun = void 0;
exports.executeTool = executeTool;
exports.executeToolRun = executeToolRun;
const crypto_1 = __importDefault(require('crypto'));
const ipc_client_1 = require('./ipc-client');
const getToolMeta = data => {
  const result = data?.result ?? null;
  const meta = result?._meta && typeof result._meta === 'object' ? result._meta : null;
  return meta ?? {};
};
async function executeTool(params) {
  const reason =
    params.request.params.arguments?.x_aglit_ai_tool_reason ??
    params.request.params.arguments?.x_aglit_ai_tool_reason;
  if (typeof reason !== 'string' || reason.trim().length === 0) {
    throw new Error('x_aglit_ai_tool_reason is required to execute tools');
  }
  const versionPath = params.agentVersion ? `/${encodeURIComponent(params.agentVersion)}` : '';
  const result = await (0, ipc_client_1.callLocalSdkIpc)(
    {
      method: 'POST',
      path: `/agents/${encodeURIComponent(params.agentId)}${versionPath}/tools/execute`,
      body: params.request,
      headers: params.headers,
    },
    { timeoutMs: params.timeoutMs }
  );
  const response = new Response(JSON.stringify(result ?? null), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  return { data: result ?? null, response };
}
/**
 * A promise-like wrapper for tool executions that have a well-defined completion signal.
 *
 * - `await run` waits for completion when supported; otherwise resolves to the initial response.
 * - `run.start` is the initial tool execution response.
 * - `run.wait()` explicitly waits for completion.
 */
class ToolRun {
  constructor(start, waiter) {
    this.start = start;
    this.waiter = waiter;
  }
  wait() {
    return this.waiter();
  }
  then(onfulfilled, onrejected) {
    return this.wait().then(onfulfilled, onrejected);
  }
}
exports.ToolRun = ToolRun;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitForBrowserDownload(params) {
  const deadline = Date.now() + Math.max(1000, params.timeoutMs);
  while (Date.now() < deadline) {
    const progress = await executeTool({
      agentId: params.agentId,
      agentVersion: params.agentVersion,
      headers: params.headers,
      timeoutMs: Math.max(10000, params.timeoutMs),
      request: {
        jsonrpc: '2.0',
        id: crypto_1.default.randomUUID(),
        params: {
          name: 'p1_browser',
          arguments: {
            x_aglit_ai_tool_reason: 'SDK: Wait for browser download',
            action: 'check_download_progress',
            streamId: params.streamId,
          },
        },
        _meta: params.requestMeta,
      },
    });
    const meta = getToolMeta(progress.data);
    const status = typeof meta.status === 'string' ? meta.status : '';
    if (status === 'completed') {
      const filePath = typeof meta.filePath === 'string' ? meta.filePath : '';
      if (!filePath) {
        throw new Error('Download completed but filePath missing.');
      }
      return { filePath, final: progress.data };
    }
    if (status === 'error' || status === 'failed') {
      throw new Error(`Download failed (status=${status || 'unknown'}).`);
    }
    await sleep(Math.max(250, params.pollIntervalMs));
  }
  throw new Error(`Timed out waiting for download to complete after ${params.timeoutMs}ms.`);
}
/**
 * Execute a tool and return a promise-like `ToolRun`.
 *
 * Currently supports completion waiting for:
 * - `p1_browser` `download_file` via polling `check_download_progress`
 */
async function executeToolRun(params, waitOptions) {
  const start = await executeTool(params);
  const waiter = async () => {
    const toolName = params.request?.params?.name;
    const args = params.request?.params?.arguments ?? {};
    const action = typeof args.action === 'string' ? args.action : '';
    if (toolName === 'p1_browser' && action === 'download_file') {
      const meta = getToolMeta(start.data);
      const streamId = typeof meta.streamId === 'string' ? meta.streamId : '';
      if (!streamId) {
        // If no streamId, we can't poll; fall back to returning the initial response.
        return start.data;
      }
      const timeoutMs = waitOptions?.timeoutMs ?? params.timeoutMs ?? 2147483647;
      const pollIntervalMs = waitOptions?.pollIntervalMs ?? 1000;
      const { filePath, final } = await waitForBrowserDownload({
        agentId: params.agentId,
        agentVersion: params.agentVersion,
        headers: params.headers,
        requestMeta: params.request._meta,
        streamId,
        timeoutMs,
        pollIntervalMs,
      });
      return { streamId, filePath, progress: final };
    }
    return start.data;
  };
  return new ToolRun(start, waiter);
}
