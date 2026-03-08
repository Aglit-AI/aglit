import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertExportSanity } from '../../template-aglit/scripts/export-sanity-checks.ts';
import { HANDSHAKE_AGLIT_PACKAGE } from '../dist/src/manifest.js';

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

  const { resources } = HANDSHAKE_AGLIT_PACKAGE;
  const primaryAssistant = resources.agents.find(
    agent => agent.id === HANDSHAKE_AGLIT_PACKAGE.primaryAssistantAgentId
  );

  await assertExportSanity({
    packageRoot: path.resolve(__dirname, '..'),
    packageName: HANDSHAKE_AGLIT_PACKAGE.slug,
    companyLogoUrl: HANDSHAKE_AGLIT_PACKAGE.companyLogoUrl,
    primaryAssistantAgentId: HANDSHAKE_AGLIT_PACKAGE.primaryAssistantAgentId,
    primaryAssistantName: HANDSHAKE_AGLIT_PACKAGE.primaryAssistantName,
    resources,
  });

  await writeJson(path.join(outputRoot, 'metadata.json'), {
    generatedAt: new Date().toISOString(),
    slug: HANDSHAKE_AGLIT_PACKAGE.slug,
    displayName: HANDSHAKE_AGLIT_PACKAGE.displayName,
    companyId: HANDSHAKE_AGLIT_PACKAGE.companyId,
    companyName: HANDSHAKE_AGLIT_PACKAGE.companyName,
    companyLogoUrl: HANDSHAKE_AGLIT_PACKAGE.companyLogoUrl,
    organizationId: HANDSHAKE_AGLIT_PACKAGE.organizationId,
    organizationName: HANDSHAKE_AGLIT_PACKAGE.organizationName,
    teamId: HANDSHAKE_AGLIT_PACKAGE.teamId,
    teamName: HANDSHAKE_AGLIT_PACKAGE.teamName,
    primaryAssistantAgentId: HANDSHAKE_AGLIT_PACKAGE.primaryAssistantAgentId,
    primaryAssistantName: HANDSHAKE_AGLIT_PACKAGE.primaryAssistantName,
    ...(typeof HANDSHAKE_AGLIT_PACKAGE.primaryAssistantShortDescription === 'string' &&
    HANDSHAKE_AGLIT_PACKAGE.primaryAssistantShortDescription.trim().length > 0
      ? {
          primaryAssistantShortDescription:
            HANDSHAKE_AGLIT_PACKAGE.primaryAssistantShortDescription.trim(),
        }
      : typeof primaryAssistant?.shortDescription === 'string' &&
          primaryAssistant.shortDescription.trim().length > 0
        ? { primaryAssistantShortDescription: primaryAssistant.shortDescription.trim() }
        : typeof primaryAssistant?.description === 'string' &&
            primaryAssistant.description.trim().length > 0
          ? { primaryAssistantShortDescription: primaryAssistant.description.trim() }
          : {}),
    ...(Array.isArray(HANDSHAKE_AGLIT_PACKAGE.primaryAssistantExamplePhrases) &&
    HANDSHAKE_AGLIT_PACKAGE.primaryAssistantExamplePhrases.length > 0
      ? {
          primaryAssistantExamplePhrases: HANDSHAKE_AGLIT_PACKAGE.primaryAssistantExamplePhrases,
        }
      : {}),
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
  await writeJson(
    path.join(outputRoot, 'tasks/tasks.json'),
    resources.tasks.map(task => task.task)
  );

  console.log(
    JSON.stringify(
      {
        ok: true,
        slug: HANDSHAKE_AGLIT_PACKAGE.slug,
        outputRoot,
      },
      null,
      2
    )
  );
}

void run();
