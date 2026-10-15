import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { enrollEmployeePublicKeys } from '../../../scripts/workspaces/enroll-employee-public-keys.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PUBLIC_API_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(PUBLIC_API_ROOT, '..', '..');
const employeeKeyRegistry = JSON.parse(
  await fs.readFile(path.join(PUBLIC_API_ROOT, '../pipeline/data/managed-device-registry.json'), 'utf8')
);
const ENTERPRISE_WORKSPACES_ROOT = path.join(
  REPO_ROOT,
  'packages',
  'enterprise-workspace',
  'dist',
  'defaults',
  'workspaces'
);
const PUBLIC_API_COMPANY_ASSETS_ROOT = path.join(PUBLIC_API_ROOT, 'company-assets');
const OUTPUT_PATH = path.join(
  PUBLIC_API_ROOT,
  '..', 'pipeline', 'data', 'generated-enterprise-workspaces.json'
);

const WORKSPACE_OVERRIDES = {
  'miki-aglit-workspace': {
    includeBootstrapResources: true,
  },
  'xai-aglit-workspace': {
    companyLogoUrl: '/xai-logo.png',
    allowlistCompanyLogoUrl: 'https://x.ai/favicon.ico',
    isDemoComputer: true,
    remoteAccessAllowedEmailPatterns: ['*@x.ai'],
    includeBootstrapResources: true,
    extraVanitySubdomains: ['x'],
  },
};

const STANDALONE_WORKSPACES = [
  {
    packageDirName: 'aglit-workspace',
    fallbackSlug: 'aglit-workspace',
    aliasHints: ['aglit'],
    workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
    vanitySubdomains: [],
    disableVanitySubdomains: true,
    includeBootstrapResources: true,
    allowlistCompanyLogoUrl: 'https://console.aglit.ai/logo.png',
  },
];

const normalizeToken = value => {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
  return normalized.length > 0 ? normalized : null;
};

const uniqueStrings = values => {
  const deduped = [];
  const seen = new Set();
  for (const value of values) {
    if (typeof value !== 'string') {
      continue;
    }
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    deduped.push(trimmed);
  }
  return deduped;
};

const buildStaticCompanyAssetUrl = (vanityToken, filename) =>
  `/remote-access/assets/company-assets/${encodeURIComponent(vanityToken)}/${encodeURIComponent(filename)}`;

const normalizePublicBrandingUrl = value => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return undefined;
  }
  return value.trim();
};

const fileExists = async filePath => {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
};

const resolveBundledCompanyAssetUrl = async vanitySubdomains => {
  if (!Array.isArray(vanitySubdomains) || vanitySubdomains.length === 0) {
    return undefined;
  }
  const preferredLogoCandidates = ['company-logo.png', 'company-logo.svg', 'company-logo.ico'];
  for (const vanitySubdomain of vanitySubdomains) {
    const vanityToken = normalizeToken(vanitySubdomain);
    if (!vanityToken) {
      continue;
    }
    const assetRoot = path.join(PUBLIC_API_COMPANY_ASSETS_ROOT, vanityToken);
    for (const filename of preferredLogoCandidates) {
      if (await fileExists(path.join(assetRoot, filename))) {
        return buildStaticCompanyAssetUrl(vanityToken, filename);
      }
    }
  }
  return undefined;
};

const resolveStaticWorkspaceBrandingUrls = async ({
  assetRoot,
  vanitySubdomains,
  fallbackCompanyLogoUrl,
}) => {
  const primaryVanityToken =
    Array.isArray(vanitySubdomains) && vanitySubdomains.length > 0 ? vanitySubdomains[0] : null;

  if (primaryVanityToken && assetRoot) {
    const preferredLogoCandidates = ['company-logo.png', 'company-logo.svg', 'company-logo.ico'];
    for (const filename of preferredLogoCandidates) {
      if (await fileExists(path.join(assetRoot, filename))) {
        const companyLogoUrl = buildStaticCompanyAssetUrl(primaryVanityToken, filename);
        return {
          companyLogoUrl,
        };
      }
    }
  }

  const bundledCompanyLogoUrl = await resolveBundledCompanyAssetUrl(vanitySubdomains);
  if (bundledCompanyLogoUrl) {
    return {
      companyLogoUrl: bundledCompanyLogoUrl,
    };
  }

  const companyLogoUrl = normalizePublicBrandingUrl(fallbackCompanyLogoUrl);
  return {
    companyLogoUrl,
  };
};

const buildPinnedWorkspaceId = (workspaceSlug, companyId, explicitWorkspaceId) => {
  if (typeof explicitWorkspaceId === 'string' && explicitWorkspaceId.trim().length > 0) {
    return explicitWorkspaceId.trim();
  }
  const normalizedWorkspaceSlug = workspaceSlug.trim().toLowerCase();
  const normalizedCompanyId = companyId.trim().toLowerCase();
  return `${crypto
    .createHash('sha256')
    .update(`enterprise-workspace:${normalizedWorkspaceSlug}:${normalizedCompanyId}`)
    .digest('hex')
    .slice(0, 32)}`;
};

const readJsonIfExists = async filePath => {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
};

const loadStandaloneWorkspaceMetadata = async config => {
  const defaultsRoot = path.join(REPO_ROOT, 'packages', config.packageDirName, 'dist', 'defaults');
  const metadata = await readJsonIfExists(path.join(defaultsRoot, 'metadata.json'));
  if (!metadata || typeof metadata !== 'object') {
    throw new Error(`Missing standalone workspace metadata for ${config.packageDirName}`);
  }
  return {
    defaultsRoot,
    metadata,
  };
};

const createResourceSummary = (item, type) => {
  if (!item || typeof item !== 'object') {
    return null;
  }

  if (type === 'tasks') {
    const task = item.task && typeof item.task === 'object' ? item.task : item;
    const taskName = typeof task?.name === 'string' ? task.name.trim() : '';
    const sequenceTool =
      task && typeof task === 'object' && task.sequence && typeof task.sequence === 'object'
        ? task.sequence.tool
        : null;
    const sequenceToolId =
      sequenceTool &&
      typeof sequenceTool === 'object' &&
      typeof sequenceTool.id === 'string' &&
      sequenceTool.id.trim().length > 0
        ? sequenceTool.id.trim()
        : '';
    const derivedId =
      typeof item.id === 'string' && item.id.trim().length > 0
        ? item.id.trim()
        : sequenceToolId
          ? sequenceToolId.replace(/^task-node-/, '')
          : taskName
            ? taskName
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, '-')
                .replace(/^-+|-+$/g, '')
            : '';
    if (!derivedId || !taskName) {
      return null;
    }
    const description =
      typeof task?.description === 'string' && task.description.trim().length > 0
        ? task.description.trim()
        : undefined;
    return {
      id: derivedId,
      name: taskName,
      ...(description ? { description } : {}),
      readOnly: true,
      selected: true,
    };
  }

  const id = typeof item.id === 'string' ? item.id.trim() : '';
  const name =
    typeof item.name === 'string' && item.name.trim().length > 0
      ? item.name.trim()
      : typeof item.displayName === 'string' && item.displayName.trim().length > 0
        ? item.displayName.trim()
        : '';
  if (!id || !name) {
    return null;
  }

  const descriptionCandidates = [item.description, item.shortDescription, item.summary];
  const description =
    descriptionCandidates
      .find(value => typeof value === 'string' && value.trim().length > 0)
      ?.trim() ?? undefined;

  const examplePhrasesRaw = Array.isArray(item.examplePhrases) ? item.examplePhrases : [];
  const examplePhrases = uniqueStrings(
    examplePhrasesRaw.map(entry =>
      typeof entry === 'string'
        ? entry
        : entry && typeof entry === 'object' && typeof entry.phrase === 'string'
          ? entry.phrase
          : ''
    )
  );

  return {
    id,
    name,
    ...(description ? { description } : {}),
    ...(examplePhrases.length > 0 ? { examplePhrases } : {}),
    readOnly: true,
    selected: true,
  };
};

const loadBootstrapResources = async workspaceDir => {
  const resourceSpecs = [
    ['agents', ['agents', 'user-agents.json']],
    ['tasks', ['tasks', 'tasks.json']],
    ['customTools', ['tools', 'custom-tools.json']],
    ['skills', ['skills', 'skills.json']],
    ['widgets', ['widgets', 'widgets.json']],
    ['browserProfiles', ['browsers', 'browser-profiles.json']],
    ['containerProfiles', ['containers', 'container-profiles.json']],
    ['desktopAppProfiles', ['desktop-apps', 'desktop-app-profiles.json']],
  ];

  const resources = {};
  for (const [outputKey, relativeParts] of resourceSpecs) {
    const filePath = path.join(workspaceDir, ...relativeParts);
    const payload = await readJsonIfExists(filePath);
    const items = Array.isArray(payload)
      ? payload.map(item => createResourceSummary(item, outputKey)).filter(Boolean)
      : [];
    resources[outputKey] = items;
  }
  return resources;
};

const buildVanitySubdomains = (metadata, override) => {
  const domainLabel =
    typeof metadata.companyId === 'string' && metadata.companyId.trim().length > 0
      ? normalizeToken(metadata.companyId.split('.')[0] ?? '')
      : null;
  return uniqueStrings([
    normalizeToken(metadata.displayName),
    normalizeToken(metadata.companyName),
    domainLabel,
    ...(Array.isArray(override.extraVanitySubdomains) ? override.extraVanitySubdomains : []),
  ]);
};

const buildWorkspaceEntry = async workspaceDirName => {
  const workspaceDir = path.join(ENTERPRISE_WORKSPACES_ROOT, workspaceDirName);
  const metadataPath = path.join(workspaceDir, 'metadata.json');
  const metadata = await readJsonIfExists(metadataPath);
  if (!metadata || typeof metadata !== 'object') {
    return null;
  }

  const override = WORKSPACE_OVERRIDES[workspaceDirName] ?? {};
  const workspaceId = buildPinnedWorkspaceId(
    typeof metadata.slug === 'string' ? metadata.slug : config.fallbackSlug,
    typeof metadata.companyId === 'string' ? metadata.companyId : config.fallbackSlug,
    typeof metadata.workspaceId === 'string' ? metadata.workspaceId : null
  );
  const vanitySubdomains = buildVanitySubdomains(metadata, override);
  if (vanitySubdomains.length === 0) {
    throw new Error(`No vanity subdomains could be derived for ${workspaceDirName}`);
  }

  const bootstrapResources =
    override.includeBootstrapResources === true
      ? await loadBootstrapResources(workspaceDir)
      : undefined;

  const { companyLogoUrl } = await resolveStaticWorkspaceBrandingUrls({
    assetRoot: path.join(workspaceDir, 'assets'),
    vanitySubdomains,
    fallbackCompanyLogoUrl:
      typeof override.companyLogoUrl === 'string' && override.companyLogoUrl.trim().length > 0
        ? override.companyLogoUrl.trim()
        : typeof metadata.companyLogoUrl === 'string' && metadata.companyLogoUrl.trim().length > 0
          ? metadata.companyLogoUrl.trim()
          : undefined,
  });

  const workspaceEntry = {
    workspaceKey: workspaceDirName,
    workspaceId,
    ...(Array.isArray(metadata.deviceAssignments)
      ? {
          deviceAssignments: enrollEmployeePublicKeys(
            metadata.deviceAssignments,
            employeeKeyRegistry
          ),
        }
      : {}),
    ...(Array.isArray(metadata.employeeTeams) ? { employeeTeams: metadata.employeeTeams } : {}),
    ...(Array.isArray(metadata.employeeProfiles)
      ? { employeeProfiles: metadata.employeeProfiles }
      : {}),
    ...(Array.isArray(metadata.retiredEmployeeDeviceIds)
      ? { retiredEmployeeDeviceIds: metadata.retiredEmployeeDeviceIds }
      : {}),
    vanitySubdomains,
    slug: metadata.slug,
    displayName: metadata.displayName,
    ...(typeof metadata.taskIdPrefix === 'string' && metadata.taskIdPrefix.trim().length > 0
      ? { taskIdPrefix: metadata.taskIdPrefix.trim() }
      : {}),
    companyId: metadata.companyId,
    companyName: metadata.companyName,
    ...(companyLogoUrl ? { companyLogoUrl } : {}),
    ...(typeof metadata.primaryAssistantAgentId === 'string' &&
    metadata.primaryAssistantAgentId.trim().length > 0
      ? { primaryAssistantAgentId: metadata.primaryAssistantAgentId.trim() }
      : {}),
    ...(typeof metadata.primaryAssistantName === 'string' &&
    metadata.primaryAssistantName.trim().length > 0
      ? { primaryAssistantName: metadata.primaryAssistantName.trim() }
      : {}),
    ...(typeof metadata.primaryAssistantShortDescription === 'string' &&
    metadata.primaryAssistantShortDescription.trim().length > 0
      ? {
          primaryAssistantShortDescription: metadata.primaryAssistantShortDescription.trim(),
        }
      : {}),
    ...(Array.isArray(metadata.primaryAssistantExamplePhrases) &&
    metadata.primaryAssistantExamplePhrases.length > 0
      ? {
          primaryAssistantExamplePhrases: uniqueStrings(metadata.primaryAssistantExamplePhrases),
        }
      : {}),
    ...(metadata.websiteBranding ? { websiteBranding: metadata.websiteBranding } : {}),
    ...(metadata.runtime && typeof metadata.runtime === 'object'
      ? { runtimeConfig: metadata.runtime }
      : {}),
    ...(Array.isArray(override.remoteAccessAllowedEmailPatterns) &&
    override.remoteAccessAllowedEmailPatterns.length > 0
      ? {
          remoteAccessAllowedEmailPatterns: override.remoteAccessAllowedEmailPatterns,
        }
      : Array.isArray(metadata.remoteAccessAllowedEmailPatterns) &&
          metadata.remoteAccessAllowedEmailPatterns.length > 0
        ? {
            remoteAccessAllowedEmailPatterns: metadata.remoteAccessAllowedEmailPatterns,
          }
        : {}),
    ...(override.isDemoComputer === true ? { isDemoComputer: true } : {}),
    ...(bootstrapResources ? { bootstrapResources } : {}),
  };

  const companyEntry = {
    companyId: metadata.companyId,
    companyName: metadata.companyName,
    ...(companyLogoUrl ? { companyLogoUrl } : {}),
  };

  return {
    workspaceEntry,
    companyEntry,
  };
};

const buildStandaloneWorkspaceEntry = async config => {
  const { defaultsRoot, metadata } = await loadStandaloneWorkspaceMetadata(config);
  const workspaceId = buildPinnedWorkspaceId(
    typeof metadata.slug === 'string' ? metadata.slug : config.fallbackSlug,
    typeof metadata.companyId === 'string' ? metadata.companyId : config.fallbackSlug,
    typeof config.workspaceId === 'string' ? config.workspaceId : null
  );
  const vanitySubdomains = uniqueStrings(
    config.disableVanitySubdomains === true
      ? []
      : Array.isArray(config.vanitySubdomains) && config.vanitySubdomains.length > 0
        ? config.vanitySubdomains.map(normalizeToken)
        : [
            metadata.slug,
            metadata.displayName,
            metadata.companyName,
            metadata.companyId,
            ...(Array.isArray(config.aliasHints) ? config.aliasHints : []),
          ].map(normalizeToken)
  );
  if (vanitySubdomains.length === 0 && config.disableVanitySubdomains !== true) {
    throw new Error(
      `No vanity subdomains could be derived for standalone workspace ${config.packageDirName}`
    );
  }
  const bootstrapResources = config.includeBootstrapResources
    ? await loadBootstrapResources(defaultsRoot)
    : undefined;
  const { companyLogoUrl } = await resolveStaticWorkspaceBrandingUrls({
    assetRoot: path.join(defaultsRoot, 'assets'),
    vanitySubdomains,
    fallbackCompanyLogoUrl: metadata.companyLogoUrl,
  });
  return {
    workspaceEntry: {
      workspaceKey: config.packageDirName,
      workspaceId,
      ...(Array.isArray(metadata.deviceAssignments)
        ? {
            deviceAssignments: enrollEmployeePublicKeys(
              metadata.deviceAssignments,
              employeeKeyRegistry
            ),
          }
        : {}),
      ...(Array.isArray(metadata.employeeTeams) ? { employeeTeams: metadata.employeeTeams } : {}),
      ...(Array.isArray(metadata.employeeProfiles)
        ? { employeeProfiles: metadata.employeeProfiles }
        : {}),
      ...(Array.isArray(metadata.retiredEmployeeDeviceIds)
        ? { retiredEmployeeDeviceIds: metadata.retiredEmployeeDeviceIds }
        : {}),
      vanitySubdomains,
      slug: metadata.slug,
      displayName: metadata.displayName,
      ...(typeof metadata.taskIdPrefix === 'string' && metadata.taskIdPrefix.trim().length > 0
        ? { taskIdPrefix: metadata.taskIdPrefix.trim() }
        : {}),
      companyId: metadata.companyId,
      companyName: metadata.companyName,
      ...(companyLogoUrl ? { companyLogoUrl } : {}),
      ...(typeof metadata.primaryAssistantAgentId === 'string' &&
      metadata.primaryAssistantAgentId.trim().length > 0
        ? { primaryAssistantAgentId: metadata.primaryAssistantAgentId.trim() }
        : {}),
      ...(typeof metadata.primaryAssistantName === 'string' &&
      metadata.primaryAssistantName.trim().length > 0
        ? { primaryAssistantName: metadata.primaryAssistantName.trim() }
        : {}),
      ...(typeof metadata.primaryAssistantShortDescription === 'string' &&
      metadata.primaryAssistantShortDescription.trim().length > 0
        ? {
            primaryAssistantShortDescription: metadata.primaryAssistantShortDescription.trim(),
          }
        : {}),
      ...(Array.isArray(metadata.primaryAssistantExamplePhrases) &&
      metadata.primaryAssistantExamplePhrases.length > 0
        ? {
            primaryAssistantExamplePhrases: uniqueStrings(metadata.primaryAssistantExamplePhrases),
          }
        : {}),
      ...(metadata.runtime && typeof metadata.runtime === 'object'
        ? { runtimeConfig: metadata.runtime }
        : {}),
      remoteAccessAllowedEmailPatterns:
        Array.isArray(config.remoteAccessAllowedEmailPatterns) &&
        config.remoteAccessAllowedEmailPatterns.length > 0
          ? config.remoteAccessAllowedEmailPatterns
          : metadata.remoteAccessAllowedEmailPatterns,
      ...(bootstrapResources ? { bootstrapResources } : {}),
    },
    companyEntry: {
      companyId: metadata.companyId,
      companyName: metadata.companyName,
      ...(companyLogoUrl ? { companyLogoUrl } : {}),
    },
  };
};

const withBundledCompanyLogo = async entry => {
  const companyLogoUrl = await resolveBundledCompanyAssetUrl(entry.vanitySubdomains);
  return {
    ...entry,
    ...(companyLogoUrl ? { companyLogoUrl } : {}),
  };
};

const main = async () => {
  const workspaceDirNames = (await fs.readdir(ENTERPRISE_WORKSPACES_ROOT, { withFileTypes: true }))
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort((left, right) => left.localeCompare(right));

  const workspaceEntries = [];
  const companyEntries = [];
  const workspaceIdByVanityToken = {};

  for (const workspaceDirName of workspaceDirNames) {
    const resolved = await buildWorkspaceEntry(workspaceDirName);
    if (!resolved) {
      continue;
    }
    workspaceEntries.push(resolved.workspaceEntry);
    companyEntries.push(resolved.companyEntry);
    for (const token of resolved.workspaceEntry.vanitySubdomains) {
      if (
        workspaceIdByVanityToken[token] &&
        workspaceIdByVanityToken[token] !== resolved.workspaceEntry.workspaceId
      ) {
        throw new Error(
          `Duplicate vanity token "${token}" for ${resolved.workspaceEntry.workspaceId} and ${workspaceIdByVanityToken[token]}`
        );
      }
      workspaceIdByVanityToken[token] = resolved.workspaceEntry.workspaceId;
    }
  }

  for (const config of STANDALONE_WORKSPACES) {
    const resolved = await buildStandaloneWorkspaceEntry(config);
    workspaceEntries.push(resolved.workspaceEntry);
    companyEntries.push(resolved.companyEntry);
    for (const token of resolved.workspaceEntry.vanitySubdomains) {
      if (
        workspaceIdByVanityToken[token] &&
        workspaceIdByVanityToken[token] !== resolved.workspaceEntry.workspaceId
      ) {
        throw new Error(
          `Duplicate vanity token "${token}" for ${resolved.workspaceEntry.workspaceId} and ${workspaceIdByVanityToken[token]}`
        );
      }
      workspaceIdByVanityToken[token] = resolved.workspaceEntry.workspaceId;
    }
  }

  const dedupedCompanyEntries = uniqueStrings(companyEntries.map(entry => entry.companyId)).map(
    companyId => {
      const match = companyEntries.find(entry => entry.companyId === companyId);
      return match;
    }
  );

  const output = {
    companies: dedupedCompanyEntries,
    workspaces: workspaceEntries,
    workspaceIdByVanityToken,
  };

  const serializedOutput = `${JSON.stringify(output, null, 2)}\n`;
  let existingOutput = null;
  try {
    existingOutput = await fs.readFile(OUTPUT_PATH, 'utf8');
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      throw error;
    }
  }
  if (existingOutput === serializedOutput) {
    console.log(
      `Enterprise workspace snapshot already current (${workspaceEntries.length} entries): ${OUTPUT_PATH}`
    );
    return;
  }

  const temporaryOutputPath = `${OUTPUT_PATH}.${process.pid}.tmp`;
  try {
    await fs.writeFile(temporaryOutputPath, serializedOutput, 'utf8');
    await fs.rename(temporaryOutputPath, OUTPUT_PATH);
  } finally {
    await fs.rm(temporaryOutputPath, { force: true });
  }
  console.log(`Updated ${workspaceEntries.length} workspace entries at ${OUTPUT_PATH}`);
};

await main();
