import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { MERIDIAN_AGLIT_PACKAGE } from '../dist/src/manifest.js';

type JsonRecord = Record<string, unknown>;

function getDefaultDevUserDataPath(): string {
  const home = os.homedir();
  switch (process.platform) {
    case 'darwin':
      return path.join(home, 'Library', 'Application Support', 'Aglit AI (Dev)');
    case 'win32': {
      const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
      return path.join(appData, 'Aglit AI (Dev)');
    }
    default:
      return path.join(home, '.config', 'Aglit AI (Dev)');
  }
}

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function normalizeName(name: string | undefined): string {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (!trimmed) return 'Unnamed';
  const withoutLegacyPrefix = trimmed.replace(/^\[Imported\]\s*/i, '').trim();
  return withoutLegacyPrefix || 'Unnamed';
}

function generateImportPrefix(seed: string): string {
  const hash = createHash('sha256').update(seed).digest('hex').slice(0, 10);
  return `import${hash}_`;
}

async function readJson<T>(filePath: string, fallback: T): Promise<T> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return fallback;
    throw error;
  }
}

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

async function run(): Promise<void> {
  const userDataArg = process.argv[2];
  const userDataPath = userDataArg
    ? path.resolve(process.cwd(), userDataArg)
    : getDefaultDevUserDataPath();
  const now = new Date().toISOString();
  const importPrefix = generateImportPrefix(MERIDIAN_AGLIT_PACKAGE.slug);

  const agentsPath = path.join(userDataPath, 'agents.json');
  const tasksPath = path.join(userDataPath, 'tasks.json');
  const browserProfilesPath = path.join(userDataPath, 'browser-profiles.json');
  const terminalProfilesPath = path.join(userDataPath, 'terminal-profiles.json');
  const desktopProfilesPath = path.join(userDataPath, 'desktop-app-profiles.json');

  const agentsJson = await readJson<{ list: JsonRecord[] }>(agentsPath, { list: [] });
  const tasksJson = await readJson<Record<string, JsonRecord>>(tasksPath, {});
  const browserProfilesJson = await readJson<Record<string, JsonRecord>>(browserProfilesPath, {});
  const terminalProfilesJson = await readJson<Record<string, JsonRecord>>(terminalProfilesPath, {});
  const desktopProfilesJson = await readJson<Record<string, JsonRecord>>(desktopProfilesPath, {});

  const resources = MERIDIAN_AGLIT_PACKAGE.resources;
  const sourceUrl = 'package:@aglit-ai/meridian-ai-aglit';
  const originalAgentIds = new Set(resources.agents.map(agent => agent.id));

  const prefixedProfileId = (id: string | undefined): string | undefined =>
    id ? `${importPrefix}${id}` : undefined;

  const importedAgents: string[] = [];
  for (const agent of resources.agents) {
    const clone = deepClone(agent) as JsonRecord;
    const originalId = String(clone.id || '');
    const newId = `${importPrefix}${originalId}`;
    clone.id = newId;
    clone.name = normalizeName(typeof clone.name === 'string' ? clone.name : undefined);
    clone.remoteMcpEnabled = false;
    clone.remotePublicChatEnabled = false;
    clone.importSource = {
      agentId: originalId,
      importedAt: now,
      sourceUrl,
    };

    const security =
      clone.securityConfig && typeof clone.securityConfig === 'object'
        ? (clone.securityConfig as Record<string, unknown>)
        : null;
    if (security) {
      const browserProfileId = prefixedProfileId(
        typeof security.browserProfileId === 'string' ? security.browserProfileId : undefined
      );
      const terminalProfileId = prefixedProfileId(
        typeof security.terminalProfileId === 'string' ? security.terminalProfileId : undefined
      );
      const desktopAppProfileId = prefixedProfileId(
        typeof security.desktopAppProfileId === 'string' ? security.desktopAppProfileId : undefined
      );
      clone.securityConfig = {
        ...security,
        ...(browserProfileId ? { browserProfileId } : {}),
        ...(terminalProfileId ? { terminalProfileId } : {}),
        ...(desktopAppProfileId ? { desktopAppProfileId } : {}),
      };
    } else {
      delete clone.securityConfig;
    }

    agentsJson.list = agentsJson.list.filter(existing => {
      const record = existing as JsonRecord;
      return record.id !== newId;
    });
    agentsJson.list.push(clone);
    importedAgents.push(newId);
  }

  const importedBrowserProfiles: string[] = [];
  for (const profile of resources.browserProfiles) {
    const clone = deepClone(profile) as JsonRecord;
    const originalId = String(clone.id || '');
    const newId = `${importPrefix}${originalId}`;
    clone.id = newId;
    clone.name = normalizeName(typeof clone.name === 'string' ? clone.name : undefined);
    clone.createdAt = clone.createdAt || now;
    clone.updatedAt = now;
    clone.version = typeof clone.version === 'number' ? clone.version : 1;
    clone.isDefault = false;
    clone.importSource = { agentId: originalId, importedAt: now, sourceUrl };
    browserProfilesJson[newId] = clone;
    importedBrowserProfiles.push(newId);
  }

  const importedTerminalProfiles: string[] = [];
  for (const profile of resources.containerProfiles) {
    const clone = deepClone(profile) as JsonRecord;
    const originalId = String(clone.id || '');
    const newId = `${importPrefix}${originalId}`;
    clone.id = newId;
    clone.name = normalizeName(typeof clone.name === 'string' ? clone.name : undefined);
    clone.createdAt = clone.createdAt || now;
    clone.updatedAt = now;
    clone.version = typeof clone.version === 'number' ? clone.version : 1;
    clone.isDefault = false;
    clone.importSource = { agentId: originalId, importedAt: now, sourceUrl };
    terminalProfilesJson[newId] = clone;
    importedTerminalProfiles.push(newId);
  }

  const importedDesktopProfiles: string[] = [];
  for (const profile of resources.desktopAppProfiles) {
    const clone = deepClone(profile) as JsonRecord;
    const originalId = String(clone.id || '');
    const newId = `${importPrefix}${originalId}`;
    clone.id = newId;
    clone.name = normalizeName(typeof clone.name === 'string' ? clone.name : undefined);
    clone.createdAt = clone.createdAt || now;
    clone.updatedAt = now;
    clone.version = typeof clone.version === 'number' ? clone.version : 1;
    clone.isDefault = false;
    clone.importSource = { agentId: originalId, importedAt: now, sourceUrl };
    desktopProfilesJson[newId] = clone;
    importedDesktopProfiles.push(newId);
  }

  const importedTasks: string[] = [];
  const importedTaskTemplateIds = new Set(resources.tasks.map(taskTemplate => taskTemplate.id));

  for (const [taskKey, taskValue] of Object.entries(tasksJson)) {
    if (!taskKey.startsWith('task:')) continue;
    const existingTask = taskValue as JsonRecord;
    const existingId =
      typeof existingTask.id === 'string' ? existingTask.id : taskKey.slice('task:'.length);
    if (!/^import[0-9a-f]+_/i.test(existingId)) continue;

    const matchedTemplateId = [...importedTaskTemplateIds].find(templateId =>
      existingId.endsWith(`_${templateId}`)
    );
    if (!matchedTemplateId) continue;
    const canonicalTaskId = `${importPrefix}${matchedTemplateId}`;
    if (existingId !== canonicalTaskId) {
      delete tasksJson[taskKey];
    }
  }

  for (const taskTemplate of resources.tasks) {
    const taskId = `${importPrefix}${taskTemplate.id}`;
    const taskRecord = deepClone(taskTemplate.task) as JsonRecord;
    const taskArgs = (((taskRecord.sequence as JsonRecord)?.tool as JsonRecord)?.config ??
      {}) as JsonRecord;
    const toolArguments = (taskArgs.arguments ?? {}) as JsonRecord;
    const originalAgentId =
      typeof toolArguments.agent_id === 'string' ? toolArguments.agent_id : undefined;
    if (originalAgentId && originalAgentIds.has(originalAgentId)) {
      toolArguments.agent_id = `${importPrefix}${originalAgentId}`;
      taskArgs.arguments = toolArguments;
      (taskRecord.sequence as JsonRecord).tool = {
        ...((taskRecord.sequence as JsonRecord).tool as JsonRecord),
        config: taskArgs,
      };
    }

    const task = {
      ...taskRecord,
      id: taskId,
      importSource: {
        taskId: taskTemplate.id,
        importedAt: now,
        sourceUrl,
      },
      createdAt: now,
      updatedAt: now,
      lastRunAt: undefined,
      nextRunAt: undefined,
    };
    tasksJson[`task:${taskId}`] = task as JsonRecord;
    importedTasks.push(taskId);
  }

  await writeJson(agentsPath, agentsJson);
  await writeJson(tasksPath, tasksJson);
  await writeJson(browserProfilesPath, browserProfilesJson);
  await writeJson(terminalProfilesPath, terminalProfilesJson);
  await writeJson(desktopProfilesPath, desktopProfilesJson);

  console.log(
    JSON.stringify(
      {
        ok: true,
        slug: MERIDIAN_AGLIT_PACKAGE.slug,
        userDataPath,
        importPrefix,
        imported: {
          agents: importedAgents,
          tasks: importedTasks,
          browserProfiles: importedBrowserProfiles,
          terminalProfiles: importedTerminalProfiles,
          desktopAppProfiles: importedDesktopProfiles,
        },
      },
      null,
      2
    )
  );
}

void run();
