import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { container } from 'tsyringe';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { EmployeeManagementService } from '../agent/employee-management-service';
import { join } from 'node:path';
import type { ProjectSurface } from '@aglit-ai/types';

export const PROJECT_SURFACE_PATH = '.aglit/surface.json';

const MAX_CONFIG_BYTES = 8 * 1024;
const MAX_TITLE_LENGTH = 80;
const MAX_URL_LENGTH = 2_048;
// A synced project can sit on a network mount that stopped answering. Opening the chat must not wait for it.
const READ_TIMEOUT_MS = 500;

const ENVIRONMENTS = ['dev', 'staging', 'production'] as const;

/** `http://localhost:<port>/…` is a page this computer serves; Aglit carries it to people who can open the computer. */
export function localPagePort(value: string): number | null {
  if (!URL.canParse(value)) return null;
  const target = new URL(value);
  if (target.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(target.hostname) || target.username || target.password) return null;
  const port = Number(target.port);
  return Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : null;
}

function pageUrl(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length > MAX_URL_LENGTH || !URL.canParse(value)) throw Error(`needs a ${field}`);
  const target = new URL(value);
  if (localPagePort(value)) return target.href;
  if (target.protocol !== 'https:' || target.username || target.password) {
    throw Error(`needs an https ${field} without credentials, or http://localhost with a port`);
  }
  return target.href;
}

function refuseUnknown(fields: Record<string, unknown>, where = ''): void {
  const extra = Object.keys(fields);
  if (extra.length) throw Error(`has unknown fields${where}: ${extra.join(', ')}`);
}

/** A project gives one `url`, or its page per environment. */
export function parseProjectSurface(source: string): ProjectSurface {
  const config: unknown = JSON.parse(source);
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw Error('must be a JSON object');
  const { title, url, environments, ...unknown } = config as Record<string, unknown>;
  refuseUnknown(unknown);
  if (typeof title !== 'string' || !title.trim() || title.length > MAX_TITLE_LENGTH || /[\u0000-\u001f\u007f]/.test(title)) {
    throw Error(`needs a title of at most ${MAX_TITLE_LENGTH} characters`);
  }
  if (environments === undefined) return { title: title.trim(), url: pageUrl(url, 'url') };
  if (url !== undefined) throw Error('needs either url or environments, not both');
  if (!environments || typeof environments !== 'object' || Array.isArray(environments)) throw Error('needs environments as an object');
  const { dev, staging, production, ...others } = environments as Record<string, unknown>;
  refuseUnknown(others, ' in environments');
  const given = { dev, staging, production };
  const pages: NonNullable<ProjectSurface['environments']> = {};
  for (const name of ENVIRONMENTS) if (given[name] !== undefined) pages[name] = pageUrl(given[name], `${name} url`);
  const first = pages.dev ?? pages.staging ?? pages.production;
  if (!first) throw Error('needs at least one environment');
  return { title: title.trim(), url: first, environments: pages };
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

/** Stable per computer and folder, so each project's page gets a browser origin of its own. */
export const localPageId = (deviceId: string, projectDirectory: string): string =>
  createHash('sha256').update(`${deviceId}\0${projectDirectory}`).digest('hex').slice(0, 32);

export const surfaceUrls = (surface: ProjectSurface): string[] =>
  surface.environments ? Object.values(surface.environments) : [surface.url];

async function withLocalPage(surface: ProjectSurface, projectDirectory: string): Promise<ProjectSurface> {
  // HTTPS previews can opt into control without proxying their contents.
  const needsRelay = surfaceUrls(surface).some(url => localPagePort(url) !== null);
  const deviceId = getLocalSessionDeviceId();
  const assignment = await container.resolve(EmployeeManagementService).getInstalledEmployeeScope(deviceId)
    .catch((error: unknown) => { if (needsRelay) throw error; return null; });
  if (!assignment && !needsRelay) return surface;
  if (!assignment) throw Error('has a localhost page, but this computer has no installed employee');
  return { ...surface, local: { id: localPageId(deviceId, projectDirectory), deviceId, employeeId: assignment.employeeId } };
}

/** The page a project asks the Console to show beside the live device, or null when it has none. */
export async function readProjectSurface(projectDirectory: string): Promise<ProjectSurface | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      readSurface(projectDirectory).then(surface => surface && withLocalPage(surface, projectDirectory)),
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
