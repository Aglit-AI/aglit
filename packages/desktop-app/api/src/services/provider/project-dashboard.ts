import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export const PROJECT_DASHBOARDS_PATH = '.aglit/dashboards.json';
export const explicitDashboardRefresh = Symbol('explicitDashboardRefresh');

export type ProjectDashboardDefinition = Readonly<{
  url: string;
  refreshPrompt: string;
}>;

const MAX_CONFIG_BYTES = 128 * 1024;
const MAX_DASHBOARDS = 32;
const MAX_PROMPT_LENGTH = 8_000;
const UNSAFE_URL_CHAR = /[\\\u0000-\u0020\u007f]/;
const runGit = promisify(execFile);
const objectIdPattern = '(?:[a-f0-9]{40}|[a-f0-9]{64})';
const objectId = new RegExp(`^${objectIdPattern}$`);

async function dashboardGit(projectDirectory: string, ...args: string[]): Promise<string> {
  const env = { ...process.env };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) {
    delete env[name];
  }
  const { stdout } = await runGit('git', ['-C', projectDirectory, '-c', 'protocol.allow=never', ...args], {
    env: { ...env, GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1',
      GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
    maxBuffer: MAX_CONFIG_BYTES,
    timeout: 5_000,
    windowsHide: true,
  });
  return stdout;
}

function httpsUrl(value: string): URL {
  const authority = /^https:\/\/([^/?#]+)/i.exec(value)?.[1];
  if (!authority || UNSAFE_URL_CHAR.test(value)) throw Error('Dashboard URLs must use HTTPS.');
  const url = new URL(value);
  if (authority.includes('@') || url.username || url.password) {
    throw Error('Dashboard URLs cannot contain credentials.');
  }
  return url;
}

function validateTarget(value: string): 'absolute' | 'relative' {
  if (value.length > 2_048 || UNSAFE_URL_CHAR.test(value)) throw Error('Invalid dashboard URL.');
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    httpsUrl(value);
    return 'absolute';
  }
  const path = value.replace(/^\.\//, '').split(/[?#]/, 1)[0];
  if (!path || path.startsWith('/')) throw Error('Dashboard routes must be project-relative.');
  for (const segment of path.split('/')) {
    const decoded = decodeURIComponent(segment);
    if (decoded === '.' || decoded === '..' || /[%/:\\\u0000-\u001f\u007f]/.test(decoded)) {
      throw Error('Invalid dashboard route segment.');
    }
  }
  return 'relative';
}

export function resolveProjectDashboardUrl(target: string, webBase?: string): string {
  if (validateTarget(target) === 'absolute') return httpsUrl(target).href;
  if (!webBase) throw Error('This project has no dashboard web base.');
  const base = httpsUrl(webBase);
  base.search = '';
  base.hash = '';
  if (!base.pathname.endsWith('/')) base.pathname += '/';
  const resolved = new URL(target, base);
  if (resolved.origin !== base.origin || !resolved.pathname.startsWith(base.pathname)) {
    throw Error('Dashboard route is outside the project web base.');
  }
  return resolved.href;
}

type ProjectDashboardConfig = {
  webBase?: string;
  dashboards: ReadonlyMap<string, ProjectDashboardDefinition>;
};

export function parseProjectDashboards(source: string): ProjectDashboardConfig {
  if (Buffer.byteLength(source) > MAX_CONFIG_BYTES) throw Error('Dashboard configuration is too large.');
  const config: unknown = JSON.parse(source);
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw Error('Dashboard configuration must be an object keyed by dashboard ID.');
  }
  const { webBase, ...definitions } = config as Record<string, unknown>;
  if (webBase !== undefined && (typeof webBase !== 'string' || validateTarget(webBase) !== 'absolute')) {
    throw Error('The dashboard web base must be an HTTPS URL.');
  }
  const entries = Object.entries(definitions);
  if (entries.length > MAX_DASHBOARDS) throw Error('Too many project dashboards.');
  const dashboards = new Map(entries.map(([id, definition]) => {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || id.length > 64) throw Error('Invalid dashboard ID.');
    if (!definition || typeof definition !== 'object' || Array.isArray(definition) ||
        Object.keys(definition).length !== 2 || !('url' in definition) || !('refreshPrompt' in definition) ||
        typeof definition.url !== 'string' || typeof definition.refreshPrompt !== 'string' ||
        !definition.refreshPrompt.trim() || definition.refreshPrompt.length > MAX_PROMPT_LENGTH) {
      throw Error('Each dashboard must have only a URL and a nonempty refresh prompt.');
    }
    validateTarget(definition.url);
    return [id, { url: definition.url, refreshPrompt: definition.refreshPrompt }];
  }));
  return { webBase, dashboards };
}

export async function readProjectDashboardsAtHead(projectDirectory: string, expectedRevision?: string): Promise<ProjectDashboardConfig & { revision: string }> {
  const context = (await dashboardGit(projectDirectory, 'rev-parse', '--show-prefix', 'HEAD^{commit}')).split(/\r?\n/);
  const [prefix, revision] = context;
  if (prefix !== '' || !objectId.test(revision ?? '')) throw Error('Dashboard definitions require the project repository root.');
  if (expectedRevision !== undefined && expectedRevision !== revision) {
    throw Error('Dashboard definitions changed. Reload the project before refreshing.');
  }
  const entry = await dashboardGit(projectDirectory, 'ls-tree', '-z', revision, '--', PROJECT_DASHBOARDS_PATH);
  if (!entry) return { revision, dashboards: new Map() };
  const blob = new RegExp(`^100(?:644|755) blob (${objectIdPattern})\\t`).exec(entry)?.[1];
  if (!blob) throw Error('Dashboard configuration must be a regular file.');
  const source = await dashboardGit(projectDirectory, 'cat-file', 'blob', blob);
  return { revision, ...parseProjectDashboards(source) };
}

export async function listProjectDashboardLinks(projectDirectory: string): Promise<{
  revision: string;
  dashboards: { id: string; url: string | null }[];
}> {
  const { revision, dashboards, webBase } = await readProjectDashboardsAtHead(projectDirectory);
  return { revision, dashboards: Array.from(dashboards, ([id, definition]) => ({
    id,
    url: validateTarget(definition.url) === 'relative' && !webBase
      ? null : resolveProjectDashboardUrl(definition.url, webBase),
  })) };
}

export type DashboardRefreshStatus = {
  running: boolean;
  last_success_at: string | null;
  failed: boolean;
};

type DashboardRefreshScope = { ownerId: string; sourceFolderId: string; projectId: string };
export type DashboardRefreshRequest = {
  prompt: string;
  dashboardId: string;
  revision: string;
  readProjectRevision(): Promise<{ revision: string; committedAt: string }>;
};

const refreshes = new Map<string, DashboardRefreshStatus>();
const refreshKey = (scope: DashboardRefreshScope, dashboardId: string) =>
  JSON.stringify([scope.ownerId, scope.projectId, scope.sourceFolderId, dashboardId]);

export function dashboardRefreshStatus(scope: DashboardRefreshScope, dashboardId: string): DashboardRefreshStatus {
  return { ...(refreshes.get(refreshKey(scope, dashboardId)) ?? { running: false, last_success_at: null, failed: false }) };
}

export async function refreshProjectDashboard(
  scope: DashboardRefreshScope,
  projectDirectory: string,
  dashboardId: string,
  expectedRevision: string,
  assertProjectAccess: () => Promise<void>,
  run: (request: DashboardRefreshRequest) => Promise<void>,
): Promise<DashboardRefreshStatus> {
  await assertProjectAccess();
  const key = refreshKey(scope, dashboardId);
  const previous = dashboardRefreshStatus(scope, dashboardId);
  if (previous.running) return previous;
  if (Array.from(refreshes.values()).filter(status => status.running).length >= 4) {
    throw Error('Dashboard refresh is busy. Try again later.');
  }
  if (refreshes.size >= 256 && !refreshes.has(key)) {
    const oldestSettled = Array.from(refreshes.entries()).find(([, status]) => !status.running);
    if (oldestSettled) refreshes.delete(oldestSettled[0]);
  }
  refreshes.delete(key);
  refreshes.set(key, { ...previous, running: true, failed: false });
  let status = previous;
  try {
    const { revision, dashboards } = await readProjectDashboardsAtHead(projectDirectory, expectedRevision);
    const dashboard = dashboards.get(dashboardId);
    if (!dashboard) throw Error('This dashboard is no longer configured. Reload the project.');
    await assertProjectAccess();
    try {
      await run({ prompt: dashboard.refreshPrompt, dashboardId, revision, async readProjectRevision() {
        await assertProjectAccess();
        const committedAt = (await dashboardGit(projectDirectory, 'show', '--no-patch', '--no-show-signature', '--format=%cI', revision, '--')).trim();
        if (!Number.isFinite(Date.parse(committedAt))) throw Error('Dashboard revision metadata is unavailable.');
        await assertProjectAccess();
        return { revision, committedAt };
      } });
    } catch {
      await assertProjectAccess();
      status = { ...previous, failed: true };
      return status;
    }
    await assertProjectAccess();
    status = { running: false, last_success_at: new Date().toISOString(), failed: false };
    return status;
  } finally {
    refreshes.set(key, status);
  }
}
