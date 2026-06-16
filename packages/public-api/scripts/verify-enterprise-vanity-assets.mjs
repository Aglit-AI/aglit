import generatedEnterpriseWorkspaces from '../src/worker/generated-enterprise-workspaces.json' with { type: 'json' };
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const DOMAIN_ROOT = 'aglit.ai';
const DEFAULT_SURFACE = 'new-chat';
const DEFAULT_TIMEOUT_MS = 20000;
const FETCH_RETRY_COUNT = 2;
const execFileAsync = promisify(execFile);

const parseArgs = () => {
  const args = process.argv.slice(2);
  const parsed = {
    hosts: null,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    surface: DEFAULT_SURFACE,
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--') {
      continue;
    }
    if (arg === '--hosts') {
      parsed.hosts = new Set(
        (args[index + 1] || '')
          .split(',')
          .map(value => value.trim().toLowerCase())
          .filter(Boolean)
      );
      index += 1;
      continue;
    }
    if (arg.startsWith('--hosts=')) {
      parsed.hosts = new Set(
        arg
          .slice('--hosts='.length)
          .split(',')
          .map(value => value.trim().toLowerCase())
          .filter(Boolean)
      );
      continue;
    }
    if (arg === '--timeout-ms') {
      parsed.timeoutMs = Number.parseInt(args[index + 1] || '', 10) || DEFAULT_TIMEOUT_MS;
      index += 1;
      continue;
    }
    if (arg.startsWith('--timeout-ms=')) {
      parsed.timeoutMs = Number.parseInt(arg.slice('--timeout-ms='.length), 10) || DEFAULT_TIMEOUT_MS;
      continue;
    }
    if (arg === '--surface') {
      parsed.surface = (args[index + 1] || DEFAULT_SURFACE).trim() || DEFAULT_SURFACE;
      index += 1;
      continue;
    }
    if (arg.startsWith('--surface=')) {
      parsed.surface = arg.slice('--surface='.length).trim() || DEFAULT_SURFACE;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  return parsed;
};

const withTimeout = async (url, options, timeoutMs) => {
  let lastError = null;
  for (let attempt = 0; attempt <= FETCH_RETRY_COUNT; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, {
        redirect: 'follow',
        ...options,
        signal: controller.signal,
      });
    } catch (error) {
      lastError = error;
      if (attempt >= FETCH_RETRY_COUNT) {
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
    } finally {
      clearTimeout(timeout);
    }
  }
  const message = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(`${url} failed after ${FETCH_RETRY_COUNT + 1} attempts: ${message}`);
};

const extractUrls = (html, pattern, groupIndex = 1) =>
  Array.from(new Set([...html.matchAll(pattern)].map(match => match[groupIndex]).filter(Boolean)));

const extractWorkspaceId = html => {
  const match = html.match(/"workspaceId":"([^"]+)"/);
  return typeof match?.[1] === 'string' && match[1].trim().length > 0 ? match[1].trim() : null;
};

const extractPublicLoginHint = (host, html) => {
  const match = html.match(/window\.__AGLIT_PUBLIC_LOGIN_HINT__\s*=\s*(.*?);/);
  if (!match?.[1]) {
    throw new Error(`${host}: missing public login hint`);
  }
  try {
    return JSON.parse(match[1]);
  } catch (error) {
    throw new Error(
      `${host}: failed to parse public login hint (${error instanceof Error ? error.message : String(error)})`
    );
  }
};

const ensureOk = async (url, timeoutMs, options = {}) => {
  if ((options.method || '').toUpperCase() === 'HEAD') {
    const maxTimeSeconds = Math.max(1, Math.ceil(timeoutMs / 1000));
    try {
      const { stdout } = await execFileAsync('curl', [
        '-4',
        '-I',
        '-L',
        '-sS',
        '--max-time',
        String(maxTimeSeconds),
        '-o',
        '/dev/null',
        '-w',
        '%{http_code}',
        url,
      ]);
      const status = Number.parseInt(String(stdout).trim(), 10);
      if (!Number.isFinite(status) || status < 200 || status >= 400) {
        throw new Error(`${url} returned ${stdout.toString().trim() || 'unknown'}`);
      }
      return { ok: true, status };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${url} failed HEAD check: ${message}`);
    }
  }
  const response = await withTimeout(url, options, timeoutMs);
  if (!response.ok) {
    throw new Error(`${url} returned ${response.status}`);
  }
  return response;
};

const workspaceByVanityHost = new Map(
  (Array.isArray(generatedEnterpriseWorkspaces.workspaces)
    ? generatedEnterpriseWorkspaces.workspaces
    : []
  )
    .flatMap(entry =>
      Array.isArray(entry.vanitySubdomains)
        ? entry.vanitySubdomains.map(host => [String(host).trim().toLowerCase(), entry])
        : []
    )
    .filter(([host]) => Boolean(host))
);

const failWorkspaceMismatch = (host, field, expected, actual) => {
  throw new Error(
    `${host}: ${field} mismatch (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`
  );
};

const verifyWorkspaceAuthPayload = (host, authPayload, expectedWorkspace) => {
  if (!authPayload || typeof authPayload !== 'object') {
    throw new Error(`${host}: auth payload was not JSON`);
  }

  const aglitAccess =
    authPayload.aglitAccess && typeof authPayload.aglitAccess === 'object'
      ? authPayload.aglitAccess
      : null;
  if (!aglitAccess) {
    throw new Error(`${host}: auth payload missing aglitAccess`);
  }

  const fieldChecks = [
    ['workspaceId', expectedWorkspace.workspaceId, aglitAccess.workspaceId],
    ['slug', expectedWorkspace.slug, aglitAccess.slug],
    ['displayName', expectedWorkspace.displayName, aglitAccess.displayName],
    ['companyId', expectedWorkspace.companyId, aglitAccess.companyId],
    ['companyName', expectedWorkspace.companyName, aglitAccess.companyName],
    ['primaryAssistantAgentId', expectedWorkspace.primaryAssistantAgentId, aglitAccess.primaryAssistantAgentId],
    ['primaryAssistantName', expectedWorkspace.primaryAssistantName, aglitAccess.primaryAssistantName],
  ];

  for (const [field, expected, actual] of fieldChecks) {
    if ((expected ?? null) !== (actual ?? null)) {
      failWorkspaceMismatch(host, `auth.aglitAccess.${field}`, expected ?? null, actual ?? null);
    }
  }

  const expectedBootstrapResources =
    expectedWorkspace.bootstrapResources && typeof expectedWorkspace.bootstrapResources === 'object'
      ? expectedWorkspace.bootstrapResources
      : null;
  const actualBootstrapResources =
    aglitAccess.bootstrapResources && typeof aglitAccess.bootstrapResources === 'object'
      ? aglitAccess.bootstrapResources
      : null;

  if (expectedBootstrapResources) {
    if (!actualBootstrapResources) {
      throw new Error(`${host}: auth payload missing bootstrapResources`);
    }

    const expectedAgents = Array.isArray(expectedBootstrapResources.agents)
      ? expectedBootstrapResources.agents
      : [];
    const actualAgents = Array.isArray(actualBootstrapResources.agents)
      ? actualBootstrapResources.agents
      : [];
    const expectedTasks = Array.isArray(expectedBootstrapResources.tasks)
      ? expectedBootstrapResources.tasks
      : [];
    const actualTasks = Array.isArray(actualBootstrapResources.tasks)
      ? actualBootstrapResources.tasks
      : [];

    if (actualAgents.length < expectedAgents.length) {
      throw new Error(
        `${host}: auth payload missing bootstrap agents (expected at least ${expectedAgents.length}, got ${actualAgents.length})`
      );
    }
    if (actualTasks.length < expectedTasks.length) {
      throw new Error(
        `${host}: auth payload missing bootstrap tasks (expected at least ${expectedTasks.length}, got ${actualTasks.length})`
      );
    }

    const primaryAssistantName = expectedWorkspace.primaryAssistantName;
    if (
      primaryAssistantName &&
      !actualAgents.some(
        entry => entry && typeof entry === 'object' && entry.name === primaryAssistantName
      )
    ) {
      throw new Error(
        `${host}: auth payload bootstrap agents missing primary assistant ${JSON.stringify(primaryAssistantName)}`
      );
    }
  }
};

const normalizeStringList = value =>
  Array.isArray(value)
    ? value.map(entry => String(entry).trim()).filter(Boolean).sort()
    : [];

const expectedLoginHintPatterns = workspace => {
  const explicit = normalizeStringList(workspace.remoteAccessAllowedEmailPatterns);
  if (explicit.length > 0) {
    return explicit;
  }
  const companyId =
    typeof workspace.companyId === 'string' ? workspace.companyId.trim().toLowerCase() : '';
  if (companyId === 'aglit.ai') {
    return ['allen@aglit.ai'];
  }
  return companyId ? [`*@${companyId}`] : [];
};

const verifyHost = async (host, timeoutMs, surface) => {
  console.log(`[verify-enterprise-vanity-assets] checking ${host}`);
  const pageUrl = `https://${host}.${DOMAIN_ROOT}/remote-access?surface=${encodeURIComponent(surface)}`;
  const response = await ensureOk(pageUrl, timeoutMs);
  const html = await response.text();

  if (html.includes('assets/company-logo.ico')) {
    throw new Error(`${host}: page still contains raw package-local branding paths`);
  }

  const expectedWorkspace = workspaceByVanityHost.get(host);
  if (!expectedWorkspace) {
    throw new Error(`${host}: no generated workspace entry found for vanity host`);
  }
  const loginHint = extractPublicLoginHint(host, html);
  const actualPatterns = normalizeStringList(loginHint.remoteAccessAllowedEmailPatterns);
  const expectedPatterns = expectedLoginHintPatterns(expectedWorkspace);
  if (JSON.stringify(actualPatterns) !== JSON.stringify(expectedPatterns)) {
    throw new Error(
      `${host}: login hint email patterns mismatch (expected ${JSON.stringify(
        expectedPatterns
      )}, got ${JSON.stringify(actualPatterns)})`
    );
  }

  const assetPaths = extractUrls(
    html,
    /(["'])(\/remote-access\/workspaces\/assets\/[^"']+)\1/g,
    2
  );
  const brandingUrls = extractUrls(
    html,
    /(["'])(https:\/\/[^"']+workspace-branding\/logo[^"']*)\1/g,
    2
  );
  const expectedBrandingOrigin = `https://${host}.${DOMAIN_ROOT}`;
  const offHostBrandingUrl = brandingUrls.find(url => {
    try {
      return new URL(url).origin !== expectedBrandingOrigin;
    } catch {
      return true;
    }
  });
  if (offHostBrandingUrl) {
    throw new Error(`${host}: branding URL is off-host (${offHostBrandingUrl})`);
  }
  const workspaceId = extractWorkspaceId(html);

  if (assetPaths.length > 0) {
    throw new Error(`${host}: unauthenticated vanity HTML contains workspace asset paths`);
  }
  if (workspaceId) {
    throw new Error(`${host}: unauthenticated vanity HTML bootstrapped a workspaceId`);
  }

  const logoUrl =
    typeof loginHint.companyLogoUrl === 'string' && loginHint.companyLogoUrl.trim()
      ? loginHint.companyLogoUrl.trim()
      : '';
  if (!logoUrl) {
    throw new Error(`${host}: login hint missing companyLogoUrl`);
  }
  if (!logoUrl.startsWith('/remote-access/assets/company-assets/')) {
    throw new Error(`${host}: login hint companyLogoUrl is not a hosted company asset`);
  }
  const logoCheck = ensureOk(`https://${host}.${DOMAIN_ROOT}${logoUrl}`, timeoutMs, {
    method: 'HEAD',
  });
  const brandingChecks = brandingUrls.map(url => ensureOk(url, timeoutMs, { method: 'HEAD' }));
  await Promise.all([logoCheck, ...brandingChecks]);

  return {
    host,
    logoUrl,
    brandingCount: brandingUrls.length,
  };
};

const main = async () => {
  const args = parseArgs();
  const hosts = Array.from(
    new Set(
      generatedEnterpriseWorkspaces.workspaces.flatMap(entry => entry.vanitySubdomains || [])
    )
  )
    .map(value => value.trim().toLowerCase())
    .filter(Boolean)
    .filter(value => (args.hosts ? args.hosts.has(value) : true))
    .sort((left, right) => left.localeCompare(right));

  if (hosts.length === 0) {
    throw new Error('No hosts selected for vanity asset verification.');
  }

  const results = [];
  for (const host of hosts) {
    const result = await verifyHost(host, args.timeoutMs, args.surface);
    results.push(result);
    console.log(
      `[verify-enterprise-vanity-assets] ${host}: ok (${result.logoUrl}, ${result.brandingCount} branding urls)`
    );
  }

  console.log(
    `[verify-enterprise-vanity-assets] verified ${results.length} vanity hosts successfully`
  );
};

main().catch(error => {
  console.error('[verify-enterprise-vanity-assets] FAILED:', error instanceof Error ? error.message : error);
  process.exit(1);
});
