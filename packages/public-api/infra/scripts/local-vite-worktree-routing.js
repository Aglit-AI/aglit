'use strict';
const { matchRemoteBrowserRoute } = require('@aglit-ai/types/generated/runtime-api-types');

function resolveViteCacheSurface(pathname) {
  const match = /^\/\.cache\/vite\/(desktop|app|web)\/deps\//.exec(pathname || '');
  return match ? match[1] : null;
}

// Keep document requests on the worker's authenticated shell. JSON, writes and
// streams retain their original desktop API paths.
function resolveChatDocumentShellPath(rawUrl, headers = {}, method = 'GET') {
  if (!['GET', 'HEAD'].includes(String(method).toUpperCase())) return null;
  if (!String(headers.accept || '').toLowerCase().includes('text/html')) return null;
  const url = new URL(rawUrl || '/', 'http://localhost');
  if (!matchRemoteBrowserRoute(url.pathname)) return null;
  return `${url.pathname}${url.search}`;
}

module.exports = { resolveViteCacheSurface, resolveChatDocumentShellPath };