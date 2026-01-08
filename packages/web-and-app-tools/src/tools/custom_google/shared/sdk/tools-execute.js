"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.executeTool = executeTool;
const http_1 = require("./http");
async function executeTool(params) {
    const fetchImpl = params.fetch ?? fetch;
    const reason = params.request.params.arguments?.x_aglit_tool_reason;
    if (typeof reason !== 'string' || reason.trim().length === 0) {
        throw new Error('x_aglit_tool_reason is required to execute tools');
    }
    const url = (0, http_1.buildUrl)({
        baseUrl: params.baseUrl,
        path: `/agents/${encodeURIComponent(params.agentId)}/tools/execute`,
    });
    const response = await fetchImpl(url, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            ...(params.headers ?? {}),
        },
        body: JSON.stringify(params.request),
        signal: params.signal,
    });
    const parsed = await (0, http_1.parseResponseBody)(response);
    if (!response.ok) {
        throw new http_1.HttpError({
            status: response.status,
            statusText: response.statusText,
            url,
            body: parsed,
        });
    }
    return { data: parsed, response };
}
