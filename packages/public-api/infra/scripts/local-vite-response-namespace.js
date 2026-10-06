'use strict';

const REMOTE_VITE_NAMESPACE = '/remote-access';
const VITE_ROOT_PATH_PATTERN =
  /(["'`])\/(?!remote-access\/)(@vite(?:\/|\b)|@react-refresh\b|@vite-plugin-checker-runtime\b|@fs\/|@id\/|src\/|shared\/|node_modules\/|api\/src\/|\.cache\/vite\/desktop\/deps\/)/g;

function namespaceDesktopViteResponse(body) {
  if (typeof body !== 'string' || body.length === 0) {
    return body;
  }
  return body.replace(
    VITE_ROOT_PATH_PATTERN,
    (_match, prefix, vitePath) => `${prefix}${REMOTE_VITE_NAMESPACE}/${vitePath}`
  );
}

module.exports = { namespaceDesktopViteResponse };
