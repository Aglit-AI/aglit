import fs from 'node:fs/promises';
import path from 'node:path';

import { resolveBuildDistRoot } from './dist-paths.ts';

const RELATIVE_IMPORT_RE = /(from\s+['"])(\.{1,2}\/[^'"]+?)(['"])/g;

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function rewriteFileImports(filePath: string): Promise<boolean> {
  const original = await fs.readFile(filePath, 'utf8');
  let changed = false;

  const rewritten = await replaceAsync(
    original,
    RELATIVE_IMPORT_RE,
    async (_match, prefix, specifier, suffix) => {
      if (
        specifier.endsWith('.js') ||
        specifier.endsWith('.json') ||
        specifier.endsWith('.mjs') ||
        specifier.endsWith('.cjs')
      ) {
        return `${prefix}${specifier}${suffix}`;
      }

      const resolvedBase = path.resolve(path.dirname(filePath), specifier);
      if (await pathExists(`${resolvedBase}.js`)) {
        changed = true;
        return `${prefix}${specifier}.js${suffix}`;
      }
      if (
        (await pathExists(resolvedBase)) &&
        (await pathExists(path.join(resolvedBase, 'index.js')))
      ) {
        changed = true;
        return `${prefix}${specifier}/index.js${suffix}`;
      }

      return `${prefix}${specifier}${suffix}`;
    }
  );

  if (changed) {
    await fs.writeFile(filePath, rewritten, 'utf8');
  }
  return changed;
}

async function replaceAsync(
  input: string,
  regex: RegExp,
  replacer: (...args: any[]) => Promise<string>
): Promise<string> {
  const matches = Array.from(input.matchAll(regex));
  if (matches.length === 0) {
    return input;
  }

  let result = '';
  let lastIndex = 0;
  for (const match of matches) {
    const matchIndex = match.index ?? 0;
    result += input.slice(lastIndex, matchIndex);
    result += await replacer(...match);
    lastIndex = matchIndex + match[0].length;
  }
  result += input.slice(lastIndex);
  return result;
}

async function walk(dirPath: string): Promise<string[]> {
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walk(fullPath)));
    } else if (entry.isFile() && fullPath.endsWith('.js')) {
      files.push(fullPath);
    }
  }
  return files;
}

async function run(): Promise<void> {
  const distRoot = resolveBuildDistRoot();
  const toolsRoot = path.join(distRoot, 'src', 'tools');
  const targetDirs = ['custom_web_chatgpt', 'custom_web_gemini'];
  let changedFiles = 0;

  for (const dirName of targetDirs) {
    const targetDir = path.join(toolsRoot, dirName);
    if (!(await pathExists(targetDir))) {
      continue;
    }
    for (const filePath of await walk(targetDir)) {
      if (await rewriteFileImports(filePath)) {
        changedFiles += 1;
      }
    }
  }

  console.log(JSON.stringify({ ok: true, changedFiles }, null, 2));
}

void run();
