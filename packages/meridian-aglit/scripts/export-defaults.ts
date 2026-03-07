import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MERIDIAN_AGLIT_PACKAGE } from '../dist/src/manifest.js';
import { MERIDIAN_SKILLS } from '../dist/src/skills/index.js';
import { assertExportSanity } from '../../template-aglit/scripts/export-sanity-checks.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(value, null, 2), 'utf8');
}

async function run(): Promise<void> {
  const outputRootArg = process.argv[2];
  const outputRoot = outputRootArg
    ? path.resolve(process.cwd(), outputRootArg)
    : path.resolve(__dirname, '../dist/defaults');

  const { resources } = MERIDIAN_AGLIT_PACKAGE;
  const primaryAssistant = resources.agents.find(
    agent => agent.id === MERIDIAN_AGLIT_PACKAGE.primaryAssistantAgentId
  );
  await assertExportSanity({
    packageRoot: path.resolve(__dirname, '..'),
    packageName: MERIDIAN_AGLIT_PACKAGE.slug,
    companyLogoUrl: MERIDIAN_AGLIT_PACKAGE.companyLogoUrl,
    primaryAssistantAgentId: MERIDIAN_AGLIT_PACKAGE.primaryAssistantAgentId,
    primaryAssistantName: MERIDIAN_AGLIT_PACKAGE.primaryAssistantName,
    resources,
  });

  await writeJson(path.join(outputRoot, 'metadata.json'), {
    generatedAt: new Date().toISOString(),
    slug: MERIDIAN_AGLIT_PACKAGE.slug,
    displayName: MERIDIAN_AGLIT_PACKAGE.displayName,
    companyId: MERIDIAN_AGLIT_PACKAGE.companyId,
    companyName: MERIDIAN_AGLIT_PACKAGE.companyName,
    primaryAssistantAgentId: MERIDIAN_AGLIT_PACKAGE.primaryAssistantAgentId,
    primaryAssistantName: MERIDIAN_AGLIT_PACKAGE.primaryAssistantName,
    ...(MERIDIAN_AGLIT_PACKAGE.organizationId
      ? { organizationId: MERIDIAN_AGLIT_PACKAGE.organizationId }
      : {}),
    ...(MERIDIAN_AGLIT_PACKAGE.organizationName
      ? { organizationName: MERIDIAN_AGLIT_PACKAGE.organizationName }
      : {}),
    ...(MERIDIAN_AGLIT_PACKAGE.teamId ? { teamId: MERIDIAN_AGLIT_PACKAGE.teamId } : {}),
    ...(MERIDIAN_AGLIT_PACKAGE.teamName ? { teamName: MERIDIAN_AGLIT_PACKAGE.teamName } : {}),
    ...(MERIDIAN_AGLIT_PACKAGE.companyLogoUrl
      ? { companyLogoUrl: MERIDIAN_AGLIT_PACKAGE.companyLogoUrl }
      : {}),
    ...(typeof MERIDIAN_AGLIT_PACKAGE.primaryAssistantShortDescription === 'string' &&
    MERIDIAN_AGLIT_PACKAGE.primaryAssistantShortDescription.trim().length > 0
      ? {
          primaryAssistantShortDescription:
            MERIDIAN_AGLIT_PACKAGE.primaryAssistantShortDescription.trim(),
        }
      : typeof primaryAssistant?.shortDescription === 'string' &&
          primaryAssistant.shortDescription.trim().length > 0
        ? { primaryAssistantShortDescription: primaryAssistant.shortDescription.trim() }
        : typeof primaryAssistant?.description === 'string' &&
            primaryAssistant.description.trim().length > 0
          ? { primaryAssistantShortDescription: primaryAssistant.description.trim() }
          : {}),
    ...(Array.isArray(MERIDIAN_AGLIT_PACKAGE.primaryAssistantExamplePhrases) &&
    MERIDIAN_AGLIT_PACKAGE.primaryAssistantExamplePhrases.length > 0
      ? {
          primaryAssistantExamplePhrases: MERIDIAN_AGLIT_PACKAGE.primaryAssistantExamplePhrases,
        }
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
    version: MERIDIAN_AGLIT_PACKAGE.version,
    counts: {
      agents: resources.agents.length,
      browserProfiles: resources.browserProfiles.length,
      terminalProfiles: resources.containerProfiles.length,
      desktopAppProfiles: resources.desktopAppProfiles.length,
      customTools: resources.customTools.length,
      tasks: resources.tasks.length,
      skills: MERIDIAN_SKILLS.length,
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
  await writeJson(path.join(outputRoot, 'skills/skills.json'), MERIDIAN_SKILLS);
  await writeJson(path.join(outputRoot, 'widgets/widgets.json'), resources.widgets || []);
  await writeJson(
    path.join(outputRoot, 'tasks/tasks.json'),
    resources.tasks.map(task => task.task)
  );

  console.log(
    JSON.stringify(
      {
        ok: true,
        slug: MERIDIAN_AGLIT_PACKAGE.slug,
        outputRoot,
      },
      null,
      2
    )
  );
}

void run();
