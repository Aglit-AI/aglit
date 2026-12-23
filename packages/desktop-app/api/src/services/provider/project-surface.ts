import { open } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProjectSurface } from '@aglit-ai/types';

export const PROJECT_SURFACE_PATH = '.aglit/surface.json';

const MAX_CONFIG_BYTES = 8 * 1024;
const MAX_TITLE_LENGTH = 80;
const MAX_URL_LENGTH = 2_048;
// A synced project can sit on a network mount that stopped answering. Opening the chat must not wait for it.
const READ_TIMEOUT_MS = 500;

export function parseProjectSurface(source: string): ProjectSurface {
  const config: unknown = JSON.parse(source);
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw Error('must be a JSON object');
  const { title, url, ...unknown } = config as Record<string, unknown>;
  const extra = Object.keys(unknown);
  if (extra.length) throw Error(`has unknown fields: ${extra.join(', ')}`);
  if (typeof title !== 'string' || !title.trim() || title.length > MAX_TITLE_LENGTH || /[\u0000-\u001f\u007f]/.test(title)) {
    throw Error(`needs a title of at most ${MAX_TITLE_LENGTH} characters`);
  }
  if (typeof url !== 'string' || url.length > MAX_URL_LENGTH || !URL.canParse(url)) throw Error('needs a url');
  const target = new URL(url);
  if (target.protocol !== 'https:' || target.username || target.password) {
    throw Error('needs an https url without credentials');
  }
  return { title: title.trim(), url: target.href };
}

async function readSurface(projectDirectory: string): Promise<ProjectSurface | null> {
  const file = await open(join(projectDirectory, PROJECT_SURFACE_PATH), 'r').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  });
  if (!file) return null;
  try {
    const buffer = Buffer.alloc(MAX_CONFIG_BYTES + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead > MAX_CONFIG_BYTES) throw Error('is too large');
    return parseProjectSurface(buffer.toString('utf8', 0, bytesRead));
  } finally {
    await file.close();
  }
}

/** The page a project asks the Console to show beside the live device, or null when it has none. */
export async function readProjectSurface(projectDirectory: string): Promise<ProjectSurface | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      readSurface(projectDirectory),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error(`did not answer within ${READ_TIMEOUT_MS} ms`)), READ_TIMEOUT_MS);
      }),
    ]);
  } catch (error) {
    console.warn(`[project-surface] ${join(projectDirectory, PROJECT_SURFACE_PATH)} ${error instanceof Error ? error.message : String(error)}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}
