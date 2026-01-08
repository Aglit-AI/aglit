"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.HttpError = void 0;
exports.parseResponseBody = parseResponseBody;
exports.buildUrl = buildUrl;
exports.compilePath = compilePath;
class HttpError extends Error {
    constructor(params) {
        super(`HTTP ${params.status} ${params.statusText} (${params.url})`);
        this.name = 'HttpError';
        this.status = params.status;
        this.statusText = params.statusText;
        this.url = params.url;
        this.body = params.body;
    }
}
exports.HttpError = HttpError;
async function parseResponseBody(response) {
    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
        const text = await response.text();
        if (!text)
            return null;
        return JSON.parse(text);
    }
    const text = await response.text();
    return text.length ? text : null;
}
function buildUrl(params) {
    const url = new URL(params.path, params.baseUrl);
    if (params.query) {
        for (const [key, value] of Object.entries(params.query)) {
            if (value === undefined || value === null)
                continue;
            if (Array.isArray(value)) {
                for (const item of value) {
                    if (item === undefined || item === null)
                        continue;
                    url.searchParams.append(key, String(item));
                }
                continue;
            }
            url.searchParams.set(key, String(value));
        }
    }
    return url.toString();
}
function compilePath(pathTemplate, pathParams) {
    if (!pathParams)
        return pathTemplate;
    return pathTemplate.replace(/\{([^}]+)\}/g, (match, name) => {
        if (!(name in pathParams))
            return match;
        return encodeURIComponent(String(pathParams[name]));
    });
}
