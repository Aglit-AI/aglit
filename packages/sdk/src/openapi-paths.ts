import fs from 'fs';
import path from 'path';

function resolveSchema(relativeName: 'api.openapi.yaml' | 'tools-api.openapi.yaml') {
  // Published SDKs must not rely on a sibling workspace checkout at runtime.
  const bundled = path.join(__dirname, 'schema', relativeName);
  if (fs.existsSync(bundled)) return bundled;
  const pkgPath = `@aglit-ai/types/schema/${relativeName}`;
  try {
    return require.resolve(pkgPath);
  } catch {
    const fallback = path.resolve(__dirname, '..', '..', 'types', 'schema', relativeName);
    if (fs.existsSync(fallback)) {
      return fallback;
    }
    throw new Error(`Cannot resolve ${pkgPath} or fallback ${fallback}`);
  }
}

export const DESKTOP_API_OPENAPI_PATH = resolveSchema('api.openapi.yaml');
export const TOOLS_API_OPENAPI_PATH = resolveSchema('tools-api.openapi.yaml');
