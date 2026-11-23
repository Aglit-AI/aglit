import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

const MAX_PAGES = 200;
const MAX_BYTES = 200_000;
const MAX_DEPTH = 8;

/** Relative `.md` path under `.aglit/wiki`. One slash-separated segment per directory. */
export const WIKI_PAGE_PATH = /^(?:[A-Za-z0-9][A-Za-z0-9_-]{0,80}\/)*[A-Za-z0-9][A-Za-z0-9_-]{0,80}\.md$/;

export function isWikiPagePath(value: string) {
  return value.length <= 512 && WIKI_PAGE_PATH.test(value);
}

export type ProjectWikiPage = {
  path: string;
  title: string;
  description?: string;
  type?: string;
  tags: string[];
};

export type ProjectWikiDocument = ProjectWikiPage & { markdown: string };

const contained = (root: string, target: string) => {
  const rel = relative(root, target);
  return rel !== '' && !rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel);
};

function frontmatter(raw: string) {
  const normalized = raw.replace(/^\uFEFF/, '');
  if (!normalized.startsWith('---\n') && !normalized.startsWith('---\r\n')) return { fields: new Map<string, string>(), body: normalized };
  const end = normalized.search(/\r?\n---\s*(?:\r?\n|$)/);
  if (end < 0) return { fields: new Map<string, string>(), body: normalized };
  const block = normalized.slice(normalized.indexOf('\n') + 1, end);
  const after = normalized.slice(end).replace(/^\r?\n---\s*/, '');
  const fields = new Map<string, string>();
  for (const line of block.split(/\r?\n/)) {
    const match = /^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/.exec(line);
    if (match) fields.set(match[1], match[2].trim());
  }
  return { fields, body: after.replace(/^\r?\n/, '') };
}

function scalar(value: string | undefined) {
  if (!value) return undefined;
  const quoted = /^"(.*)"$|^'(.*)'$/.exec(value);
  const text = (quoted?.[1] ?? quoted?.[2] ?? value).trim();
  return text || undefined;
}

function tags(value: string | undefined) {
  if (!value || !value.startsWith('[') || !value.endsWith(']')) return [];
  return value.slice(1, -1).split(',').map(item => scalar(item.trim())).filter((item): item is string => !!item);
}

function pageSummary(relativePath: string, raw: string): { page: ProjectWikiPage; markdown: string } {
  const { fields, body } = frontmatter(raw);
  const heading = /^#\s+(.+)$/m.exec(body)?.[1]?.trim();
  const fallback = relativePath.split('/').pop()?.replace(/\.md$/, '') ?? relativePath;
  const description = scalar(fields.get('description'));
  const type = scalar(fields.get('type'));
  return {
    page: {
      path: relativePath,
      title: scalar(fields.get('title')) ?? heading ?? fallback,
      tags: tags(fields.get('tags')),
      ...(description ? { description } : {}),
      ...(type ? { type } : {}),
    },
    markdown: body,
  };
}

async function collectPages(root: string, directory: string, depth: number, found: string[]) {
  if (depth > MAX_DEPTH || found.length >= MAX_PAGES) return;
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (found.length >= MAX_PAGES) throw Error('Project wiki has too many pages.');
    if (!entry.name || entry.name.startsWith('.') || entry.name.includes('\0')) continue;
    const full = join(directory, entry.name);
    const info = await lstat(full);
    if (info.isSymbolicLink()) continue;
    if (info.isDirectory()) {
      await collectPages(root, full, depth + 1, found);
      continue;
    }
    if (!info.isFile() || !entry.name.endsWith('.md') || info.size > MAX_BYTES) continue;
    const real = await realpath(full);
    if (!contained(root, real)) continue;
    const rel = relative(root, real).split(sep).join('/');
    if (!isWikiPagePath(rel)) continue;
    found.push(rel);
  }
}

async function readDocument(wikiRoot: string, relativePath: string): Promise<{ page: ProjectWikiPage; markdown: string }> {
  if (!isWikiPagePath(relativePath)) throw Error('That wiki page is not in this project.');
  const full = join(wikiRoot, ...relativePath.split('/'));
  const info = await lstat(full);
  if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_BYTES) throw Error('That wiki page is not in this project.');
  const real = await realpath(full);
  if (!contained(wikiRoot, real) || relative(wikiRoot, real).split(sep).join('/') !== relativePath) {
    throw Error('That wiki page is not in this project.');
  }
  const raw = await readFile(real, 'utf8');
  return pageSummary(relativePath, raw);
}

/** Read markdown pages under `<project>/.aglit/wiki`. Symlinks are ignored. */
export async function readProjectWiki(projectDirectory: string, page?: string): Promise<{ pages: ProjectWikiPage[]; page?: ProjectWikiDocument }> {
  const projectRoot = await realpath(projectDirectory);
  const wikiPath = join(projectRoot, '.aglit', 'wiki');
  let info;
  try {
    info = await lstat(wikiPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { pages: [] };
    throw error;
  }
  if (!info.isDirectory() || info.isSymbolicLink()) return { pages: [] };
  const wikiRoot = await realpath(wikiPath);
  if (wikiRoot !== wikiPath || !contained(projectRoot, wikiRoot)) throw Error('Project wiki is outside the project.');
  const paths: string[] = [];
  await collectPages(wikiRoot, wikiRoot, 0, paths);
  const pages = (await Promise.all(paths.sort().map(path => readDocument(wikiRoot, path)))).map(item => item.page);
  const selected = page ?? (paths.includes('index.md') ? 'index.md' : paths.slice().sort()[0]);
  if (!selected) return { pages };
  if (!paths.includes(selected)) throw Error('That wiki page is not in this project.');
  const document = await readDocument(wikiRoot, selected);
  return { pages, page: { ...document.page, markdown: document.markdown } };
}
