import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

type RequestOptions = {
  method: string;
  path: string;
  body?: unknown;
  headers?: Record<string, string>;
};

type ReferenceSummary = {
  id?: string;
  slug?: string;
  sourcePath?: string;
  displayName?: string;
  companyId?: string;
  companyName?: string;
  scopeType?: string;
  scopeId?: string;
  primaryAssistantAgentId?: string;
  remoteAccessAllowedEmailPatterns?: string[];
};

type WorkspaceMetadataEntry = {
  slug?: string;
  displayName?: string;
  scopeType?: string;
  scopeId?: string;
  companyId?: string;
  companyName?: string;
  companyLogoUrl?: string;
  remoteAccessAllowedEmailPatterns?: string[];
};

type WorkspaceTarget = {
  slug: string;
  displayName: string;
  companyId: string;
  companyName: string;
  companyLogoUrl?: string;
  workspaceId?: string;
  remoteAccessAllowedEmailPatterns: string[];
  packagePath: string;
  packageKind: 'enterprise' | 'standalone';
  aliases: string[];
};

type ManagedRegistryWorkspaceEntry = {
  slug?: string;
  workspaceId?: string;
  displayName?: string;
  companyId?: string;
  companyName?: string;
  companyLogoUrl?: string;
  remoteAccessAllowedEmailPatterns?: string[];
  remoteAccessAllowedEmailPatternsOverride?: string[];
};

type ManagedRegistryVmEntry = {
  deviceId?: string;
  desktopRollout?: {
    enabled?: boolean;
    vmName?: string;
    remoteAccessAllowedEmailPatterns?: string[];
    workspaces?: ManagedRegistryWorkspaceEntry[];
  };
};

type ManagedRegistryHostEntry = {
  hostId?: string;
  desktopRollout?: {
    enabled?: boolean;
    remoteAccessAllowedEmailPatterns?: string[];
    workspaces?: ManagedRegistryWorkspaceEntry[];
  };
  devices?: ManagedRegistryVmEntry[];
};

type PublishEligibilityResponse = {
  success?: boolean;
  eligible?: boolean;
  userEmail?: string | null;
  companyDomain?: string | null;
  error?: string;
};

type ReferencesResponse = {
  success?: boolean;
  references?: ReferenceSummary[];
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..');
const require = createRequire(import.meta.url);

const { callLocalSdkIpc } = require('../../packages/sdk/dist/index.js') as {
  callLocalSdkIpc: (request: RequestOptions) => Promise<unknown>;
};

const toNonEmptyString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

const normalizeAllowedEmailPatterns = (value: unknown): string[] => {
  const patterns = Array.isArray(value)
    ? value
        .map(entry => (typeof entry === 'string' ? entry.trim().toLowerCase() : ''))
        .filter(Boolean)
    : [];
  return Array.from(new Set(patterns));
};

const mergeAllowedEmailPatterns = (...values: unknown[]): string[] =>
  Array.from(new Set(values.flatMap(value => normalizeAllowedEmailPatterns(value))));

const readJson = <T,>(filePath: string): T => JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;

const loadEnterpriseTargets = (): WorkspaceTarget[] => {
  const workspaceDefaultsRoot = path.join(
    repoRoot,
    'packages/enterprise-workspace/dist/defaults/workspaces'
  );
  const metadataPath = path.join(path.dirname(workspaceDefaultsRoot), 'metadata.json');
  const parsed = readJson<{ workspacePackages?: WorkspaceMetadataEntry[] }>(metadataPath);
  const workspacePackages = Array.isArray(parsed.workspacePackages) ? parsed.workspacePackages : [];

  return workspacePackages
    .filter(entry => entry.scopeType === 'company')
    .map(entry => {
      const slug = toNonEmptyString(entry.slug);
      const companyId = toNonEmptyString(entry.companyId) ?? toNonEmptyString(entry.scopeId);
      const companyName = toNonEmptyString(entry.companyName) ?? companyId;
      const displayName = toNonEmptyString(entry.displayName) ?? companyName;
      if (!slug || !companyId || !companyName) {
        return null;
      }
      return {
        slug,
        displayName,
        companyId,
        companyName,
        companyLogoUrl: toNonEmptyString(entry.companyLogoUrl) ?? undefined,
        remoteAccessAllowedEmailPatterns: normalizeAllowedEmailPatterns(
          entry.remoteAccessAllowedEmailPatterns
        ),
        packagePath: path.join(workspaceDefaultsRoot, `${slug}-workspace`),
        packageKind: 'enterprise',
        aliases: [slug, slug.replace(/-aglit$/, ''), companyId, companyName.toLowerCase()],
      } satisfies WorkspaceTarget;
    })
    .filter((entry): entry is WorkspaceTarget => Boolean(entry));
};

const loadStandaloneTarget = (
  packageDirName: string,
  fallbackSlug: string,
  aliasHints: string[]
): WorkspaceTarget => {
  const defaultsRoot = path.join(repoRoot, 'packages', packageDirName, 'dist', 'defaults');
  const metadata = readJson<{
    slug?: string;
    displayName?: string;
    companyId?: string;
    companyName?: string;
    companyLogoUrl?: string;
    remoteAccessAllowedEmailPatterns?: string[];
  }>(path.join(defaultsRoot, 'metadata.json'));
  const slug = toNonEmptyString(metadata.slug) ?? fallbackSlug;
  const companyId = toNonEmptyString(metadata.companyId) ?? aliasHints[0] ?? fallbackSlug;
  const companyName = toNonEmptyString(metadata.companyName) ?? fallbackSlug;
  const displayName = toNonEmptyString(metadata.displayName) ?? companyName;

  return {
    slug,
    displayName,
    companyId,
    companyName,
    companyLogoUrl: toNonEmptyString(metadata.companyLogoUrl) ?? undefined,
    remoteAccessAllowedEmailPatterns: normalizeAllowedEmailPatterns(
      metadata.remoteAccessAllowedEmailPatterns
    ),
    packagePath: defaultsRoot,
    packageKind: 'standalone',
    aliases: [slug, ...aliasHints, companyId, companyName.toLowerCase()],
  };
};

const loadWorkspaceCatalog = (): WorkspaceTarget[] => [
  loadStandaloneTarget('aglit-workspace', 'aglit-workspace', ['aglit', 'aglit-workspace']),
  loadStandaloneTarget('anthropic-aglit-workspace', 'anthropic-aglit', [
    'anthropic',
    'anthropic-aglit',
    'anthropic-aglit-workspace',
  ]),
  ...loadEnterpriseTargets(),
];

const loadManagedDeviceRegistry = (): ManagedRegistryHostEntry[] => {
  const registryPath = path.join(
    repoRoot,
    'packages/public-api/src/worker/managed-device-registry.json'
  );
  const parsed = readJson<unknown>(registryPath);
  if (!Array.isArray(parsed)) {
    throw new Error(`Managed device registry is not an array: ${registryPath}`);
  }
  return parsed as ManagedRegistryHostEntry[];
};

const findRegistryWorkspaceEntries = (
  registry: ManagedRegistryHostEntry[],
  options: { hostId?: string | null; deviceId?: string | null }
): ManagedRegistryWorkspaceEntry[] => {
  const hostId = toNonEmptyString(options.hostId);
  const deviceId = toNonEmptyString(options.deviceId);
  const host = hostId
    ? registry.find(entry => toNonEmptyString(entry.hostId) === hostId)
    : registry.find(entry =>
        Array.isArray(entry.devices) &&
        entry.devices.some(device => toNonEmptyString(device.deviceId) === deviceId)
      );

  if (!host) {
    throw new Error(
      hostId
        ? `Managed host not found in registry: ${hostId}`
        : `Managed device not found in registry: ${deviceId}`
    );
  }

  const hostWorkspaces = Array.isArray(host.desktopRollout?.workspaces)
    ? host.desktopRollout?.workspaces
    : [];
  if (deviceId) {
    const matchedDevice = Array.isArray(host.devices)
      ? host.devices.find(device => toNonEmptyString(device.deviceId) === deviceId)
      : null;
    if (!matchedDevice) {
      throw new Error(`Managed device not found under host in registry: ${deviceId}`);
    }
    return Array.isArray(matchedDevice.desktopRollout?.workspaces) &&
      matchedDevice.desktopRollout.workspaces.length > 0
      ? matchedDevice.desktopRollout.workspaces
      : hostWorkspaces;
  }

  return hostWorkspaces;
};

const resolveRegistryTargets = (
  catalog: WorkspaceTarget[],
  entries: ManagedRegistryWorkspaceEntry[]
): WorkspaceTarget[] => {
  return entries.map(entry => {
    const requestedSlug = toNonEmptyString(entry.slug);
    if (!requestedSlug) {
      throw new Error('Managed registry workspace entry is missing slug.');
    }
    const baseTarget = catalog.find(candidate => candidate.aliases.includes(requestedSlug));
    if (!baseTarget) {
      throw new Error(`Managed registry workspace slug does not match a known workspace: ${requestedSlug}`);
    }
    const companyId = toNonEmptyString(entry.companyId) ?? baseTarget.companyId;
    const companyName = toNonEmptyString(entry.companyName) ?? baseTarget.companyName;
    const displayName = toNonEmptyString(entry.displayName) ?? baseTarget.displayName;
    return {
      ...baseTarget,
      workspaceId: toNonEmptyString(entry.workspaceId) ?? baseTarget.workspaceId,
      slug: baseTarget.slug,
      companyId,
      companyName,
      displayName,
      companyLogoUrl: toNonEmptyString(entry.companyLogoUrl) ?? baseTarget.companyLogoUrl,
      remoteAccessAllowedEmailPatterns: mergeAllowedEmailPatterns(
        baseTarget.remoteAccessAllowedEmailPatterns,
        entry.remoteAccessAllowedEmailPatterns !== undefined
          ? entry.remoteAccessAllowedEmailPatterns
          : [],
        entry.remoteAccessAllowedEmailPatternsOverride
      ),
      aliases: Array.from(
        new Set([
          ...baseTarget.aliases,
          requestedSlug,
          ...(toNonEmptyString(entry.workspaceId) ? [toNonEmptyString(entry.workspaceId)!] : []),
        ])
      ),
    };
  });
};

const getJsonHeaders = (): Record<string, string> => ({
  'content-type': 'application/json',
});

const parseArgs = () => {
  const args = process.argv.slice(2);
  const parsed = {
    baseUrl: null as string | null,
    slugs: null as Set<string> | null,
    managedHostId: null as string | null,
    managedDeviceId: null as string | null,
    publish: true,
    dryRun: false,
    json: false,
    help: false,
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--help' || arg === '-h') {
      parsed.help = true;
      continue;
    }
    if (arg === '--skip-publish') {
      parsed.publish = false;
      continue;
    }
    if (arg === '--dry-run') {
      parsed.dryRun = true;
      continue;
    }
    if (arg === '--json') {
      parsed.json = true;
      continue;
    }
    if (arg === '--base-url') {
      parsed.baseUrl = args[index + 1]?.trim() || null;
      index += 1;
      continue;
    }
    if (arg.startsWith('--base-url=')) {
      parsed.baseUrl = arg.slice('--base-url='.length).trim() || null;
      continue;
    }
    if (arg === '--slugs') {
      const raw = args[index + 1]?.trim() || '';
      parsed.slugs = new Set(raw.split(',').map(value => value.trim()).filter(Boolean));
      index += 1;
      continue;
    }
    if (arg.startsWith('--slugs=')) {
      parsed.slugs = new Set(
        arg
          .slice('--slugs='.length)
          .split(',')
          .map(value => value.trim())
          .filter(Boolean)
      );
      continue;
    }
    if (arg === '--managed-host') {
      parsed.managedHostId = args[index + 1]?.trim() || null;
      index += 1;
      continue;
    }
    if (arg.startsWith('--managed-host=')) {
      parsed.managedHostId = arg.slice('--managed-host='.length).trim() || null;
      continue;
    }
    if (arg === '--managed-device') {
      parsed.managedDeviceId = args[index + 1]?.trim() || null;
      index += 1;
      continue;
    }
    if (arg.startsWith('--managed-device=')) {
      parsed.managedDeviceId = arg.slice('--managed-device='.length).trim() || null;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  if (parsed.managedHostId && parsed.managedDeviceId) {
    throw new Error('Use either --managed-host or --managed-device, not both.');
  }

  return parsed;
};

const printHelp = () => {
  console.log(`Usage:
  node --experimental-strip-types scripts/workspaces/ensure-managed-workspaces.ts [options]

Options:
  --base-url <url>     Use desktop REST API instead of local SDK IPC
  --slugs <a,b,c>      Limit sync to specific workspace slugs
  --managed-host <id>  Load workspace targets from managed-device-registry.json host rollout config
  --managed-device <id> Load workspace targets from managed-device-registry.json VM rollout config
  --skip-publish       Import and refresh, but do not publish company-scoped records
  --dry-run            Print the target plan without mutating anything
  --json               Emit machine-readable JSON summary
  --help               Show this message
`);
};

const createRequester = (baseUrl: string | null) => {
  if (!baseUrl) {
    return async <T,>(request: RequestOptions): Promise<T> => {
      const result = await callLocalSdkIpc(request);
      return result as T;
    };
  }

  const normalizedBaseUrl = baseUrl.replace(/\/$/, '');
  return async <T,>(request: RequestOptions): Promise<T> => {
    const response = await fetch(`${normalizedBaseUrl}${request.path}`, {
      method: request.method,
      headers: request.headers,
      body: request.body === undefined ? undefined : JSON.stringify(request.body),
    });
    const raw = await response.text();
    const payload = raw.length > 0 ? JSON.parse(raw) : null;
    if (!response.ok) {
      throw new Error(
        `${request.method} ${request.path} failed (${response.status}): ${
          payload?.error || payload?.message || raw || 'unknown error'
        }`
      );
    }
    return payload as T;
  };
};

const matchesTargetFilter = (target: WorkspaceTarget, filters: Set<string> | null): boolean => {
  if (!filters || filters.size === 0) {
    return true;
  }
  return target.aliases.some(alias => filters.has(alias));
};

const matchesTargetReference = (reference: ReferenceSummary, target: WorkspaceTarget): boolean => {
  const referenceSourcePath =
    typeof reference.sourcePath === 'string' ? path.resolve(reference.sourcePath) : '';
  return (
    (typeof reference.slug === 'string' && reference.slug.trim() === target.slug) ||
    referenceSourcePath === path.resolve(target.packagePath)
  );
};

async function run(): Promise<void> {
  const args = parseArgs();
  if (args.help) {
    printHelp();
    return;
  }

  const workspaceCatalog = loadWorkspaceCatalog();
  const registryTargets =
    args.managedHostId || args.managedDeviceId
      ? resolveRegistryTargets(
          workspaceCatalog,
          findRegistryWorkspaceEntries(loadManagedDeviceRegistry(), {
            hostId: args.managedHostId,
            deviceId: args.managedDeviceId,
          })
        )
      : workspaceCatalog;

  const targets = registryTargets.filter(target => matchesTargetFilter(target, args.slugs));

  if (targets.length === 0) {
    throw new Error('No workspace targets matched the provided filters.');
  }

  const plan = {
    umbrellaReferenceId: null,
    targets: targets.map(target => ({
      slug: target.slug,
      packageKind: target.packageKind,
      packagePath: target.packagePath,
      workspaceId: target.workspaceId ?? null,
      companyId: target.companyId,
      companyName: target.companyName,
      remoteAccessAllowedEmailPatterns: target.remoteAccessAllowedEmailPatterns,
      willPublish: args.publish,
    })),
  };

  if (args.dryRun) {
    console.log(JSON.stringify({ ok: true, dryRun: true, ...plan }, null, 2));
    return;
  }

  const requester = createRequester(args.baseUrl);

  const referencesResponse = await requester<ReferencesResponse>({
    method: 'GET',
    path: '/system/package-resources/references',
  });
  const references = Array.isArray(referencesResponse.references) ? referencesResponse.references : [];

  const umbrellaReference = references.find(reference => {
    const normalizedSourcePath = typeof reference.sourcePath === 'string' ? reference.sourcePath : '';
    return (
      reference.slug === 'enterprise-workspaces' ||
      path.resolve(normalizedSourcePath || '') === path.resolve(repoRoot, 'packages/enterprise-workspace')
    );
  });

  if (umbrellaReference?.id) {
    await requester({
      method: 'DELETE',
      path: `/system/package-resources/references/${encodeURIComponent(umbrellaReference.id)}`,
    });
  }

  const imported: Array<{ slug: string; packagePath: string }> = [];
  for (const target of targets) {
    await requester({
      method: 'POST',
      path: '/system/package-resources/import',
      body: {
        packagePath: target.packagePath,
        updatePreference: 'latest',
      },
      headers: getJsonHeaders(),
    });
    imported.push({ slug: target.slug, packagePath: target.packagePath });
  }

  await requester({
    method: 'POST',
    path: '/system/package-resources/references/refresh',
    body: { all: true },
    headers: getJsonHeaders(),
  });

  const refreshedReferencesResponse = await requester<ReferencesResponse>({
    method: 'GET',
    path: '/system/package-resources/references',
  });
  const refreshedReferences = Array.isArray(refreshedReferencesResponse.references)
    ? refreshedReferencesResponse.references
    : [];

  const publishEligibility = await requester<PublishEligibilityResponse>({
    method: 'GET',
    path: '/system/package-resources/references/publish-eligibility',
  });

  const published: Array<{
    slug: string;
    referenceId: string;
    companyId: string;
    success: boolean;
    error?: string;
  }> = [];
  const remoteAccessConfigured: Array<{
    slug: string;
    referenceId: string;
    agentId: string;
    success: boolean;
    error?: string;
  }> = [];

  if (args.publish && publishEligibility.eligible) {
    for (const target of targets) {
      const matchedReference = refreshedReferences.find(reference =>
        matchesTargetReference(reference, target)
      );

      if (!matchedReference?.id) {
        published.push({
          slug: target.slug,
          referenceId: '',
          companyId: target.companyId,
          success: false,
          error: 'Imported reference not found after refresh.',
        });
        continue;
      }

      try {
        await requester({
          method: 'POST',
          path: `/system/package-resources/references/${encodeURIComponent(matchedReference.id)}/publish`,
          body: {
            scopeType: 'company',
            scopeId: target.companyId,
            companyId: target.companyId,
            companyName: target.companyName,
            ...(target.companyLogoUrl ? { companyLogoUrl: target.companyLogoUrl } : {}),
            remoteAccessAllowedEmailPatterns: target.remoteAccessAllowedEmailPatterns,
          },
          headers: getJsonHeaders(),
        });
        published.push({
          slug: target.slug,
          referenceId: matchedReference.id,
          companyId: target.companyId,
          success: true,
        });

        const primaryAssistantAgentId = toNonEmptyString(matchedReference.primaryAssistantAgentId);
        if (!primaryAssistantAgentId) {
          remoteAccessConfigured.push({
            slug: target.slug,
            referenceId: matchedReference.id,
            agentId: '',
            success: false,
            error: 'Published reference did not expose a primaryAssistantAgentId.',
          });
          continue;
        }

        const allowedEmailPatterns = Array.isArray(
          matchedReference.remoteAccessAllowedEmailPatterns
        )
          ? normalizeAllowedEmailPatterns(matchedReference.remoteAccessAllowedEmailPatterns)
          : target.remoteAccessAllowedEmailPatterns;

        await requester({
          method: 'POST',
          path: '/system/configure-agent-remote',
          body: {
            agentId: primaryAssistantAgentId,
          },
          headers: getJsonHeaders(),
        });

        await requester({
          method: 'PUT',
          path: `/remote-access/agent/${encodeURIComponent(primaryAssistantAgentId)}/chat-config`,
          body: {
            authMode: allowedEmailPatterns.length > 0 ? 'email' : 'api_key',
            allowedEmailPatterns,
          },
          headers: getJsonHeaders(),
        });

        remoteAccessConfigured.push({
          slug: target.slug,
          referenceId: matchedReference.id,
          agentId: primaryAssistantAgentId,
          success: true,
        });
      } catch (error) {
        published.push({
          slug: target.slug,
          referenceId: matchedReference.id,
          companyId: target.companyId,
          success: false,
          error: error instanceof Error ? error.message : String(error),
        });
        const primaryAssistantAgentId = toNonEmptyString(matchedReference.primaryAssistantAgentId);
        if (primaryAssistantAgentId) {
          remoteAccessConfigured.push({
            slug: target.slug,
            referenceId: matchedReference.id,
            agentId: primaryAssistantAgentId,
            success: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  }

  const resolvedReferences = targets.map(target => {
    const reference = refreshedReferences.find(candidate => matchesTargetReference(candidate, target));
    return {
      slug: target.slug,
      targetCompanyId: target.companyId,
      packageKind: target.packageKind,
      referenceId: reference?.id ?? null,
      referenceSlug: reference?.slug ?? null,
      displayName: reference?.displayName ?? null,
      sourcePath: reference?.sourcePath ?? null,
      scopeType: reference?.scopeType ?? null,
      scopeId: reference?.scopeId ?? null,
    };
  });

  const result = {
    ok: true,
    removedUmbrellaReferenceId: umbrellaReference?.id ?? null,
    imported,
    publishEligibility,
    published,
    remoteAccessConfigured,
    references: resolvedReferences,
  };

  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log(JSON.stringify(result, null, 2));
}

void run().catch(error => {
  console.error(
    JSON.stringify(
      {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      },
      null,
      2
    )
  );
  process.exitCode = 1;
});
