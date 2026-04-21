import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

type VercelAction =
  | 'google_login_assist'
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
const GOOGLE_ACCOUNT_CHOOSER = 'https://accounts.google.com/AccountChooser';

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

const toTabId = (value: unknown): string | number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  const text = toNonEmptyString(value);
  if (!text) return undefined;
  return /^\d+$/.test(text) ? Number(text) : undefined;
};

const parsePayload = (result: any): any =>
  result?.returnValue ?? result?.structuredResponse?.result ?? result?.result ?? result;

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
  const continueUrl = normalizeAbsoluteHttpsUrl(
    toNonEmptyString(input.continueUrl),
    VERCEL_DASHBOARD_URL
  );
  const url = normalizeAbsoluteHttpsUrl(toNonEmptyString(input.url), VERCEL_DASHBOARD_URL);
  const expectedText = toNonEmptyString(input.expectedText);

  if (action === 'google_login_assist') {
    const chooserUrl = `${GOOGLE_ACCOUNT_CHOOSER}?continue=${encodeURIComponent(continueUrl)}`;
    return {
      url: chooserUrl,
      extras: { continueUrl },
      needsUserAction: true,
      reason: 'complete_google_login',
    };
  }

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

const readPageInfo = async (tabId: string): Promise<{ url?: string; title?: string }> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => ({ url: String(location.href || ''), title: String(document.title || '') }))()`,
      timeout: 5_000,
    },
    'custom_web_vercel:read_page_info',
    7_000
  ).catch(() => ({}));

  const payload = parsePayload(response) || {};
  return {
    url: toNonEmptyString(payload?.url),
    title: toNonEmptyString(payload?.title),
  };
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

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action as VercelAction;
  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs =
    waitMsRaw === undefined ? 700 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));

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
  }

  return {
    success: true,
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
    ...(verification ? verification : {}),
  };
};
