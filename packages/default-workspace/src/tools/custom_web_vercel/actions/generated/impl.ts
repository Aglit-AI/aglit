import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

type VercelAction =
  | 'new_project'
  | 'view_projects'
  | 'view_project'
  | 'view_deployments'
  | 'view_domains'
  | 'deploy'
  | 'open_link'
  | 'verify_deployment';

const VERCEL_BASE_URL = 'https://vercel.com';
const VERCEL_DASHBOARD_URL = `${VERCEL_BASE_URL}/dashboard`;
const DEFAULT_DEPLOY_TIMEOUT_MS = 10 * 60_000;
const ANSI_ESCAPE_REGEX =
  /[\u001B\u009B][[\]()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g;
const DEPLOYMENT_URL_REGEX = /https:\/\/[^\s)\]'"<>]+/gi;

type CommandResult = {
  success: boolean;
  stdout: string;
  stderr: string;
  exitCode: number;
  command: string;
};

type VercelCliCredentials = {
  token?: string;
  source?: string;
  authPath?: string;
};

const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const toFiniteNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
};

const toBoolean = (value: unknown): boolean | undefined => {
  if (typeof value === 'boolean') return value;
  return undefined;
};

const toTimeoutMs = (value: unknown, fallback: number): number => {
  const parsed = toFiniteNumber(value);
  if (parsed === undefined) return fallback;
  return Math.max(30_000, Math.min(20 * 60_000, Math.floor(parsed)));
};

const toTabId = (value: unknown): string | number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  const text = toNonEmptyString(value);
  if (!text) return undefined;
  return /^\d+$/.test(text) ? Number(text) : undefined;
};

const parsePayload = (result: any): any =>
  result?.returnValue ?? result?.structuredResponse?.result ?? result?.result ?? result;

const stripAnsi = (value: string): string => value.replace(ANSI_ESCAPE_REGEX, '');

const truncateText = (value: string, maxLength = 8_000): string => {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, 1_000)}\n...[truncated]...\n${value.slice(-maxLength + 1_020)}`;
};

const redactSensitiveText = (value: string, extraTokens: string[] = []): string => {
  let redacted = value;
  for (const token of [
    toNonEmptyString(process.env.VERCEL_TOKEN),
    toNonEmptyString(process.env.AGLIT_VERCEL_TOKEN),
    ...extraTokens.map(token => toNonEmptyString(token)),
  ]) {
    if (token) {
      redacted = redacted.split(token).join('[REDACTED_VERCEL_TOKEN]');
    }
  }
  return redacted;
};

const deriveHomeFromUserDataPath = (value: unknown): string | undefined => {
  const userDataPath = toNonEmptyString(value);
  if (!userDataPath) return undefined;

  const macMarker = `${path.sep}Library${path.sep}Application Support${path.sep}`;
  const macIndex = userDataPath.indexOf(macMarker);
  if (macIndex > 0) {
    return userDataPath.slice(0, macIndex);
  }

  const windowsMarker = `${path.sep}AppData${path.sep}Roaming${path.sep}`;
  const windowsIndex = userDataPath.indexOf(windowsMarker);
  if (windowsIndex > 0) {
    return userDataPath.slice(0, windowsIndex);
  }

  const linuxMarker = `${path.sep}.config${path.sep}`;
  const linuxIndex = userDataPath.indexOf(linuxMarker);
  if (linuxIndex > 0) {
    return userDataPath.slice(0, linuxIndex);
  }

  return undefined;
};

const getUserHomeCandidates = (env: NodeJS.ProcessEnv = process.env): string[] => {
  const candidates: string[] = [];
  const add = (value: string | undefined) => {
    if (value && !candidates.includes(value)) candidates.push(value);
  };

  add(toNonEmptyString(env.AGLIT_CLI_HOME));
  add(toNonEmptyString(env.HOME));
  add(toNonEmptyString(env.USERPROFILE));
  add(deriveHomeFromUserDataPath(env.AGLIT_USER_DATA_PATH));
  try {
    add(toNonEmptyString(os.userInfo().homedir));
  } catch {
    // Ignore unavailable OS user lookups in sandboxed packaged runtimes.
  }
  add(toNonEmptyString(os.homedir()));

  return candidates;
};

const resolveUserHome = (env: NodeJS.ProcessEnv = process.env): string | undefined => {
  return getUserHomeCandidates(env)[0];
};

export const buildVercelCliEnvironment = (
  env: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv => {
  const nextEnv: NodeJS.ProcessEnv = { ...env };
  const home = resolveUserHome(env);
  if (home) {
    nextEnv.HOME = home;
    if (process.platform === 'win32' && !nextEnv.USERPROFILE) {
      nextEnv.USERPROFILE = home;
    }
  }
  return nextEnv;
};

const getVercelAuthPathCandidates = (
  env: NodeJS.ProcessEnv = process.env,
  platform = process.platform
): string[] => {
  const candidates: string[] = [];
  const add = (value: string | undefined) => {
    if (value && !candidates.includes(value)) {
      candidates.push(value);
    }
  };
  const homes = getUserHomeCandidates(env);
  const primaryHome = homes[0];

  if (platform === 'darwin') {
    for (const home of homes) {
      add(path.join(home, 'Library', 'Application Support', 'com.vercel.cli', 'auth.json'));
    }
  } else if (platform === 'win32') {
    const appData = toNonEmptyString(env.APPDATA) ??
      (primaryHome ? path.join(primaryHome, 'AppData', 'Roaming') : undefined);
    add(appData ? path.join(appData, 'com.vercel.cli', 'auth.json') : undefined);
  }
  add(toNonEmptyString(env.XDG_DATA_HOME)
    ? path.join(env.XDG_DATA_HOME!, 'com.vercel.cli', 'auth.json')
    : undefined);
  for (const home of homes) {
    add(path.join(home, '.local', 'share', 'com.vercel.cli', 'auth.json'));
  }
  add(toNonEmptyString(env.XDG_CONFIG_HOME)
    ? path.join(env.XDG_CONFIG_HOME!, 'com.vercel.cli', 'auth.json')
    : undefined);
  for (const home of homes) {
    add(path.join(home, '.config', 'com.vercel.cli', 'auth.json'));
  }

  return candidates;
};

export const resolveVercelCliCredentials = (
  env: NodeJS.ProcessEnv = process.env,
  platform = process.platform
): VercelCliCredentials => {
  const envToken = toNonEmptyString(env.VERCEL_TOKEN) ?? toNonEmptyString(env.AGLIT_VERCEL_TOKEN);
  if (envToken) {
    return { token: envToken, source: env.VERCEL_TOKEN ? 'VERCEL_TOKEN' : 'AGLIT_VERCEL_TOKEN' };
  }

  for (const authPath of getVercelAuthPathCandidates(env, platform)) {
    try {
      if (!fs.existsSync(authPath)) continue;
      const payload = JSON.parse(fs.readFileSync(authPath, 'utf8')) as { token?: unknown };
      const token = toNonEmptyString(payload.token);
      if (token) {
        return { token, source: 'vercel_cli_auth_file', authPath };
      }
    } catch {
      continue;
    }
  }

  return {};
};

export const parseVercelDeploymentUrl = (stdout: string, stderr = ''): string | undefined => {
  const combined = stripAnsi(`${stdout}\n${stderr}`);
  const urls = Array.from(combined.matchAll(DEPLOYMENT_URL_REGEX))
    .map(match => match[0].replace(/[.,;:]+$/g, ''))
    .filter(value => {
      try {
        const parsed = new URL(value);
        return parsed.protocol === 'https:';
      } catch {
        return false;
      }
    });

  const deploymentUrls = urls.filter(value => {
    try {
      const host = new URL(value).hostname.toLowerCase();
      return host === 'vercel.app' || host.endsWith('.vercel.app');
    } catch {
      return false;
    }
  });

  return deploymentUrls[deploymentUrls.length - 1] || undefined;
};

const resolveProjectPath = (value: unknown): string | undefined => {
  const raw = toNonEmptyString(value);
  if (!raw) return undefined;
  return path.resolve(raw);
};

const resolveVercelExecutable = (): string => {
  const explicit = toNonEmptyString(process.env.AGLIT_VERCEL_CLI);
  if (explicit) return explicit;

  const currentFile = fileURLToPath(import.meta.url);
  const bundledShim = path.resolve(path.dirname(currentFile), '../../../bin/vercel');
  if (process.platform !== 'win32' && fs.existsSync(bundledShim)) {
    return bundledShim;
  }

  return 'vercel';
};

const normalizeVercelProjectName = (value: string | undefined): string | undefined => {
  const raw = toNonEmptyString(value);
  if (!raw) return undefined;
  const normalized = raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 80)
    .replace(/[._-]+$/g, '');
  return normalized || undefined;
};

const resolveDeployProjectName = (
  input: Record<string, unknown>,
  projectPath: string
): string | undefined =>
  normalizeVercelProjectName(toNonEmptyString(input.projectName) ?? toNonEmptyString(input.name)) ??
  normalizeVercelProjectName(path.basename(projectPath));

export const buildVercelDeployArgs = (
  input: Record<string, unknown>,
  projectPath: string,
  token = toNonEmptyString(process.env.VERCEL_TOKEN ?? process.env.AGLIT_VERCEL_TOKEN)
): string[] => {
  const args = ['deploy', projectPath, '--yes'];
  const projectName = resolveDeployProjectName(input, projectPath);
  if (projectName) {
    args.push('--name', projectName);
  }
  const expectedText = toNonEmptyString(input.expectedText);
  const explicitProd = toBoolean(input.prod);
  if (explicitProd === true || (explicitProd !== false && expectedText)) {
    args.push('--prod');
  }
  const team = normalizeSlug(toNonEmptyString(input.team));
  if (team) {
    args.push('--scope', team);
  }
  if (token) {
    args.push('--token', token);
  }
  return args;
};

const runCommand = async (
  executable: string,
  args: string[],
  options: { cwd: string; timeoutMs: number; env?: NodeJS.ProcessEnv; sensitiveTokens?: string[] }
): Promise<CommandResult> => {
  const command = [executable, ...args].join(' ');

  return await new Promise(resolve => {
    const child = spawn(executable, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let finished = false;
    let timeout: NodeJS.Timeout | null = null;

    const finalize = (result: CommandResult) => {
      if (finished) return;
      finished = true;
      if (timeout) clearTimeout(timeout);
          resolve({
            ...result,
            command: redactSensitiveText(result.command, options.sensitiveTokens),
            stdout: redactSensitiveText(result.stdout.trim(), options.sensitiveTokens),
            stderr: redactSensitiveText(result.stderr.trim(), options.sensitiveTokens),
          });
    };

    child.stdout?.on('data', chunk => {
      stdout += chunk.toString();
    });

    child.stderr?.on('data', chunk => {
      stderr += chunk.toString();
    });

    child.on('error', error => {
      finalize({
        success: false,
        stdout,
        stderr: `${stderr}${stderr ? '\n' : ''}${error.message}`,
        exitCode: -1,
        command,
      });
    });

    child.on('close', code => {
      const exitCode = typeof code === 'number' ? code : -1;
      finalize({
        success: exitCode === 0,
        stdout,
        stderr,
        exitCode,
        command,
      });
    });

    timeout = setTimeout(() => {
      child.kill('SIGTERM');
      finalize({
        success: false,
        stdout,
        stderr: `${stderr.trim()}${stderr.trim() ? '\n' : ''}Command timed out after ${options.timeoutMs}ms`,
        exitCode: -1,
        command,
      });
    }, options.timeoutMs);
  });
};

const browserCall = async (
  action: string,
  args: Record<string, unknown>,
  reason: string,
  timeoutMs = 40_000
): Promise<any> => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action, ...args },
    reason,
    timeoutMs,
    hiddenFromConversation: true,
  });
  return unwrapToolResult(response) || {};
};

const normalizeAbsoluteHttpsUrl = (value: string | undefined, fallback: string): string => {
  if (!value) return fallback;
  try {
    const parsed = new URL(value);
    if (!/^https?:$/i.test(parsed.protocol)) return fallback;
    return parsed.toString();
  } catch {
    return fallback;
  }
};

const normalizeSlug = (value: string | undefined): string | undefined => {
  const raw = toNonEmptyString(value);
  if (!raw) return undefined;
  return raw.replace(/^\/+|\/+$/g, '');
};

const buildProjectBasePath = (team?: string, projectName?: string): string => {
  const safeTeam = normalizeSlug(team);
  const safeProject = normalizeSlug(projectName);

  if (safeTeam && safeProject) {
    return `${VERCEL_BASE_URL}/${encodeURIComponent(safeTeam)}/${encodeURIComponent(safeProject)}`;
  }

  if (safeProject) {
    return `${VERCEL_DASHBOARD_URL}?project=${encodeURIComponent(safeProject)}`;
  }

  if (safeTeam) {
    return `${VERCEL_BASE_URL}/${encodeURIComponent(safeTeam)}`;
  }

  return VERCEL_DASHBOARD_URL;
};

const resolveVercelUrl = (action: VercelAction, input: Record<string, unknown>) => {
  const team = normalizeSlug(toNonEmptyString(input.team));
  const projectName = normalizeSlug(toNonEmptyString(input.projectName));
  const projectPath = toNonEmptyString(input.projectPath);
  const prod = toBoolean(input.prod) === true;
  const url = normalizeAbsoluteHttpsUrl(toNonEmptyString(input.url), VERCEL_DASHBOARD_URL);
  const expectedText = toNonEmptyString(input.expectedText);

  if (action === 'new_project') {
    const params = new URLSearchParams();
    if (team) {
      params.set('teamSlug', team);
    }
    const targetUrl = `${VERCEL_BASE_URL}/new${params.toString() ? `?${params.toString()}` : ''}`;
    return {
      url: targetUrl,
      extras: { ...(team ? { team } : {}) },
      needsUserAction: true,
      reason: 'complete_new_project_setup',
    };
  }

  if (action === 'view_projects') {
    return {
      url: buildProjectBasePath(team),
      extras: { ...(team ? { team } : {}) },
    };
  }

  if (action === 'view_project') {
    return {
      url: buildProjectBasePath(team, projectName),
      extras: {
        ...(team ? { team } : {}),
        ...(projectName ? { projectName } : {}),
      },
    };
  }

  if (action === 'view_deployments') {
    const projectBase = buildProjectBasePath(team, projectName);
    const targetUrl = projectName && team ? `${projectBase}/deployments` : `${projectBase}`;
    return {
      url: targetUrl,
      extras: {
        ...(team ? { team } : {}),
        ...(projectName ? { projectName } : {}),
      },
    };
  }

  if (action === 'view_domains') {
    const projectBase = buildProjectBasePath(team, projectName);
    const targetUrl =
      projectName && team ? `${projectBase}/settings/domains` : `${VERCEL_BASE_URL}/domains`;
    return {
      url: targetUrl,
      extras: {
        ...(team ? { team } : {}),
        ...(projectName ? { projectName } : {}),
      },
    };
  }

  if (action === 'deploy') {
    const params = new URLSearchParams();
    if (team) {
      params.set('teamSlug', team);
    }
    const targetUrl = `${VERCEL_BASE_URL}/new${params.toString() ? `?${params.toString()}` : ''}`;
    return {
      url: targetUrl,
      extras: {
        ...(team ? { team } : {}),
        ...(projectName ? { projectName } : {}),
        ...(projectPath ? { projectPath } : {}),
        ...(prod ? { prod: true } : {}),
      },
      needsUserAction: true,
      reason: 'complete_deploy_flow',
    };
  }

  if (action === 'open_link') {
    return {
      url,
      extras: { url },
    };
  }

  return {
    url,
    extras: {
      url,
      ...(expectedText ? { expectedText } : {}),
    },
  };
};

const navigateToTab = async (
  context: GeneratedActionContext,
  url: string
): Promise<{
  tabId: string;
  url?: string;
  title?: string;
  capturePath?: string;
  screenshotPath?: string;
}> => {
  const navResult = await browserCall(
    'navigate',
    {
      openInNewTab: true,
      ...(toNonEmptyString(context.input.browserType)
        ? { browserType: toNonEmptyString(context.input.browserType) }
        : {}),
      ...(toFiniteNumber(context.input.displayNumber) !== undefined
        ? { displayNumber: toFiniteNumber(context.input.displayNumber) }
        : {}),
      openInBackground: true,
      background: true,
      active: false,
      url,
    },
    `${context.toolId}:${context.action}:navigate`,
    45_000
  );

  const resolvedTabId = toTabId(navResult?.tabId);
  if (resolvedTabId === undefined) {
    throw new Error('Vercel tool could not resolve a browser tabId.');
  }

  return {
    tabId: String(resolvedTabId),
    url: toNonEmptyString(navResult?.url),
    title: toNonEmptyString(navResult?.title),
    capturePath: toNonEmptyString(navResult?.capturePath),
    screenshotPath: toNonEmptyString(navResult?.screenshotPath),
  };
};

const readPageInfo = async (
  tabId: string
): Promise<{ url?: string; title?: string; body?: string }> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => ({
        url: String(location.href || ''),
        title: String(document.title || ''),
        body: String(document.body?.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 12000)
      }))()`,
      timeout: 5_000,
    },
    'custom_web_vercel:read_page_info',
    7_000
  ).catch(() => ({}));

  const payload = parsePayload(response) || {};
  return {
    url: toNonEmptyString(payload?.url),
    title: toNonEmptyString(payload?.title),
    body: toNonEmptyString(payload?.body),
  };
};

const detectDeploymentRuntimeError = (
  pageInfo: { title?: string; body?: string },
  deployOutput: string
): string | undefined => {
  const source = `${pageInfo.title ?? ''}\n${pageInfo.body ?? ''}`.toLowerCase();
  if (/\b(application error|server-side exception|internal server error|runtime error)\b/.test(source)) {
    return 'deployment_runtime_error';
  }
  if (/\b(500|502|503|504)\b/.test(source) && /\b(error|failed|exception)\b/.test(source)) {
    return 'deployment_runtime_error';
  }
  if (/\b(referenceerror|typeerror|syntaxerror|module not found)\b/.test(source)) {
    return 'deployment_runtime_error';
  }

  const deploySource = deployOutput.toLowerCase();
  if (/\berror\b/.test(deploySource) && !/\bready in\b/.test(deploySource)) {
    return 'deployment_cli_error';
  }

  return undefined;
};

const extractProjectList = async (tabId: string): Promise<Array<Record<string, unknown>>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
        const seen = new Set();
        const projects = [];
        const links = Array.from(document.querySelectorAll('a[href]'));

        for (const link of links) {
          if (projects.length >= 12) break;
          const href = String(link.href || '');
          if (!href) continue;
          if (!/vercel\.com\//i.test(href)) continue;
          if (!/(\/[^/]+\/?$)|(\/[^/]+\/[^/]+\/?$)/.test(new URL(href).pathname)) continue;

          const key = href.split('#')[0];
          if (seen.has(key)) continue;

          const title = normalize(link.textContent || link.getAttribute('aria-label') || '');
          if (!title || title.length < 2) continue;

          seen.add(key);
          projects.push({ title, url: key });
        }

        return projects;
      })()`,
      timeout: 8_000,
    },
    'custom_web_vercel:extract_project_list',
    10_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload : [];
};

const extractDeploymentList = async (tabId: string): Promise<Array<Record<string, unknown>>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
        const rows = [];
        const candidates = Array.from(document.querySelectorAll('tr, [role="row"], li, article'));

        for (const row of candidates) {
          if (rows.length >= 10) break;
          const text = normalize(row.textContent || '');
          if (!text) continue;
          if (!/(deployment|build|ready|queued|error|failed|preview|production)/i.test(text)) continue;
          rows.push({ summary: text.slice(0, 240) });
        }

        return rows;
      })()`,
      timeout: 8_000,
    },
    'custom_web_vercel:extract_deployments',
    10_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload : [];
};

const extractDomains = async (tabId: string): Promise<Array<string>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
        const domainLike = /\b([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}\b/i;
        const values = new Set();

        const candidates = Array.from(document.querySelectorAll('a, span, div, p, td, li'));
        for (const node of candidates) {
          const text = normalize(node.textContent || '');
          if (!text) continue;
          const match = text.match(domainLike);
          if (!match?.[0]) continue;
          values.add(match[0].toLowerCase());
          if (values.size >= 20) break;
        }

        return Array.from(values);
      })()`,
      timeout: 8_000,
    },
    'custom_web_vercel:extract_domains',
    10_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload.filter(value => typeof value === 'string') : [];
};

const verifyDeploymentPage = async (
  tabId: string,
  expectedText: string | undefined
): Promise<{ verified: boolean; matchedText?: string }> => {
  if (!expectedText) {
    return { verified: true };
  }

  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
        const title = normalize(document.title || '');
        const body = normalize(document.body?.innerText || '').slice(0, 12000);
        return { title, body };
      })()`,
      timeout: 8_000,
    },
    'custom_web_vercel:verify_deployment',
    10_000
  ).catch(() => ({}));

  const payload = parsePayload(response) || {};
  const title = toNonEmptyString(payload?.title) || '';
  const body = toNonEmptyString(payload?.body) || '';
  const needle = expectedText.toLowerCase();
  const source = `${title}\n${body}`.toLowerCase();
  const verified = source.includes(needle);

  return {
    verified,
    ...(verified ? { matchedText: expectedText } : {}),
  };
};

const verifyPublicDeploymentUrl = async (
  url: string,
  expectedText: string | undefined
): Promise<{
  publicVerified: boolean;
  publicHttpStatus?: number;
  publicVerificationError?: string;
}> => {
  if (!expectedText) {
    return { publicVerified: true };
  }

  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8',
        'User-Agent': 'Aglit-Vercel-Canary/1.0',
      },
    });
    const body = await response.text();
    const publicVerified =
      response.ok && body.toLowerCase().includes(expectedText.toLowerCase());

    return {
      publicVerified,
      publicHttpStatus: response.status,
      ...(publicVerified
        ? {}
        : {
            publicVerificationError: response.ok
              ? 'Public deployment did not contain the expected text'
              : `Public deployment returned HTTP ${response.status}`,
          }),
    };
  } catch (error) {
    return {
      publicVerified: false,
      publicVerificationError: error instanceof Error ? error.message : String(error),
    };
  }
};

const runCliDeployAction = async (
  context: GeneratedActionContext,
  projectPath: string,
  waitMs: number
): Promise<GeneratedActionResult> => {
  if (!fs.existsSync(projectPath) || !fs.statSync(projectPath).isDirectory()) {
    return {
      success: false,
      action: 'deploy',
      projectPath,
      error: `projectPath must be an existing directory: ${projectPath}`,
      response: 'Vercel deploy requires projectPath to point to an existing local directory.',
    };
  }

  const executable = resolveVercelExecutable();
  const cliEnv = buildVercelCliEnvironment();
  const credentials = resolveVercelCliCredentials(cliEnv);
  const args = buildVercelDeployArgs(context.input, projectPath, credentials.token);
  const deployResult = await runCommand(executable, args, {
    cwd: projectPath,
    timeoutMs: toTimeoutMs(context.input.deployTimeoutMs, DEFAULT_DEPLOY_TIMEOUT_MS),
    env: cliEnv,
    sensitiveTokens: credentials.token ? [credentials.token] : [],
  });
  const deployOutput = truncateText(
    [deployResult.stdout, deployResult.stderr].filter(Boolean).join('\n')
  );
  const deployUrl = parseVercelDeploymentUrl(deployResult.stdout, deployResult.stderr);

  if (!deployResult.success || !deployUrl) {
    const fallback = resolveVercelUrl('deploy', context.input);
    const nav = await navigateToTab(context, fallback.url).catch(() => undefined);
    return {
      success: false,
      action: 'deploy',
      ...fallback.extras,
      projectPath,
      appId: 'vercel',
      exitCode: deployResult.exitCode,
      deployOutput,
      needsUserAction: true,
      reason: !deployResult.success ? 'vercel_cli_deploy_failed' : 'deployment_url_not_found',
      browserFallbackHint:
        'Continue in the returned Vercel browser tab or authenticate the Vercel CLI, then retry action="deploy" with the same projectPath.',
      error:
        deployResult.stderr ||
        deployResult.stdout ||
        'Vercel CLI completed without a deployment URL.',
      ...(nav?.tabId ? { tabId: nav.tabId } : {}),
      ...(nav?.url ? { url: nav.url } : { url: fallback.url }),
      ...(nav?.title ? { title: nav.title } : {}),
      ...(nav?.capturePath ? { capturePath: nav.capturePath } : {}),
      ...(nav?.screenshotPath ? { screenshotPath: nav.screenshotPath } : {}),
      data: {
        command: deployResult.command,
        deployMechanism: 'vercel_cli',
      },
    };
  }

  const nav = await navigateToTab(context, deployUrl);
  if (waitMs > 0) {
    await sleep(waitMs);
  }

  const pageInfo = await readPageInfo(nav.tabId);
  const expectedText = toNonEmptyString(context.input.expectedText);
  const verification = expectedText
    ? await verifyDeploymentPage(nav.tabId, expectedText)
    : { verified: true };
  const publicVerification = await verifyPublicDeploymentUrl(deployUrl, expectedText);
  const verificationFailed = expectedText && verification.verified === false;
  const publicVerificationFailed = expectedText && publicVerification.publicVerified === false;
  const runtimeErrorReason = detectDeploymentRuntimeError(pageInfo, deployOutput);
  const deploymentFailed = Boolean(
    verificationFailed || publicVerificationFailed || runtimeErrorReason
  );

  return {
    success: !deploymentFailed,
    action: 'deploy',
    ...resolveVercelUrl('deploy', context.input).extras,
    projectPath,
    url: pageInfo.url ?? nav.url ?? deployUrl,
    title: pageInfo.title ?? nav.title,
    tabId: nav.tabId,
    appId: 'vercel',
    deployUrl,
    exitCode: deployResult.exitCode,
    deployOutput,
    ...(nav.capturePath ? { capturePath: nav.capturePath } : {}),
    ...(nav.screenshotPath ? { screenshotPath: nav.screenshotPath } : {}),
    data: {
      command: deployResult.command,
      deployMechanism: 'vercel_cli',
      ...(credentials.source ? { credentialSource: credentials.source } : {}),
      ...publicVerification,
    },
    ...(verificationFailed
      ? {
          reason: 'deployment_verification_failed',
          error:
            'Deployment completed, but the public URL did not contain the expected text. The deployment may be protected by Vercel Authentication or serving stale content.',
          needsUserAction: true,
        }
      : {}),
    ...(publicVerificationFailed
      ? {
          reason: 'deployment_public_verification_failed',
          error:
            publicVerification.publicVerificationError ??
            'Deployment completed, but the unauthenticated public URL did not contain the expected text.',
          needsUserAction: true,
        }
      : {}),
    ...(runtimeErrorReason
      ? {
          reason: runtimeErrorReason,
          error:
            'Deployment completed, but the public URL rendered a runtime error page. Inspect the deployment logs, patch the app, redeploy, and verify the public URL again.',
          needsUserAction: true,
        }
      : {}),
    ...verification,
  };
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action as VercelAction;
  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs =
    waitMsRaw === undefined ? 700 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));

  if (action === 'deploy') {
    const projectPath = resolveProjectPath(context.input.projectPath);
    if (projectPath) {
      return await runCliDeployAction(context, projectPath, waitMs);
    }
  }

  const resolved = resolveVercelUrl(action, context.input);
  const nav = await navigateToTab(context, resolved.url);

  if (waitMs > 0) {
    await sleep(waitMs);
  }

  const pageInfo = await readPageInfo(nav.tabId);
  const expectedText = toNonEmptyString(context.input.expectedText);
  const data: Record<string, unknown> = {};

  if (action === 'view_projects' || action === 'view_project' || action === 'new_project') {
    data.projects = await extractProjectList(nav.tabId);
  }
  if (action === 'view_deployments' || action === 'deploy') {
    data.deployments = await extractDeploymentList(nav.tabId);
  }
  if (action === 'view_domains') {
    data.domains = await extractDomains(nav.tabId);
  }

  let verification: { verified: boolean; matchedText?: string } | undefined;
  if (action === 'verify_deployment') {
    verification = await verifyDeploymentPage(nav.tabId, expectedText);
    if (expectedText) {
      data.publicVerification = await verifyPublicDeploymentUrl(
        pageInfo.url ?? nav.url ?? resolved.url,
        expectedText
      );
    }
  }

  const verificationFailed = verification?.verified === false;
  const publicVerificationFailed =
    expectedText &&
    typeof data.publicVerification === 'object' &&
    data.publicVerification !== null &&
    (data.publicVerification as { publicVerified?: boolean }).publicVerified === false;

  return {
    success: !verificationFailed && !publicVerificationFailed,
    action,
    ...resolved.extras,
    url: pageInfo.url ?? nav.url ?? resolved.url,
    title: pageInfo.title ?? nav.title,
    tabId: nav.tabId,
    appId: 'vercel',
    ...(nav.capturePath ? { capturePath: nav.capturePath } : {}),
    ...(nav.screenshotPath ? { screenshotPath: nav.screenshotPath } : {}),
    ...(Object.keys(data).length > 0 ? { data } : {}),
    ...(resolved.needsUserAction ? { needsUserAction: true } : {}),
    ...(resolved.reason ? { reason: resolved.reason } : {}),
    ...(verificationFailed
      ? {
          reason: 'deployment_verification_failed',
          error:
            'The deployment page did not contain the expected text. It may be protected by Vercel Authentication or serving different content.',
        }
      : {}),
    ...(publicVerificationFailed
      ? {
          reason: 'deployment_public_verification_failed',
          error:
            (data.publicVerification as { publicVerificationError?: string })
              .publicVerificationError ??
            'The deployment page did not expose the expected text to an unauthenticated public request.',
        }
      : {}),
    ...(verification ? verification : {}),
  };
};
