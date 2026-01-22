'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
exports.executeTool = executeTool;
const ipc_client_1 = require('./ipc-client');
async function executeTool(params) {
  const reason = params.request.params.arguments?.x_aglit_tool_reason;
  if (typeof reason !== 'string' || reason.trim().length === 0) {
    throw new Error('x_aglit_tool_reason is required to execute tools');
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
