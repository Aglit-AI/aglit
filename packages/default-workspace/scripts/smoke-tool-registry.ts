import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type ToolBackend = 'direct-script' | 'action-tool';
export type ToolInputMode = 'json-argv' | 'env-json' | 'cli-flags';

export type ToolSmokeCase = {
  name: string;
  description?: string;
  input: Record<string, unknown>;
};

export type ToolSmokeDefinition = {
  id: string;
  backend: ToolBackend;
  entrypoint: string;
  inputMode: ToolInputMode;
  inputEnvVar?: string;
  requiresLocalSdk?: boolean;
  launchDesktopAppIfNeeded?: boolean;
  requiresElevation?: boolean;
  cases?: ToolSmokeCase[];
};

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const workspaceRoot = path.join(repoRoot, 'packages', 'default-workspace');
const toolsRoot = path.join(workspaceRoot, '../root-workspace/src', 'tools');
const distToolsRoot = path.join(workspaceRoot, 'dist', 'src', 'tools');

const exists = (targetPath: string): boolean => {
  try {
    return fs.existsSync(targetPath);
  } catch {
    return false;
  }
};

const resolveSourceToolEntrypoint = (segments: string[]): string =>
  path.join(toolsRoot, ...segments, 'main.ts');

const resolveDistToolEntrypoint = (segments: string[]): string =>
  path.join(distToolsRoot, ...segments, 'main.js');

const resolveToolEntrypoint = (segments: string[], backendHint?: ToolBackend): string => {
  const distEntrypoint = resolveDistToolEntrypoint(segments);
  if (backendHint === 'action-tool' && exists(distEntrypoint)) {
    return distEntrypoint;
  }
  return resolveSourceToolEntrypoint(segments);
};

const STATIC_DEFINITIONS: Record<string, ToolSmokeDefinition> = {
  p1_vm: {
    id: 'p1_vm',
    backend: 'direct-script',
    entrypoint: resolveToolEntrypoint(['p1_vm'], 'direct-script'),
    inputMode: 'env-json',
    inputEnvVar: 'P1_VM_INPUT',
    requiresElevation: true,
    cases: [
      {
        name: 'unsupported-linux-provider',
        description: 'Verifies the OS/provider resolver rejects unsupported Linux execution.',
        input: {
          action: 'sleep',
          osType: 'linux',
          vmName: 'demo',
        },
      },
    ],
  },
  custom_web_wikipedia: {
    id: 'custom_web_wikipedia',
    backend: 'action-tool',
    entrypoint: resolveToolEntrypoint(['custom_web_wikipedia'], 'action-tool'),
    inputMode: 'cli-flags',
    requiresLocalSdk: true,
    launchDesktopAppIfNeeded: true,
    cases: [
      {
        name: 'search-openai',
        description: 'Searches Wikipedia for OpenAI in a browser-backed smoke test.',
        input: {
          action: 'search',
          query: 'OpenAI',
        },
      },
    ],
  },
};

const inferredActionToolPaths = [
  ['app-tools', 'tools'],
  ['device-tools', 'tools'],
];

const inferToolDefinition = (toolId: string): ToolSmokeDefinition | null => {
  const topLevelBackend: ToolBackend = toolId.startsWith('custom_web_')
    ? 'action-tool'
    : 'direct-script';
  const topLevelEntrypoint = resolveToolEntrypoint([toolId], topLevelBackend);
  const topLevelSpec = path.join(toolsRoot, toolId, 'spec.openapi.json');
  if (exists(topLevelEntrypoint) && exists(topLevelSpec)) {
    return {
      id: toolId,
      backend: topLevelBackend,
      entrypoint: topLevelEntrypoint,
      inputMode: topLevelBackend === 'action-tool' ? 'cli-flags' : 'json-argv',
      requiresLocalSdk: topLevelBackend === 'action-tool',
      launchDesktopAppIfNeeded: topLevelBackend === 'action-tool',
    };
  }

  for (const prefix of inferredActionToolPaths) {
    const entrypoint = resolveToolEntrypoint([...prefix, toolId], 'action-tool');
    const specPath = path.join(toolsRoot, ...prefix, toolId, 'spec.openapi.json');
    if (exists(entrypoint) && exists(specPath)) {
      return {
        id: toolId,
        backend: 'action-tool',
        entrypoint,
        inputMode: 'cli-flags',
        requiresLocalSdk: true,
        launchDesktopAppIfNeeded: true,
      };
    }
  }

  return null;
};

export const getStaticToolSmokeDefinitions = (): ToolSmokeDefinition[] =>
  Object.values(STATIC_DEFINITIONS).sort((a, b) => a.id.localeCompare(b.id));

export const resolveToolSmokeDefinition = (toolId: string): ToolSmokeDefinition | null =>
  STATIC_DEFINITIONS[toolId] ?? inferToolDefinition(toolId);
