import { withRootWorkspaceSkills } from '@aglit-ai/root-workspace';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGLIT_AGLIT_PACKAGE } from '@aglit-ai/aglit-workspace';
import { assertExportSanity } from '../../../scripts/workspaces/export-sanity-checks.mjs';
import { enrollEmployeePublicKeys } from '../../../scripts/workspaces/enroll-employee-public-keys.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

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

async function buildExportResources(): Promise<typeof AGLIT_AGLIT_PACKAGE.resources> {
  const resources = JSON.parse(
    JSON.stringify(AGLIT_AGLIT_PACKAGE.resources)
  ) as typeof AGLIT_AGLIT_PACKAGE.resources;
  resources.skills = withRootWorkspaceSkills(resources.skills);
  return resources;
}

async function run(): Promise<void> {
  const outputRootArg = process.argv[2];
  const outputRoot = outputRootArg
    ? path.resolve(process.cwd(), outputRootArg)
    : path.resolve(__dirname, '../dist/defaults');

  const resources = await buildExportResources();
  const registry = JSON.parse(
    await fs.readFile(
      path.resolve(__dirname, '../../public-api/src/worker/managed-device-registry.json'),
      'utf8'
    )
  );
  resources.deviceAssignments = enrollEmployeePublicKeys(
    resources.deviceAssignments ?? [],
    registry
  );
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
    workspaceId: AGLIT_AGLIT_PACKAGE.workspaceId,
    slug: AGLIT_AGLIT_PACKAGE.slug,
    displayName: AGLIT_AGLIT_PACKAGE.displayName,
    ...(AGLIT_AGLIT_PACKAGE.taskIdPrefix ? { taskIdPrefix: AGLIT_AGLIT_PACKAGE.taskIdPrefix } : {}),
    companyId: AGLIT_AGLIT_PACKAGE.companyId,
    companyName: AGLIT_AGLIT_PACKAGE.companyName,
    employeeProfiles: resources.agents.map(agent => ({
      id: agent.id,
      shortDescription: agent.shortDescription,
      examplePhrases: agent.examplePhrases?.map(entry =>
        typeof entry === 'string' ? entry : entry.phrase
      ),
    })),
    retiredEmployeeDeviceIds: AGLIT_AGLIT_PACKAGE.resources.retiredEmployeeDeviceIds ?? [],
    employeeTeams: AGLIT_AGLIT_PACKAGE.resources.employeeTeams ?? [],
    toolHints: AGLIT_AGLIT_PACKAGE.resources.toolHints ?? [],
    workspaceMemories: AGLIT_AGLIT_PACKAGE.resources.workspaceMemories ?? [],
    employeeIds: AGLIT_AGLIT_PACKAGE.resources.employeeIds ?? [],
    retiredTaskIds: AGLIT_AGLIT_PACKAGE.resources.retiredTaskIds ?? [],
    deviceAssignments: resources.deviceAssignments ?? [],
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
        ? {
            primaryAssistantShortDescription: primaryAssistant.shortDescription.trim(),
          }
        : typeof primaryAssistant?.description === 'string' &&
            primaryAssistant.description.trim().length > 0
          ? {
              primaryAssistantShortDescription: primaryAssistant.description.trim(),
            }
          : {}),
    ...(Array.isArray(AGLIT_AGLIT_PACKAGE.primaryAssistantExamplePhrases) &&
    AGLIT_AGLIT_PACKAGE.primaryAssistantExamplePhrases.length > 0
      ? {
          primaryAssistantExamplePhrases: AGLIT_AGLIT_PACKAGE.primaryAssistantExamplePhrases,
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
    counts: {
      agents: resources.agents.length,
      browserProfiles: resources.browserProfiles.length,
      terminalProfiles: resources.containerProfiles.length,
      desktopAppProfiles: resources.desktopAppProfiles.length,
      customTools: resources.customTools.length,
      tasks: resources.tasks.length,
      skills: resources.skills.length,
      widgets: Array.isArray(resources.widgets) ? resources.widgets.length : 0,
      agentOverrides: 0,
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
  await writeJson(path.join(outputRoot, 'skills/skills.json'), resources.skills);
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
