import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGLIT_AGLIT_PACKAGE } from '../dist/src/manifest.js';
import { AGLIT_SKILLS } from '../dist/src/skills/index.js';
import {
  AGLIT_MANAGED_DEVICE_CANARY_PRD_PLACEHOLDER,
  AGLIT_MANAGED_DEVICE_CANARY_PRD_TASK_ID,
} from '../dist/src/tasks/aglit-tasks.js';
import { assertExportSanity } from '../../template-workspace/scripts/export-sanity-checks.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..', '..');

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(value, null, 2), 'utf8');
}

async function copyDirectoryIfExists(sourceDir: string, targetDir: string): Promise<void> {
  try {
    const stat = await fs.stat(sourceDir);
    if (!stat.isDirectory()) {
      return;
    }
  } catch {
    return;
  }
  await fs.mkdir(path.dirname(targetDir), { recursive: true });
  try {
    await fs.cp(sourceDir, targetDir, { recursive: true, force: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
    await fs.rm(targetDir, { recursive: true, force: true });
    await fs.cp(sourceDir, targetDir, { recursive: true, force: true });
  }
}

async function readManagedDeviceCanaryPrd(): Promise<string> {
  const prdPath = path.join(repoRoot, 'PRD.md');
  const prd = await fs.readFile(prdPath, 'utf8');
  const trimmed = prd.trim();
  if (!trimmed) {
    throw new Error(`Managed-device canary PRD is empty: ${prdPath}`);
  }
  return [
    'Run the Aglit managed-device canary exactly as defined below.',
    '',
    'Important execution rules:',
    '- Treat this PRD content as the source of truth for the task.',
    '- Start by launching or selecting the Aglit App/workspace through the normal product UI.',
    '- Run production web and production mobile first.',
    '- Use local desktop/mobile dev only to debug production failures.',
    '- End with the required summary and feature evidence tables from the PRD.',
    '',
    '--- BEGIN PRD.md ---',
    trimmed,
    '--- END PRD.md ---',
  ].join('\n');
}

async function buildExportResources(): Promise<typeof AGLIT_AGLIT_PACKAGE.resources> {
  const resources = JSON.parse(
    JSON.stringify(AGLIT_AGLIT_PACKAGE.resources)
  ) as typeof AGLIT_AGLIT_PACKAGE.resources;
  const prdTask = resources.tasks.find(task => task.id === AGLIT_MANAGED_DEVICE_CANARY_PRD_TASK_ID);
  if (!prdTask) {
    throw new Error(
      `Missing PRD-backed managed-device canary task: ${AGLIT_MANAGED_DEVICE_CANARY_PRD_TASK_ID}`
    );
  }
  const args = prdTask.task.sequence.tool.config.arguments as Record<string, unknown>;
  if (args.message !== AGLIT_MANAGED_DEVICE_CANARY_PRD_PLACEHOLDER) {
    throw new Error(
      'PRD-backed managed-device canary task message must use the export placeholder.'
    );
  }
  args.message = await readManagedDeviceCanaryPrd();
  return resources;
}

async function run(): Promise<void> {
  const outputRootArg = process.argv[2];
  const outputRoot = outputRootArg
    ? path.resolve(process.cwd(), outputRootArg)
    : path.resolve(__dirname, '../dist/defaults');

  const resources = await buildExportResources();
  const primaryAssistant = resources.agents.find(
    agent => agent.id === AGLIT_AGLIT_PACKAGE.primaryAssistantAgentId
  );
  await assertExportSanity({
    packageRoot: path.resolve(__dirname, '..'),
    packageName: AGLIT_AGLIT_PACKAGE.slug,
    companyLogoUrl: AGLIT_AGLIT_PACKAGE.companyLogoUrl,
    primaryAssistantAgentId: AGLIT_AGLIT_PACKAGE.primaryAssistantAgentId,
    primaryAssistantName: AGLIT_AGLIT_PACKAGE.primaryAssistantName,
    resources,
  });

  await writeJson(path.join(outputRoot, 'metadata.json'), {
    generatedAt: new Date().toISOString(),
    slug: AGLIT_AGLIT_PACKAGE.slug,
    displayName: AGLIT_AGLIT_PACKAGE.displayName,
    ...(AGLIT_AGLIT_PACKAGE.taskIdPrefix ? { taskIdPrefix: AGLIT_AGLIT_PACKAGE.taskIdPrefix } : {}),
    companyId: AGLIT_AGLIT_PACKAGE.companyId,
    companyName: AGLIT_AGLIT_PACKAGE.companyName,
    primaryAssistantAgentId: AGLIT_AGLIT_PACKAGE.primaryAssistantAgentId,
    primaryAssistantName: AGLIT_AGLIT_PACKAGE.primaryAssistantName,
    ...(typeof AGLIT_AGLIT_PACKAGE.primaryAssistantShortDescription === 'string' &&
    AGLIT_AGLIT_PACKAGE.primaryAssistantShortDescription.trim().length > 0
      ? {
          primaryAssistantShortDescription:
            AGLIT_AGLIT_PACKAGE.primaryAssistantShortDescription.trim(),
        }
      : typeof primaryAssistant?.shortDescription === 'string' &&
          primaryAssistant.shortDescription.trim().length > 0
        ? { primaryAssistantShortDescription: primaryAssistant.shortDescription.trim() }
        : typeof primaryAssistant?.description === 'string' &&
            primaryAssistant.description.trim().length > 0
          ? { primaryAssistantShortDescription: primaryAssistant.description.trim() }
          : {}),
    ...(Array.isArray(AGLIT_AGLIT_PACKAGE.primaryAssistantExamplePhrases) &&
    AGLIT_AGLIT_PACKAGE.primaryAssistantExamplePhrases.length > 0
      ? { primaryAssistantExamplePhrases: AGLIT_AGLIT_PACKAGE.primaryAssistantExamplePhrases }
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
    ...(AGLIT_AGLIT_PACKAGE.organizationId
      ? { organizationId: AGLIT_AGLIT_PACKAGE.organizationId }
      : {}),
    ...(AGLIT_AGLIT_PACKAGE.organizationName
      ? { organizationName: AGLIT_AGLIT_PACKAGE.organizationName }
      : {}),
    ...(AGLIT_AGLIT_PACKAGE.teamId ? { teamId: AGLIT_AGLIT_PACKAGE.teamId } : {}),
    ...(AGLIT_AGLIT_PACKAGE.teamName ? { teamName: AGLIT_AGLIT_PACKAGE.teamName } : {}),
    ...(AGLIT_AGLIT_PACKAGE.companyLogoUrl
      ? { companyLogoUrl: AGLIT_AGLIT_PACKAGE.companyLogoUrl }
      : {}),
    ...(AGLIT_AGLIT_PACKAGE.runtime ? { runtime: AGLIT_AGLIT_PACKAGE.runtime } : {}),
    ...(Array.isArray(resources.agentOverrides) && resources.agentOverrides.length > 0
      ? { resources: { agentOverrides: resources.agentOverrides } }
      : {}),
    version: AGLIT_AGLIT_PACKAGE.version,
    counts: {
      agents: resources.agents.length,
      browserProfiles: resources.browserProfiles.length,
      terminalProfiles: resources.containerProfiles.length,
      desktopAppProfiles: resources.desktopAppProfiles.length,
      customTools: resources.customTools.length,
      tasks: resources.tasks.length,
      skills: AGLIT_SKILLS.length,
      widgets: Array.isArray(resources.widgets) ? resources.widgets.length : 0,
      agentOverrides: Array.isArray(resources.agentOverrides) ? resources.agentOverrides.length : 0,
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
  await writeJson(path.join(outputRoot, 'skills/skills.json'), AGLIT_SKILLS);
  await writeJson(path.join(outputRoot, 'widgets/widgets.json'), resources.widgets || []);
  await writeJson(path.join(outputRoot, 'tasks/tasks.json'), resources.tasks);
  await copyDirectoryIfExists(
    path.resolve(__dirname, '../assets'),
    path.join(outputRoot, 'assets')
  );
  await copyDirectoryIfExists(
    path.resolve(__dirname, '../runtime-scripts'),
    path.join(outputRoot, 'scripts')
  );

  console.log(
    JSON.stringify(
      {
        ok: true,
        slug: AGLIT_AGLIT_PACKAGE.slug,
        outputRoot,
      },
      null,
      2
    )
  );
}

void run();
