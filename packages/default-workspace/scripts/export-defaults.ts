import { withRootWorkspaceSkills } from '@aglit-ai/root-workspace';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { assertExportSanity } from '../../../scripts/workspaces/export-sanity-checks.mjs';
import { resolveBuildDistRoot, resolveDistDirName } from './dist-paths.ts';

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

async function resolveManifestModulePath(distDirName: string): Promise<string> {
  const candidatePaths = [
    path.resolve(__dirname, `../${distDirName}/src/manifest.js`),
    path.resolve(__dirname, `../${distDirName}/manifest.js`),
    ...(distDirName !== 'dist'
      ? [
          path.resolve(__dirname, '../dist/src/manifest.js'),
          path.resolve(__dirname, '../dist/manifest.js'),
        ]
      : []),
  ];

  // Deploy/build pipelines can run overlapping workspace jobs. If another job
  // briefly cleans/rebuilds dist, wait a short window before failing hard.
  const maxAttempts = 10;
  const delayMs = 500;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    for (const candidate of candidatePaths) {
      try {
        await fs.access(candidate);
        return candidate;
      } catch {
        // continue
      }
    }
    if (attempt < maxAttempts) {
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }

  throw new Error(`Missing compiled manifest. Checked: ${candidatePaths.join(', ')}`);
}

async function run(): Promise<void> {
  const outputRootArg = process.argv[2];
  const distDirName = resolveDistDirName();
  const distRoot = resolveBuildDistRoot();
  const outputRoot = outputRootArg
    ? path.resolve(process.cwd(), outputRootArg)
    : path.join(distRoot, 'defaults');
  const manifestModulePath = await resolveManifestModulePath(distDirName);
  const { DEFAULT_WORKSPACE_PACKAGE } = (await import(
    pathToFileURL(manifestModulePath).href
  )) as typeof import('../../root-workspace/src/manifest.ts');

  const resources = {
    ...DEFAULT_WORKSPACE_PACKAGE.resources,
    skills: withRootWorkspaceSkills(DEFAULT_WORKSPACE_PACKAGE.resources.skills || []),
  };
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
