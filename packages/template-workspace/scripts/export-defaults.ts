import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PACKAGE_MANIFEST } from '@aglit-ai/template-workspace';
import { assertExportSanity } from './export-sanity-checks.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const EMAIL_EXACT_PATTERN_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_DOMAIN_WILDCARD_RE = /^\*@[a-z0-9.-]+\.[a-z]{2,}$/i;
const COMPANY_DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(value, null, 2), 'utf8');
}

function normalizeRemoteAccessAllowedEmailPatterns(value: unknown, companyId: string): string[] {
  const unique = new Set<string>();
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry !== 'string') {
        continue;
      }
      const normalized = entry.trim().toLowerCase();
      if (!normalized) {
        continue;
      }
      if (!EMAIL_EXACT_PATTERN_RE.test(normalized) && !EMAIL_DOMAIN_WILDCARD_RE.test(normalized)) {
        continue;
      }
      unique.add(normalized);
    }
  }

  if (unique.size === 0) {
    const normalizedCompanyId = companyId.trim().toLowerCase();
    if (COMPANY_DOMAIN_RE.test(normalizedCompanyId)) {
      unique.add(`*@${normalizedCompanyId}`);
    }
  }

  return Array.from(unique);
}

async function run(): Promise<void> {
  const outputRootArg = process.argv[2];
  const outputRoot = outputRootArg
    ? path.resolve(process.cwd(), outputRootArg)
    : path.resolve(__dirname, '../dist/defaults');

  const { resources } = PACKAGE_MANIFEST;
  const primaryAssistant = resources.agents.find(
    agent => agent.id === PACKAGE_MANIFEST.primaryAssistantEmployeeId
  );
  await assertExportSanity({
    packageRoot: path.resolve(__dirname, '..'),
    packageName: PACKAGE_MANIFEST.slug,
    companyLogoUrl: PACKAGE_MANIFEST.companyLogoUrl,
    primaryAssistantEmployeeId: PACKAGE_MANIFEST.primaryAssistantEmployeeId,
    primaryAssistantName: PACKAGE_MANIFEST.primaryAssistantName,
    resources,
  });

  await writeJson(path.join(outputRoot, 'metadata.json'), {
    generatedAt: new Date().toISOString(),
    workspaceId: PACKAGE_MANIFEST.workspaceId,
    slug: PACKAGE_MANIFEST.slug,
    displayName: PACKAGE_MANIFEST.displayName,
    companyId: PACKAGE_MANIFEST.companyId,
    companyName: PACKAGE_MANIFEST.companyName,
    remoteAccessAllowedEmailPatterns: normalizeRemoteAccessAllowedEmailPatterns(
      PACKAGE_MANIFEST.remoteAccessAllowedEmailPatterns,
      PACKAGE_MANIFEST.companyId
    ),
    primaryAssistantEmployeeId: PACKAGE_MANIFEST.primaryAssistantEmployeeId,
    primaryAssistantName: PACKAGE_MANIFEST.primaryAssistantName,
    ...(typeof PACKAGE_MANIFEST.primaryAssistantShortDescription === 'string' &&
    PACKAGE_MANIFEST.primaryAssistantShortDescription.trim().length > 0
      ? {
          primaryAssistantShortDescription:
            PACKAGE_MANIFEST.primaryAssistantShortDescription.trim(),
        }
      : typeof primaryAssistant?.shortDescription === 'string' &&
          primaryAssistant.shortDescription.trim().length > 0
        ? { primaryAssistantShortDescription: primaryAssistant.shortDescription.trim() }
        : typeof primaryAssistant?.description === 'string' &&
            primaryAssistant.description.trim().length > 0
          ? { primaryAssistantShortDescription: primaryAssistant.description.trim() }
          : {}),
    ...(Array.isArray(PACKAGE_MANIFEST.primaryAssistantExamplePhrases) &&
    PACKAGE_MANIFEST.primaryAssistantExamplePhrases.length > 0
      ? { primaryAssistantExamplePhrases: PACKAGE_MANIFEST.primaryAssistantExamplePhrases }
      : Array.isArray(primaryAssistant?.examplePhrases) &&
          primaryAssistant.examplePhrases.length > 0
        ? {
            primaryAssistantExamplePhrases: primaryAssistant.examplePhrases
              .map(example => example?.phrase)
              .filter(
                (phrase): phrase is string => typeof phrase === 'string' && phrase.trim().length > 0
              ),
          }
        : {}),
    ...(PACKAGE_MANIFEST.organizationId ? { organizationId: PACKAGE_MANIFEST.organizationId } : {}),
    ...(PACKAGE_MANIFEST.organizationName
      ? { organizationName: PACKAGE_MANIFEST.organizationName }
      : {}),
    ...(PACKAGE_MANIFEST.teamId ? { teamId: PACKAGE_MANIFEST.teamId } : {}),
    ...(PACKAGE_MANIFEST.teamName ? { teamName: PACKAGE_MANIFEST.teamName } : {}),
    ...(PACKAGE_MANIFEST.companyLogoUrl ? { companyLogoUrl: PACKAGE_MANIFEST.companyLogoUrl } : {}),
    ...(PACKAGE_MANIFEST.runtime ? { runtime: PACKAGE_MANIFEST.runtime } : {}),
    counts: {
      agents: resources.agents.length,
      browserProfiles: resources.browserProfiles.length,
      terminalProfiles: resources.containerProfiles.length,
      desktopAppProfiles: resources.desktopAppProfiles.length,
      customTools: resources.customTools.length,
      tasks: resources.tasks.length,
      widgets: Array.isArray(resources.widgets) ? resources.widgets.length : 0,
    },
  });

  await writeJson(path.join(outputRoot, 'agents/user-agents.json'), resources.agents);
  await writeJson(
    path.join(outputRoot, 'browsers/browser-profiles.json'),
    resources.browserProfiles
  );
  await writeJson(
    path.join(outputRoot, 'terminals/terminal-profiles.json'),
    resources.containerProfiles
  );
  await writeJson(
    path.join(outputRoot, 'desktop-apps/desktop-app-profiles.json'),
    resources.desktopAppProfiles
  );
  await writeJson(path.join(outputRoot, 'tools/custom-tools.json'), resources.customTools);
  await writeJson(path.join(outputRoot, 'widgets/widgets.json'), resources.widgets || []);
  await writeJson(path.join(outputRoot, 'tasks/tasks.json'), resources.tasks);

  console.log(
    JSON.stringify(
      {
        ok: true,
        slug: PACKAGE_MANIFEST.slug,
        outputRoot,
      },
      null,
      2
    )
  );
}

void run();
