import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEFAULT_WORKSPACE_PACKAGE } from '../dist/src/manifest.js';
import { assertExportSanity } from '../../template-workspace/scripts/export-sanity-checks.ts';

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
  await fs.cp(sourceDir, targetDir, { recursive: true, force: true });
}

async function removeDeployArtifacts(distRoot: string): Promise<void> {
  const deployOnlyPaths = ['archives', 'tmp-kv'];

  await Promise.all(
    deployOnlyPaths.map(async entry => {
      const targetPath = path.join(distRoot, entry);
      await fs.rm(targetPath, { recursive: true, force: true });
    })
  );
}

async function run(): Promise<void> {
  const outputRootArg = process.argv[2];
  const outputRoot = outputRootArg
    ? path.resolve(process.cwd(), outputRootArg)
    : path.resolve(__dirname, '../dist/defaults');
  const distRoot = path.resolve(__dirname, '../dist');

  // Keep deploy-only archives/KV temp files out of regular build output so the
  // desktop package does not accidentally ship multi-GB publish artifacts.
  await removeDeployArtifacts(distRoot);

  const { resources } = DEFAULT_WORKSPACE_PACKAGE;
  const primaryAssistant = resources.agents.find(
    agent => agent.id === DEFAULT_WORKSPACE_PACKAGE.primaryAssistantAgentId
  );

  await assertExportSanity({
    packageRoot: path.resolve(__dirname, '..'),
    packageName: DEFAULT_WORKSPACE_PACKAGE.slug,
    companyLogoUrl: DEFAULT_WORKSPACE_PACKAGE.companyLogoUrl,
    primaryAssistantAgentId: DEFAULT_WORKSPACE_PACKAGE.primaryAssistantAgentId,
    primaryAssistantName: DEFAULT_WORKSPACE_PACKAGE.primaryAssistantName,
    resources,
  });

  await writeJson(path.join(outputRoot, 'metadata.json'), {
    generatedAt: new Date().toISOString(),
    slug: DEFAULT_WORKSPACE_PACKAGE.slug,
    displayName: DEFAULT_WORKSPACE_PACKAGE.displayName,
    companyId: DEFAULT_WORKSPACE_PACKAGE.companyId,
    companyName: DEFAULT_WORKSPACE_PACKAGE.companyName,
    primaryAssistantAgentId: DEFAULT_WORKSPACE_PACKAGE.primaryAssistantAgentId,
    primaryAssistantName: DEFAULT_WORKSPACE_PACKAGE.primaryAssistantName,
    ...(typeof DEFAULT_WORKSPACE_PACKAGE.primaryAssistantShortDescription === 'string' &&
    DEFAULT_WORKSPACE_PACKAGE.primaryAssistantShortDescription.trim().length > 0
      ? {
          primaryAssistantShortDescription:
            DEFAULT_WORKSPACE_PACKAGE.primaryAssistantShortDescription.trim(),
        }
      : typeof primaryAssistant?.shortDescription === 'string' &&
          primaryAssistant.shortDescription.trim().length > 0
        ? { primaryAssistantShortDescription: primaryAssistant.shortDescription.trim() }
        : typeof primaryAssistant?.description === 'string' &&
            primaryAssistant.description.trim().length > 0
          ? { primaryAssistantShortDescription: primaryAssistant.description.trim() }
          : {}),
    ...(Array.isArray(DEFAULT_WORKSPACE_PACKAGE.primaryAssistantExamplePhrases) &&
    DEFAULT_WORKSPACE_PACKAGE.primaryAssistantExamplePhrases.length > 0
      ? { primaryAssistantExamplePhrases: DEFAULT_WORKSPACE_PACKAGE.primaryAssistantExamplePhrases }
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
    ...(DEFAULT_WORKSPACE_PACKAGE.organizationId
      ? { organizationId: DEFAULT_WORKSPACE_PACKAGE.organizationId }
      : {}),
    ...(DEFAULT_WORKSPACE_PACKAGE.organizationName
      ? { organizationName: DEFAULT_WORKSPACE_PACKAGE.organizationName }
      : {}),
    ...(DEFAULT_WORKSPACE_PACKAGE.teamId ? { teamId: DEFAULT_WORKSPACE_PACKAGE.teamId } : {}),
    ...(DEFAULT_WORKSPACE_PACKAGE.teamName ? { teamName: DEFAULT_WORKSPACE_PACKAGE.teamName } : {}),
    ...(DEFAULT_WORKSPACE_PACKAGE.companyLogoUrl
      ? { companyLogoUrl: DEFAULT_WORKSPACE_PACKAGE.companyLogoUrl }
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
  await writeJson(path.join(outputRoot, 'skills/skills.json'), resources.skills || []);
  await writeJson(path.join(outputRoot, 'widgets/widgets.json'), resources.widgets || []);
  await writeJson(
    path.join(outputRoot, 'tasks/tasks.json'),
    resources.tasks.map(task => {
      if (task && typeof task === 'object' && 'task' in task) {
        return (task as { task: Record<string, unknown> }).task;
      }
      return task;
    })
  );
  await copyDirectoryIfExists(
    path.resolve(__dirname, '../assets'),
    path.join(outputRoot, 'assets')
  );

  console.log(
    JSON.stringify(
      {
        ok: true,
        slug: DEFAULT_WORKSPACE_PACKAGE.slug,
        outputRoot,
      },
      null,
      2
    )
  );
}

void run();
