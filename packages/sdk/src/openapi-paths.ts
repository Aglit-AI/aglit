import fs from 'fs';
import path from 'path';

function resolveSchema(relativeName: 'api.openapi.yaml' | 'tools-api.openapi.yaml') {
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
