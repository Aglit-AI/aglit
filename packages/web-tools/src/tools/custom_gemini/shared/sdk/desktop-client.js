"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createDesktopClient = createDesktopClient;
const http_1 = require("./http");
function createDesktopClient(params) {
    const fetchImpl = params.fetch ?? fetch;
    async function request(method, path, options) {
        const compiledPath = (0, http_1.compilePath)(path, options?.params?.path);
        const url = (0, http_1.buildUrl)({
            baseUrl: params.baseUrl,
            path: compiledPath,
            query: options?.params?.query,
        });
        const headers = {
            ...(params.headers ?? {}),
            ...(options?.headers ?? {}),
        };
        let body;
        if (options && 'body' in options && options.body !== undefined) {
            headers['content-type'] = headers['content-type'] ?? 'application/json';
            body = JSON.stringify(options.body);
        }
        const response = await fetchImpl(url, {
            method: method.toUpperCase(),
            headers,
            body,
            signal: options?.signal,
        });
        const parsed = await (0, http_1.parseResponseBody)(response);
        if (!response.ok) {
            throw new http_1.HttpError({ status: response.status, statusText: response.statusText, url, body: parsed });
        }
        return { data: parsed, response };
    }
    return {
        GET: (path, options) => request('get', path, options),
        POST: (path, options) => request('post', path, options),
        PUT: (path, options) => request('put', path, options),
        PATCH: (path, options) => request('patch', path, options),
        DELETE: (path, options) => request('delete', path, options),
    };
}
