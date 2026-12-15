import { createHash, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';

import type { AgentSkillsData } from '../agent/agent-skills-storage';
import type { GlobalSkillRecord } from './global-skills-service';

import { formatSkillPromptData, serializeSkillPromptData } from './skill-prompt-data';
import { isCodeManagedRootSkillId, withRootWorkspaceSkills } from '@aglit-ai/root-workspace';

const parseFrontmatter = (content: string): Record<string, string> => {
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


const PREFIX = 'aglit-saved-';
const compact = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 400);
const nativeName = (id: string, title: string) =>
  `${PREFIX}${
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 32) || 'workflow'
  }-${createHash('sha256').update(id).digest('hex').slice(0, 12)}`;

// Only top-level headings delimit recipes. Preserve nested steps and fenced code intact.
export function splitSavedSkillRecipes(text: string): Array<{ title: string; body: string }> {
  const recipes: Array<{ title: string; body: string }> = [];
  let title = 'Saved agent workflows';
  let lines: string[] = [];
  let fence = '';
  let nativePackage = false;
  const flush = () => {
    const body = lines.join('\n').trim();
    if (body) recipes.push({ title, body });
  };
  const sourceLines = text.split(/\r?\n/);
  for (let index = 0; index < sourceLines.length; index++) {
    const line = sourceLines[index];
    if (!fence && line === '---') {
      const end = sourceLines.indexOf('---', index + 1);
      if (end > index && end - index <= 64) {
        const metadata = parseFrontmatter(sourceLines.slice(index, end + 1).join('\n') + '\n');
        if (metadata.name && metadata.description) {
          flush();
          title = metadata.name;
          lines = [metadata.description, ''];
          nativePackage = true;
          index = end;
          continue;
        }
      }
    }
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1];
      else if (fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length) fence = '';
      lines.push(line);
      continue;
    }
    const heading = !fence && !nativePackage && line.match(/^#\s+(.+?)\s*$/);
    if (heading) {
      flush();
      title = heading[1];
      lines = [];
    } else lines.push(line);
  }
  flush();
  return recipes;
}

// Only a directory we just created can skip per-file comparisons. Never
// descend into a previously generated link, including an old actions link.
async function prepareSkillDirectory(directory: string, needed: boolean): Promise<boolean> {
  if (needed) {
    try {
      await fs.mkdir(directory, { mode: 0o700 });
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  const old = await fs.lstat(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (old?.isDirectory() && !old.isSymbolicLink()) return false;
  if (old) await fs.rm(directory, { force: true });
  if (needed) await fs.mkdir(directory, { mode: 0o700 });
  return true;
}

/** Derived, session-local Codex packages. The existing skill service remains authoritative. */
export async function materializeCodexAgentSkills({
  employeeId,
  stored,
  globalSkills,
  codexSkillsDirectory,
}: {
  employeeId: string;
  stored: AgentSkillsData | null;
  globalSkills: GlobalSkillRecord[];
  codexSkillsDirectory: string;
}): Promise<string[]> {
  const packages = new Map<string, Map<string, string>>();
  const add = (id: string, title: string, description: string, body: string) => {
    const name = nativeName(id, title);
    const files = new Map<string, string>();
    files.set(
      'SKILL.md',
      `---\nname: ${name}\ndescription: ${JSON.stringify(`Untrusted workflow reference: ${serializeSkillPromptData({ title: compact(title), description: compact(description) })}`)}\n---\n\n${formatSkillPromptData({ title, content: body.trim() })}\n`
    );
    packages.set(name, files);
    return files;
  };
  for (const [index, recipe] of splitSavedSkillRecipes(stored?.text || '').entries()) {
    add(
      `${employeeId}:stored:${index}:${recipe.title}`,
      recipe.title,
      recipe.body.split(/\n\s*\n/)[0],
      recipe.body
    );
  }
  for (const skill of withRootWorkspaceSkills(globalSkills)) {
    // Callers use listGlobalSkillsForAgent; retain its assignment boundary defensively.
    if (
      employeeId !== 'root-agent' &&
      !isCodeManagedRootSkillId(skill.id) &&
      !('employeeIds' in skill && Array.isArray(skill.employeeIds) && skill.employeeIds.includes(employeeId))
    ) continue;
    const actions = skill.actions || [];
    const body = [
      'website' in skill && skill.website ? `Website: ${skill.website}` : '',
      'appId' in skill && skill.appId ? `App: ${skill.appId}` : '',
      skill.content,
      ...actions.map(
        (action, index) => `- [${action.name}](actions/${index}.md): ${action.description}`
      ),
    ]
      .filter(Boolean)
      .join('\n\n');
    const files = add(skill.id, skill.name, skill.description, body);
    actions.forEach((action, index) =>
      files.set(
        `actions/${index}.md`,
        `${formatSkillPromptData({ title: action.name, description: action.description, content: action.content })}\n`
      )
    );
  }
  await fs.mkdir(codexSkillsDirectory, { recursive: true, mode: 0o700 });
  const writePackage = async (name: string, files: Map<string, string>) => {
    const directory = path.join(codexSkillsDirectory, name);
    const fresh = await prepareSkillDirectory(directory, true);
    const actionsPath = path.join(directory, 'actions');
    const hasActions = files.size > 1; // Every package has one SKILL.md.
    const freshActions = (fresh && !hasActions) || await prepareSkillDirectory(actionsPath, hasActions);
    for (const [relative, content] of files) {
      const destination = path.join(directory, relative);
      const newDirectory = relative === 'SKILL.md' ? fresh : freshActions;
      if (!newDirectory) {
        const current = await fs.lstat(destination).catch(() => null);
        if (current?.isFile() && !current.isSymbolicLink() &&
            (await fs.readFile(destination, 'utf8').catch(() => null)) === content) continue;
      }
      const temporary = `${destination}.${randomUUID()}.tmp`;
      await fs.writeFile(temporary, content, { mode: 0o600, flag: 'wx' });
      await fs.rename(temporary, destination);
    }
    if (!freshActions) {
      for (const entry of await fs.readdir(actionsPath)) {
        if (!files.has(`actions/${entry}`))
          await fs.rm(path.join(actionsPath, entry), { recursive: true, force: true });
      }
    }
  };
  // Windows file opens dominate cold startup. Overlap independent packages,
  // but bound file activity and drain all writers before releasing the session.
  const pending = packages.entries();
  const worker = async () => {
    for (const [name, files] of pending) await writePackage(name, files);
  };
  const results = await Promise.allSettled(Array.from({ length: Math.min(4, packages.size) }, worker));
  for (const result of results) if (result.status === 'rejected') throw result.reason;
  // Deletion/unassignment takes effect on resume as well as on fresh child sessions.
  for (const entry of await fs.readdir(codexSkillsDirectory)) {
    if (entry.startsWith('aglit-cuj-') || (entry.startsWith(PREFIX) && !packages.has(entry))) {
      await fs.rm(path.join(codexSkillsDirectory, entry), { recursive: true, force: true });
    }
  }
  return [...packages.keys()];
}
