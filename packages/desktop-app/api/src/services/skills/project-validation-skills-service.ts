import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { glob } from 'glob';

export type ProjectValidationSkillKind = 'code' | 'website' | 'app' | 'project';

export interface ProjectValidationSkillRecord {
  id: string;
  name: string;
  description: string;
  kind: ProjectValidationSkillKind;
  filePath: string;
  relativePath: string;
  target: string;
  website?: string;
  appId?: string;
  excerpt: string;
}

const SKILL_SUFFIX = '.skills.md';
const MAX_DISCOVERED_SKILLS = 250;
const MAX_DEPTH = 12;
const MAX_SKILL_BYTES = 64 * 1024;
const EXCERPT_LENGTH = 1_200;
const DISCOVERY_CACHE_TTL_MS = 30_000;
const IGNORED_DIRECTORIES = [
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
const discoveryCache = new Map<
  string,
  { expiresAt: number; promise: Promise<ProjectValidationSkillRecord[]> }
>();

const listGitValidationSkills = (root: string): Promise<string[] | null> =>
  new Promise(resolve => {
    execFile(
      'git',
      ['ls-files', '--cached', '--others', '--exclude-standard', '--', `*${SKILL_SUFFIX}`],
      { cwd: root, maxBuffer: 256 * 1024, timeout: 1_500 },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        resolve(
          stdout
            .split('\n')
            .map(value => value.trim())
            .filter(value => value.toLowerCase().endsWith(SKILL_SUFFIX))
            .filter(value => !path.isAbsolute(value) && !value.split(/[\\/]/).includes('..'))
            .slice(0, MAX_DISCOVERED_SKILLS)
            .map(value => path.join(root, value))
        );
      }
    );
  });

const normalizeSlash = (value: string): string => value.split(path.sep).join('/');

export const parseFrontmatter = (content: string): Record<string, string> => {
  if (!content.startsWith('---\n')) return {};
  const end = content.indexOf('\n---\n', 4);
  if (end < 0) return {};
  const values: Record<string, string> = {};
  for (const line of content.slice(4, end).split('\n')) {
    const separator = line.indexOf(':');
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    const value = line
      .slice(separator + 1)
      .trim()
      .replace(/^['"]|['"]$/g, '');
    if (key && value) values[key] = value;
  }
  return values;
};

const contentWithoutFrontmatter = (content: string): string => {
  if (!content.startsWith('---\n')) return content;
  const end = content.indexOf('\n---\n', 4);
  return end < 0 ? content : content.slice(end + 5);
};

const inferKind = (
  relativePath: string,
  frontmatter: Record<string, string>
): ProjectValidationSkillKind => {
  const explicit = frontmatter.kind?.toLowerCase();
  if (
    explicit === 'code' ||
    explicit === 'website' ||
    explicit === 'app' ||
    explicit === 'project'
  ) {
    return explicit;
  }
  const normalized = `/${normalizeSlash(relativePath).toLowerCase()}`;
  if (normalized.includes('/websites/')) return 'website';
  if (normalized.includes('/apps/')) return 'app';
  if (path.basename(relativePath).toLowerCase() === `project${SKILL_SUFFIX}`) return 'project';
  return 'code';
};

const inferTarget = (relativePath: string, frontmatter: Record<string, string>): string => {
  if (frontmatter.target) return frontmatter.target;
  const normalized = normalizeSlash(relativePath);
  return normalized.endsWith(SKILL_SUFFIX) ? normalized.slice(0, -SKILL_SUFFIX.length) : normalized;
};

const inferName = (content: string, relativePath: string, frontmatter: Record<string, string>) => {
  if (frontmatter.name) return frontmatter.name;
  const heading = contentWithoutFrontmatter(content)
    .split('\n')
    .map(line => line.trim())
    .find(line => /^#\s+/.test(line));
  if (heading) return heading.replace(/^#\s+/, '').trim();
  return path.basename(relativePath, SKILL_SUFFIX);
};

const inferDescription = (content: string, frontmatter: Record<string, string>): string => {
  if (frontmatter.description) return frontmatter.description;
  return (
    contentWithoutFrontmatter(content)
      .split('\n')
      .map(line => line.trim())
      .find(line => line && !line.startsWith('#')) ?? 'Manual E2E customer-journey validation.'
  );
};

export const parseProjectValidationSkillFile = (
  rootDirectory: string,
  filePath: string,
  content: string
): ProjectValidationSkillRecord => {
  const relativePath = normalizeSlash(path.relative(rootDirectory, filePath));
  const frontmatter = parseFrontmatter(content);
  const kind = inferKind(relativePath, frontmatter);
  return {
    id: `project-validation:${relativePath}`,
    name: inferName(content, relativePath, frontmatter),
    description: inferDescription(content, frontmatter),
    kind,
    filePath,
    relativePath,
    target: inferTarget(relativePath, frontmatter),
    ...(kind === 'website' && (frontmatter.website || frontmatter.domain)
      ? { website: frontmatter.website || frontmatter.domain }
      : {}),
    ...(kind === 'app' && (frontmatter.appId || frontmatter.app)
      ? { appId: frontmatter.appId || frontmatter.app }
      : {}),
    excerpt: content.slice(0, EXCERPT_LENGTH),
  };
};

/**
 * Finds project-owned CUJ/manual-E2E skills without loading the project tree or file contents
 * into memory. Traversal and reads are deliberately bounded; generated/dependency directories
 * and symlinks are skipped.
 */
async function discoverProjectValidationSkillsUncached(
  rootDirectory: string | null | undefined
): Promise<ProjectValidationSkillRecord[]> {
  const requestedRoot = rootDirectory?.trim();
  if (!requestedRoot) return [];
  const expandedRoot =
    requestedRoot === '~' || requestedRoot.startsWith(`~${path.sep}`)
      ? path.join(os.homedir(), requestedRoot.slice(2))
      : requestedRoot;

  let root: string;
  try {
    root = await fs.realpath(expandedRoot);
    if (!(await fs.stat(root)).isDirectory()) return [];
  } catch {
    return [];
  }

  const records: ProjectValidationSkillRecord[] = [];
  const gitSkillPaths = await listGitValidationSkills(root);
  const skillPaths =
    gitSkillPaths ??
    (await glob(`**/*${SKILL_SUFFIX}`, {
      absolute: true,
      cwd: root,
      dot: true,
      follow: false,
      nodir: true,
      maxDepth: MAX_DEPTH,
      ignore: IGNORED_DIRECTORIES.map(directory => `**/${directory}/**`),
    }));

  skillPaths.sort((left, right) => left.localeCompare(right));
  for (const entryPath of skillPaths.slice(0, MAX_DISCOVERED_SKILLS)) {
    try {
      const stat = await fs.lstat(entryPath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_SKILL_BYTES) continue;
      records.push(
        parseProjectValidationSkillFile(root, entryPath, await fs.readFile(entryPath, 'utf8'))
      );
    } catch {
      // A single unreadable or concurrently removed skill must not break Agent Settings.
    }
  }

  return records.sort((left, right) => left.relativePath.localeCompare(right.relativePath));
}

export async function discoverProjectValidationSkills(
  rootDirectory: string | null | undefined
): Promise<ProjectValidationSkillRecord[]> {
  const cacheKey = rootDirectory?.trim();
  if (!cacheKey) return [];
  const now = Date.now();
  const cached = discoveryCache.get(cacheKey);
  if (cached && cached.expiresAt > now) return cached.promise;

  if (discoveryCache.size >= 32) {
    for (const [key, value] of discoveryCache) {
      if (value.expiresAt <= now) discoveryCache.delete(key);
    }
    if (discoveryCache.size >= 32) {
      const oldestKey = discoveryCache.keys().next().value;
      if (oldestKey) discoveryCache.delete(oldestKey);
    }
  }

  const promise = discoverProjectValidationSkillsUncached(cacheKey).catch(error => {
    discoveryCache.delete(cacheKey);
    throw error;
  });
  discoveryCache.set(cacheKey, { expiresAt: now + DISCOVERY_CACHE_TTL_MS, promise });
  return promise;
}
