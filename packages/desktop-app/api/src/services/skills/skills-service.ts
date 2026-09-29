import { execFile, spawnSync } from 'child_process';
import { promisify } from 'util';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { type AgentSkillsData, readAgentSkillsWithMetadata } from '../agent/agent-skills-storage';
import type { GlobalSkillRecord } from './global-skills-service';
import {
  discoverProjectValidationSkills,
  parseProjectValidationSkillFile,
  type ProjectValidationSkillRecord,
} from './project-validation-skills-service';

const VALIDATION_SKILL_SUFFIX = '.skills.md';
const NATIVE_SKILL_PREFIX = 'aglit-cuj-';
const MAX_NATIVE_VALIDATION_SKILLS = 250;
const MAX_NATIVE_SKILL_SOURCE_BYTES = 64 * 1024;
const NATIVE_SKILL_EXCERPT_BYTES = 1_200;
const execFileAsync = promisify(execFile);

export interface AgentSkillsOverview {
  stored: AgentSkillsData | null;
  globalSkills: GlobalSkillRecord[];
  validationSkills: ProjectValidationSkillRecord[];
  projectRoot?: string;
}

export async function getAgentSkillsOverview({
  agentId,
  projectRoot,
}: {
  agentId: string;
  projectRoot?: string | null;
}): Promise<AgentSkillsOverview> {
  // Keep provider startup lightweight: the global-skill store resolves DI-backed storage, so load
  // it only for API/UI overview calls and not when the Codex adapter materializes native CUJs.
  const globalSkillsPromise = import('./global-skills-service').then(service =>
    service.listGlobalSkillsForAgent(agentId)
  );
  const [stored, globalSkills, validationSkills] = await Promise.all([
    readAgentSkillsWithMetadata(agentId),
    globalSkillsPromise,
    discoverProjectValidationSkills(projectRoot),
  ]);
  return {
    stored,
    globalSkills,
    validationSkills,
    ...(projectRoot?.trim() ? { projectRoot: projectRoot.trim() } : {}),
  };
}

const listValidationSkillPathsSync = (projectRoot: string): string[] => {
  let resolvedProjectRoot: string;
  try {
    resolvedProjectRoot = fs.realpathSync(projectRoot);
  } catch {
    return [];
  }
  const resolvedHome = fs.realpathSync(os.homedir());
  const resolvedFilesystemRoot = path.parse(resolvedProjectRoot).root;
  if (resolvedProjectRoot === resolvedHome || resolvedProjectRoot === resolvedFilesystemRoot) {
    return [];
  }

  const repositoryResult = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    cwd: resolvedProjectRoot,
    encoding: 'utf8',
    maxBuffer: 16 * 1024,
    timeout: 500,
    windowsHide: true,
  });
  if (repositoryResult.status !== 0 || typeof repositoryResult.stdout !== 'string') {
    return [];
  }

  const repositoryRoot = path.resolve(repositoryResult.stdout.trim());
  const relativeProjectRoot = path.relative(repositoryRoot, resolvedProjectRoot);
  const projectIsInRepository =
    relativeProjectRoot === '' ||
    (!relativeProjectRoot.startsWith('..') && !path.isAbsolute(relativeProjectRoot));
  // A stray ~/.git must never turn provider startup into a recursive home-directory index.
  if (!projectIsInRepository || repositoryRoot === resolvedHome) {
    return [];
  }

  const gitResult = spawnSync(
    'git',
    [
      'ls-files',
      '--cached',
      '--others',
      '--exclude-standard',
      '--',
      `:(glob)*${VALIDATION_SKILL_SUFFIX}`,
      `:(glob)**/*${VALIDATION_SKILL_SUFFIX}`,
    ],
    {
      cwd: resolvedProjectRoot,
      encoding: 'utf8',
      maxBuffer: 256 * 1024,
      timeout: 1_500,
      windowsHide: true,
    }
  );
  if (gitResult.status === 0 && typeof gitResult.stdout === 'string') {
    return gitResult.stdout
      .split('\n')
      .map(value => value.trim())
      .filter(value => value.toLowerCase().endsWith(VALIDATION_SKILL_SUFFIX))
      .filter(value => !path.isAbsolute(value) && !value.split(/[\\/]/).includes('..'))
      .slice(0, MAX_NATIVE_VALIDATION_SKILLS)
      .map(value => path.join(resolvedProjectRoot, value));
  }
  // Provider startup is latency-sensitive. Never fall back to a synchronous recursive glob;
  // malformed, unavailable, or oversized repositories can be surfaced through the async skills
  // overview instead of blocking chat, MCP, streams, and task scheduling.
  return [];
};

const normalizeNativeSkillName = (record: ProjectValidationSkillRecord): string => {
  const readable = record.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42);
  const hash = crypto.createHash('sha256').update(record.relativePath).digest('hex').slice(0, 8);
  return `${NATIVE_SKILL_PREFIX}${readable || 'validation'}-${hash}`;
};

const escapeFrontmatterValue = (value: string): string =>
  value
    .replace(/[\r\n]+/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .slice(0, 300);

const buildNativeSkillMarkdown = (record: ProjectValidationSkillRecord): string => {
  const name = normalizeNativeSkillName(record);
  const description = escapeFrontmatterValue(`Mandatory CUJ: ${record.description}`);
  const excerpt = Buffer.from(record.excerpt, 'utf8')
    .subarray(0, NATIVE_SKILL_EXCERPT_BYTES)
    .toString('utf8');
  return `---
name: ${name}
description: "${description}"
---

# ${record.name}

This is a mandatory Aglit customer-journey/manual-E2E validation skill for
\`${record.target}\`. Read the full source contract at \`${record.relativePath}\` before changing
the target. Do not claim completion until the real product journey and its required evidence pass.

## Contract excerpt

${excerpt}
`;
};

export function materializeCodexValidationSkills({
  projectRoot,
  codexSkillsDirectory,
}: {
  projectRoot: string;
  codexSkillsDirectory: string;
}): ProjectValidationSkillRecord[] {
  let canonicalProjectRoot: string;
  try {
    canonicalProjectRoot = fs.realpathSync(projectRoot);
    if (!fs.statSync(canonicalProjectRoot).isDirectory()) return [];
  } catch {
    return [];
  }

  fs.mkdirSync(codexSkillsDirectory, { recursive: true, mode: 0o700 });
  for (const entry of fs.readdirSync(codexSkillsDirectory, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name.startsWith(NATIVE_SKILL_PREFIX)) {
      fs.rmSync(path.join(codexSkillsDirectory, entry.name), { recursive: true, force: true });
    }
  }

  const records: ProjectValidationSkillRecord[] = [];
  for (const filePath of listValidationSkillPathsSync(canonicalProjectRoot)) {
    try {
      const stat = fs.lstatSync(filePath);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_NATIVE_SKILL_SOURCE_BYTES) {
        continue;
      }
      const record = parseProjectValidationSkillFile(
        canonicalProjectRoot,
        filePath,
        fs.readFileSync(filePath, 'utf8')
      );
      const destination = path.join(codexSkillsDirectory, normalizeNativeSkillName(record));
      fs.mkdirSync(destination, { recursive: true, mode: 0o700 });
      fs.writeFileSync(
        path.join(destination, 'SKILL.md'),
        buildNativeSkillMarkdown(record),
        'utf8'
      );
      records.push(record);
    } catch {
      // One malformed or concurrently removed CUJ must not prevent the provider from starting.
    }
  }
  return records;
}

const listValidationSkillPaths = async (projectRoot: string): Promise<string[]> => {
  let resolvedProjectRoot: string;
  try {
    resolvedProjectRoot = await fs.promises.realpath(projectRoot);
  } catch {
    return [];
  }
  const resolvedHome = await fs.promises.realpath(os.homedir());
  const resolvedFilesystemRoot = path.parse(resolvedProjectRoot).root;
  if (resolvedProjectRoot === resolvedHome || resolvedProjectRoot === resolvedFilesystemRoot) {
    return [];
  }

  let repositoryRoot: string;
  try {
    const result = await execFileAsync('git', ['rev-parse', '--show-toplevel'], {
      cwd: resolvedProjectRoot,
      encoding: 'utf8',
      maxBuffer: 16 * 1024,
      timeout: 500,
      windowsHide: true,
    });
    repositoryRoot = path.resolve(result.stdout.trim());
  } catch {
    return [];
  }

  const relativeProjectRoot = path.relative(repositoryRoot, resolvedProjectRoot);
  const projectIsInRepository =
    relativeProjectRoot === '' ||
    (!relativeProjectRoot.startsWith('..') && !path.isAbsolute(relativeProjectRoot));
  if (!projectIsInRepository || repositoryRoot === resolvedHome) return [];

  try {
    const result = await execFileAsync(
      'git',
      [
        'ls-files',
        '--cached',
        '--others',
        '--exclude-standard',
        '--',
        `:(glob)*${VALIDATION_SKILL_SUFFIX}`,
        `:(glob)**/*${VALIDATION_SKILL_SUFFIX}`,
      ],
      {
        cwd: resolvedProjectRoot,
        encoding: 'utf8',
        maxBuffer: 256 * 1024,
        timeout: 1_500,
        windowsHide: true,
      }
    );
    return result.stdout
      .split('\n')
      .map(value => value.trim())
      .filter(value => value.toLowerCase().endsWith(VALIDATION_SKILL_SUFFIX))
      .filter(value => !path.isAbsolute(value) && !value.split(/[\\/]/).includes('..'))
      .slice(0, MAX_NATIVE_VALIDATION_SKILLS)
      .map(value => path.join(resolvedProjectRoot, value));
  } catch {
    return [];
  }
};

/**
 * Provider startup runs in the desktop API process. Keep its filesystem and Git work asynchronous
 * so a large repository or stale native-skill tree cannot freeze chat, streams, and health checks.
 */
export async function materializeCodexValidationSkillsAsync({
  projectRoot,
  codexSkillsDirectory,
}: {
  projectRoot: string;
  codexSkillsDirectory: string;
}): Promise<ProjectValidationSkillRecord[]> {
  let canonicalProjectRoot: string;
  try {
    canonicalProjectRoot = await fs.promises.realpath(projectRoot);
    if (!(await fs.promises.stat(canonicalProjectRoot)).isDirectory()) return [];
  } catch {
    return [];
  }

  await fs.promises.mkdir(codexSkillsDirectory, { recursive: true, mode: 0o700 });
  const entries = await fs.promises.readdir(codexSkillsDirectory, { withFileTypes: true });
  await Promise.all(
    entries
      .filter(entry => entry.isDirectory() && entry.name.startsWith(NATIVE_SKILL_PREFIX))
      .map(entry =>
        fs.promises.rm(path.join(codexSkillsDirectory, entry.name), {
          recursive: true,
          force: true,
        })
      )
  );

  const records: ProjectValidationSkillRecord[] = [];
  for (const filePath of await listValidationSkillPaths(canonicalProjectRoot)) {
    try {
      const stat = await fs.promises.lstat(filePath);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_NATIVE_SKILL_SOURCE_BYTES) {
        continue;
      }
      const record = parseProjectValidationSkillFile(
        canonicalProjectRoot,
        filePath,
        await fs.promises.readFile(filePath, 'utf8')
      );
      const destination = path.join(codexSkillsDirectory, normalizeNativeSkillName(record));
      await fs.promises.mkdir(destination, { recursive: true, mode: 0o700 });
      await fs.promises.writeFile(
        path.join(destination, 'SKILL.md'),
        buildNativeSkillMarkdown(record),
        'utf8'
      );
      records.push(record);
    } catch {
      // One malformed or concurrently removed CUJ must not prevent the provider from starting.
    }
  }
  return records;
}

/** Refresh mutable saved skills independently of one-time provider asset preparation. */
export async function refreshCodexAgentSkills(agentId: string, codexSkillsDirectory: string) {
  const [{ listGlobalSkillsForAgent }, { materializeCodexAgentSkills }] = await Promise.all([
    import('./global-skills-service'),
    import('./codex-agent-skills'),
  ]);
  const [stored, globalSkills] = await Promise.all([
    readAgentSkillsWithMetadata(agentId),
    listGlobalSkillsForAgent(agentId),
  ]);
  return materializeCodexAgentSkills({ agentId, stored, globalSkills, codexSkillsDirectory });
}
