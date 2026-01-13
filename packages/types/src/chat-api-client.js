'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
exports.buildChatApiUrl = buildChatApiUrl;
exports.requestChatApi = requestChatApi;
const chat_api_types_1 = require('./generated/chat-api-types');
function buildChatApiUrl(options) {
  const { baseUrl, endpoint, params, query, context } = options;
  const path = (0, chat_api_types_1.buildChatApiPath)(endpoint, params, context);
  const url = new URL(path, baseUrl);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue;
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}
async function requestChatApi(options) {
  const { endpoint, method, headers, body } = options;
  const url = buildChatApiUrl(options);
  const requestMethod = method ?? chat_api_types_1.CHAT_API_ENDPOINTS[endpoint]?.method ?? 'GET';
  return fetch(url, {
    method: requestMethod,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(headers ?? {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.credentials ? { credentials: options.credentials } : {}),
  });
}
