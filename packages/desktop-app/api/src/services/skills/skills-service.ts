import { spawnSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { globSync } from 'glob';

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
const IGNORED_GLOB_DIRECTORIES = [
  '.git',
  '.next',
  '.turbo',
  '.vercel',
  'build',
  'coverage',
  'dist',
  'node_modules',
  'target',
  'vendor',
];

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
  const gitResult = spawnSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '--', `*${VALIDATION_SKILL_SUFFIX}`],
    {
      cwd: projectRoot,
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
      .map(value => path.join(projectRoot, value));
  }

  return globSync(`**/*${VALIDATION_SKILL_SUFFIX}`, {
    absolute: true,
    cwd: projectRoot,
    dot: true,
    follow: false,
    nodir: true,
    maxDepth: 12,
    ignore: IGNORED_GLOB_DIRECTORIES.map(directory => `**/${directory}/**`),
  })
    .sort((left, right) => left.localeCompare(right))
    .slice(0, MAX_NATIVE_VALIDATION_SKILLS);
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
  try {
    if (!fs.statSync(projectRoot).isDirectory()) return [];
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
  for (const filePath of listValidationSkillPathsSync(projectRoot)) {
    try {
      const stat = fs.lstatSync(filePath);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_NATIVE_SKILL_SOURCE_BYTES) {
        continue;
      }
      const record = parseProjectValidationSkillFile(
        projectRoot,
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
