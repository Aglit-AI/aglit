import { backupSkills, restoreSkills } from './skills-backup';
import * as fs from 'fs';
import { promises as fsPromises } from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';

import { PathManager } from '../../utils/path-manager';
import { getManagedResourcesSnapshot, isManagedSkillId } from '../workspace/workspace-service';
import { container } from 'tsyringe';
import type { FileStorageManager } from '../core/file-storage-manager';
import { SEED_SKILL_PRESETS } from './seed-skill-presets';
import {
  getCodeManagedRootSkills,
  isCodeManagedRootSkillId,
  withRootWorkspaceSkills,
} from '@aglit-ai/root-workspace';

export type GlobalSkillKind = 'website' | 'app' | 'general';

export interface GlobalSkillActionRecord {
  id: string;
  name: string;
  displayName?: string;
  description: string;
  content: string;
  tags: string[];
}

export interface GlobalSkillActionInput {
  id?: string;
  name: string;
  description?: string;
  content?: string;
  tags?: string[];
}

export interface GlobalSkillRecord {
  id: string;
  name: string;
  description: string;
  kind: GlobalSkillKind;
  website?: string;
  appId?: string;
  appDisplayName?: string;
  tags: string[];
  content: string;
  actions: GlobalSkillActionRecord[];
  agentIds: string[];
  createdAt: string;
  updatedAt: string;
  readOnly?: boolean;
  managedSource?: Record<string, unknown>;
  managedSourceUrl?: string;
}

export interface CreateGlobalSkillInput {
  name: string;
  description?: string;
  kind?: GlobalSkillKind;
  website?: string;
  appId?: string;
  tags?: string[];
  content?: string;
  actions?: GlobalSkillActionInput[];
  agentIds?: string[];
}

export interface UpdateGlobalSkillInput {
  name?: string;
  description?: string;
  kind?: GlobalSkillKind;
  website?: string | null;
  appId?: string | null;
  tags?: string[];
  content?: string;
  actions?: GlobalSkillActionInput[];
  agentIds?: string[];
}

interface SkillsStoreFile {
  version: 1 | 2;
  skills: GlobalSkillRecord[];
  seededPresetIds: string[];
}

const SKILLS_DIR = 'skills';
const SKILLS_FILE_NAME = 'global-skills.json';
const SKILLS_STORE_VERSION = 2;
const MAX_SKILL_NAME_LENGTH = 120;
const MAX_DESCRIPTION_LENGTH = 400;
const MAX_CONTENT_BYTES = 64 * 1024;
const MAX_ACTIONS_PER_SKILL = 64;
const MAX_ACTION_NAME_LENGTH = 120;
const MAX_ACTION_DESCRIPTION_LENGTH = 400;
const MAX_ACTION_CONTENT_BYTES = 32 * 1024;
const ROOT_AGENT_ID = 'root-agent';
const ALLOWED_KINDS = new Set<GlobalSkillKind>(['website', 'app', 'general']);

const APP_DISPLAY_NAME_OVERRIDES: Record<string, string> = {
  'ai.aglit.desktop': 'Aglit Desktop',
  comfyui: 'ComfyUI',
  'com.spotify.client': 'Spotify',
  'gimp.gimp': 'GIMP',
  'org.blenderfoundation.blender': 'Blender',
  'org.kde.kdenlive': 'Kdenlive',
  'org.musescore.musescore': 'MuseScore',
};

const ACTION_TOKEN_OVERRIDES: Record<string, string> = {
  '3d': '3D',
  ai: 'AI',
  api: 'API',
  ffmpeg: 'FFmpeg',
  ffprobe: 'FFprobe',
  glb: 'GLB',
  gimp: 'GIMP',
  id: 'ID',
  json: 'JSON',
  mcp: 'MCP',
  mp3: 'MP3',
  mp4: 'MP4',
  pdf: 'PDF',
  png: 'PNG',
  stl: 'STL',
  ui: 'UI',
  url: 'URL',
  xml: 'XML',
};

let writeQueue: Promise<void> = Promise.resolve();

const getStorageManager = (): FileStorageManager =>
  container.resolve<FileStorageManager>('StorageManager');

const getSkillsFilePath = (): string =>
  path.join(PathManager.getUserDataPath(), SKILLS_DIR, SKILLS_FILE_NAME);

const normalizeString = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const normalizeTags = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const entry of value) {
    const trimmed = normalizeString(entry);
    if (!trimmed) {
      continue;
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    tags.push(trimmed);
  }
  return tags;
};

const normalizeUniqueIds = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const entry of value) {
    const trimmed = normalizeString(entry);
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    ids.push(trimmed);
  }
  return ids;
};

const normalizeAgentIds = (value: unknown): string[] => {
  const ids = normalizeUniqueIds(value);
  if (!ids.includes(ROOT_AGENT_ID)) {
    ids.unshift(ROOT_AGENT_ID);
  }
  return ids;
};

const normalizeSeededPresetIds = (value: unknown): string[] => {
  return normalizeUniqueIds(value);
};

const normalizeKind = (value: unknown): GlobalSkillKind => {
  if (typeof value !== 'string') {
    return 'general';
  }
  const normalized = value.trim().toLowerCase();
  if (ALLOWED_KINDS.has(normalized as GlobalSkillKind)) {
    return normalized as GlobalSkillKind;
  }
  return 'general';
};

const clamp = (value: string, max: number): string => {
  if (value.length <= max) {
    return value;
  }
  return value.slice(0, max);
};

const splitIdentifier = (value: string): string[] =>
  value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[\s._-]+/)
    .map(part => part.trim())
    .filter(Boolean);

const formatActionDisplayName = (value: string): string => {
  const normalized = normalizeString(value);
  if (!normalized) {
    return '';
  }
  return splitIdentifier(normalized)
    .map(token => {
      const lowered = token.toLowerCase();
      if (ACTION_TOKEN_OVERRIDES[lowered]) {
        return ACTION_TOKEN_OVERRIDES[lowered];
      }
      if (token.length <= 2) {
        return token.toUpperCase();
      }
      return token.charAt(0).toUpperCase() + token.slice(1).toLowerCase();
    })
    .join(' ');
};

const formatAppDisplayName = (value: string): string => {
  const normalized = normalizeString(value);
  if (!normalized) {
    return '';
  }
  const lowered = normalized.toLowerCase();
  if (APP_DISPLAY_NAME_OVERRIDES[lowered]) {
    return APP_DISPLAY_NAME_OVERRIDES[lowered];
  }
  const tail = normalized.split('.').filter(Boolean).pop() || normalized;
  return splitIdentifier(tail)
    .map(token => {
      if (token.length <= 2) {
        return token.toUpperCase();
      }
      return token.charAt(0).toUpperCase() + token.slice(1).toLowerCase();
    })
    .join(' ');
};

const enrichSkillDisplay = (skill: GlobalSkillRecord): GlobalSkillRecord => {
  const appId = normalizeString(skill.appId);
  const appDisplayName = appId ? formatAppDisplayName(appId) : undefined;
  const actions = Array.isArray(skill.actions)
    ? skill.actions.map(action => ({
        ...action,
        displayName: formatActionDisplayName(action.name),
      }))
    : [];

  return {
    ...skill,
    ...(appDisplayName ? { appDisplayName } : {}),
    actions,
  };
};

const parseStoredSkillActions = (value: unknown): GlobalSkillActionRecord[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((entry, index): GlobalSkillActionRecord | null => {
      if (!entry || typeof entry !== 'object') {
        return null;
      }
      const raw = entry as Record<string, unknown>;
      const name = clamp(normalizeString(raw.name), MAX_ACTION_NAME_LENGTH);
      if (!name) {
        return null;
      }
      const id = normalizeString(raw.id) || `action_${index + 1}`;
      const description = clamp(normalizeString(raw.description), MAX_ACTION_DESCRIPTION_LENGTH);
      const content = typeof raw.content === 'string' ? raw.content : '';
      const tags = normalizeTags(raw.tags);
      return {
        id,
        name,
        description,
        content,
        tags,
      };
    })
    .filter((action): action is GlobalSkillActionRecord => action !== null)
    .slice(0, MAX_ACTIONS_PER_SKILL);
};

const normalizeSkillActionsInput = (value: unknown): GlobalSkillActionRecord[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  if (value.length > MAX_ACTIONS_PER_SKILL) {
    throw new Error(`Skill actions exceed max count of ${MAX_ACTIONS_PER_SKILL}`);
  }

  const seenIds = new Set<string>();
  const actions: GlobalSkillActionRecord[] = [];

  for (const entry of value) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    const raw = entry as Record<string, unknown>;
    const name = clamp(normalizeString(raw.name), MAX_ACTION_NAME_LENGTH);
    if (!name) {
      continue;
    }

    const content = typeof raw.content === 'string' ? raw.content : '';
    const contentBytes = Buffer.byteLength(content, 'utf8');
    if (contentBytes > MAX_ACTION_CONTENT_BYTES) {
      throw new Error(`Skill action "${name}" content exceeds ${MAX_ACTION_CONTENT_BYTES} bytes`);
    }

    let id = normalizeString(raw.id);
    if (!id || seenIds.has(id)) {
      id = `action_${randomUUID()}`;
    }
    seenIds.add(id);

    actions.push({
      id,
      name,
      description: clamp(normalizeString(raw.description), MAX_ACTION_DESCRIPTION_LENGTH),
      content,
      tags: normalizeTags(raw.tags),
    });
  }

  return actions;
};

const parseSkillRecord = (value: unknown): GlobalSkillRecord | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const raw = value as Record<string, unknown>;
  const id = normalizeString(raw.id);
  const name = clamp(normalizeString(raw.name), MAX_SKILL_NAME_LENGTH);
  if (!id || !name) {
    return null;
  }

  const description = clamp(normalizeString(raw.description), MAX_DESCRIPTION_LENGTH);
  const kind = normalizeKind(raw.kind);
  const website = normalizeString(raw.website) || undefined;
  const appId = normalizeString(raw.appId) || undefined;
  const tags = normalizeTags(raw.tags);
  const content = typeof raw.content === 'string' ? raw.content : '';
  const actions = parseStoredSkillActions(raw.actions);
  const agentIds = normalizeAgentIds(raw.agentIds);
  const createdAt = normalizeString(raw.createdAt) || new Date().toISOString();
  const updatedAt = normalizeString(raw.updatedAt) || createdAt;

  return {
    id,
    name,
    description,
    kind,
    ...(website ? { website } : {}),
    ...(appId ? { appId } : {}),
    tags,
    content,
    actions,
    agentIds,
    createdAt,
    updatedAt,
  };
};

const ensureContentLimit = (content: string): void => {
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > MAX_CONTENT_BYTES) {
    throw new Error(`Skill content exceeds ${MAX_CONTENT_BYTES} bytes`);
  }
};

const arraysEqual = (left: readonly string[], right: readonly string[]): boolean => {
  if (left.length !== right.length) {
    return false;
  }
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) {
      return false;
    }
  }
  return true;
};

const mergeTags = (existing: readonly string[], incoming: readonly string[]): string[] => {
  const merged: string[] = [...existing];
  const seen = new Set(existing.map(tag => tag.toLowerCase()));
  for (const tag of incoming) {
    const normalized = tag.toLowerCase();
    if (seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    merged.push(tag);
  }
  return merged;
};

const isLegacyBasicWebsiteDescription = (skill: GlobalSkillRecord): boolean =>
  skill.kind === 'website' && skill.description === `${skill.name} website actions.`;

const isLegacyBasicWebsiteContent = (skill: GlobalSkillRecord): boolean =>
  skill.kind === 'website' && skill.content === `${skill.name} browsing workflow.`;

const isLegacyBasicWebsiteOpenActionDescription = (
  skill: GlobalSkillRecord,
  action: GlobalSkillActionRecord
): boolean =>
  skill.kind === 'website' && normalizeString(action.name).toLowerCase() === 'open'
    ? action.description === `Open ${skill.name}`
    : false;

const isLegacyBasicWebsiteOpenActionContent = (
  skill: GlobalSkillRecord,
  action: GlobalSkillActionRecord
): boolean => {
  if (skill.kind !== 'website' || normalizeString(action.name).toLowerCase() !== 'open') {
    return false;
  }
  const website = normalizeString(skill.website);
  if (!website) {
    return false;
  }
  return action.content === `Navigate to https://${website} and continue with the requested task.`;
};

const mergeSeedPresetTagsIntoSkill = (
  existing: GlobalSkillRecord,
  preset: GlobalSkillRecord
): { skill: GlobalSkillRecord; changed: boolean } => {
  let changed = false;
  const mergedSkillTags = mergeTags(existing.tags, preset.tags);
  if (!arraysEqual(existing.tags, mergedSkillTags)) {
    changed = true;
  }

  let mergedDescription = existing.description;
  if (
    (!mergedDescription && preset.description) ||
    (isLegacyBasicWebsiteDescription(existing) &&
      preset.description &&
      preset.description !== existing.description)
  ) {
    mergedDescription = preset.description;
    changed = true;
  }

  let mergedContent = existing.content;
  if (
    (!mergedContent && preset.content) ||
    (isLegacyBasicWebsiteContent(existing) && preset.content && preset.content !== existing.content)
  ) {
    mergedContent = preset.content;
    changed = true;
  }

  const presetById = new Map(
    preset.actions.map(action => [normalizeString(action.id).toLowerCase(), action] as const)
  );
  const presetByName = new Map(
    preset.actions.map(action => [normalizeString(action.name).toLowerCase(), action] as const)
  );

  const mergedActions = existing.actions.map(action => {
    const idKey = normalizeString(action.id).toLowerCase();
    const nameKey = normalizeString(action.name).toLowerCase();
    const presetAction = presetById.get(idKey) || presetByName.get(nameKey);
    if (!presetAction) {
      return action;
    }

    const mergedActionTags = mergeTags(action.tags, presetAction.tags);
    let nextAction = action;
    if (!arraysEqual(action.tags, mergedActionTags)) {
      nextAction = {
        ...nextAction,
        tags: mergedActionTags,
      };
      changed = true;
    }

    if (
      ((!normalizeString(nextAction.description) && normalizeString(presetAction.description)) ||
        isLegacyBasicWebsiteOpenActionDescription(existing, nextAction)) &&
      nextAction.description !== presetAction.description
    ) {
      nextAction = {
        ...nextAction,
        description: presetAction.description,
      };
      changed = true;
    }

    if (
      ((!normalizeString(nextAction.content) && normalizeString(presetAction.content)) ||
        isLegacyBasicWebsiteOpenActionContent(existing, nextAction)) &&
      nextAction.content !== presetAction.content
    ) {
      nextAction = {
        ...nextAction,
        content: presetAction.content,
      };
      changed = true;
    }

    return nextAction;
  });

  const seenActionIds = new Set(
    mergedActions.map(action => normalizeString(action.id).toLowerCase())
  );
  const seenActionNames = new Set(
    mergedActions.map(action => normalizeString(action.name).toLowerCase())
  );

  for (const presetAction of preset.actions) {
    const idKey = normalizeString(presetAction.id).toLowerCase();
    const nameKey = normalizeString(presetAction.name).toLowerCase();
    if (seenActionIds.has(idKey) || seenActionNames.has(nameKey)) {
      continue;
    }
    mergedActions.push({
      ...presetAction,
      tags: [...presetAction.tags],
    });
    seenActionIds.add(idKey);
    seenActionNames.add(nameKey);
    changed = true;
  }

  if (!changed) {
    return { skill: existing, changed: false };
  }

  return {
    changed: true,
    skill: {
      ...existing,
      description: mergedDescription,
      content: mergedContent,
      tags: mergedSkillTags,
      actions: mergedActions,
      updatedAt: new Date().toISOString(),
    },
  };
};

const toGlobalSkillRecordFromPreset = (
  preset: (typeof SEED_SKILL_PRESETS)[number]
): GlobalSkillRecord => {
  const now = new Date().toISOString();
  return {
    id: preset.id,
    name: clamp(preset.name, MAX_SKILL_NAME_LENGTH),
    description: clamp(preset.description, MAX_DESCRIPTION_LENGTH),
    kind: preset.kind,
    ...(preset.website ? { website: preset.website } : {}),
    ...(preset.appId ? { appId: preset.appId } : {}),
    tags: normalizeTags(preset.tags),
    content: preset.content,
    actions: preset.actions
      .map(action => ({
        id: normalizeString(action.id),
        name: clamp(normalizeString(action.name), MAX_ACTION_NAME_LENGTH),
        description: clamp(normalizeString(action.description), MAX_ACTION_DESCRIPTION_LENGTH),
        content: typeof action.content === 'string' ? action.content : '',
        tags: normalizeTags(action.tags),
      }))
      .filter(action => action.id && action.name),
    agentIds: [ROOT_AGENT_ID],
    createdAt: now,
    updatedAt: now,
  };
};

const applySeedSkillPresets = (
  store: SkillsStoreFile
): { store: SkillsStoreFile; changed: boolean } => {
  const allowedPresetIds = new Set(SEED_SKILL_PRESETS.map(preset => preset.id));
  const filteredSkills = store.skills.filter(skill => {
    if (!skill.id.startsWith('seed_custom_')) {
      return true;
    }
    return allowedPresetIds.has(skill.id);
  });
  const removedDeprecatedSeedSkills = filteredSkills.length !== store.skills.length;
  const nextSkills = [...filteredSkills];
  const existingSkillIds = new Set(nextSkills.map(skill => skill.id));
  const existingNames = new Set(
    nextSkills.map(skill => normalizeString(skill.name).toLowerCase()).filter(Boolean)
  );

  const existingSeededIds = normalizeSeededPresetIds(store.seededPresetIds)
    .filter(id => allowedPresetIds.has(id))
    .sort();
  const seededPresetIds = new Set(existingSeededIds);
  let skillsChanged = false;

  for (const preset of SEED_SKILL_PRESETS) {
    const existingIndex = nextSkills.findIndex(skill => skill.id === preset.id);
    if (existingIndex >= 0) {
      const presetSkill = toGlobalSkillRecordFromPreset(preset);
      const mergeResult = mergeSeedPresetTagsIntoSkill(nextSkills[existingIndex]!, presetSkill);
      if (mergeResult.changed) {
        nextSkills[existingIndex] = mergeResult.skill;
        skillsChanged = true;
      }
      seededPresetIds.add(preset.id);
      continue;
    }

    if (seededPresetIds.has(preset.id)) {
      continue;
    }

    const presetNameKey = normalizeString(preset.name).toLowerCase();
    if (existingSkillIds.has(preset.id) || (presetNameKey && existingNames.has(presetNameKey))) {
      seededPresetIds.add(preset.id);
      continue;
    }

    const skill = toGlobalSkillRecordFromPreset(preset);
    nextSkills.push(skill);
    existingSkillIds.add(skill.id);
    existingNames.add(normalizeString(skill.name).toLowerCase());
    seededPresetIds.add(preset.id);
    skillsChanged = true;
  }

  const nextSeededIds = Array.from(seededPresetIds).sort((a, b) => a.localeCompare(b));
  const seededChanged = !arraysEqual(existingSeededIds, nextSeededIds);
  const versionChanged = store.version !== SKILLS_STORE_VERSION;

  nextSkills.sort((a, b) => a.name.localeCompare(b.name));

  return {
    store: {
      version: SKILLS_STORE_VERSION,
      skills: nextSkills,
      seededPresetIds: nextSeededIds,
    },
    changed: skillsChanged || seededChanged || versionChanged || removedDeprecatedSeedSkills,
  };
};

const readStore = async (): Promise<SkillsStoreFile> => {
  const filePath = getSkillsFilePath();
  if (!fs.existsSync(filePath)) {
    const recovered = await restoreSkills<SkillsStoreFile>('global-skills');
    if (recovered && Array.isArray(recovered.skills)) {
      await writeStore(recovered);
      return recovered;
    }
    const seeded = applySeedSkillPresets({
      version: SKILLS_STORE_VERSION,
      skills: [],
      seededPresetIds: [],
    }).store;
    await writeStore(seeded);
    return seeded;
  }

  try {
    const raw = await fsPromises.readFile(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<SkillsStoreFile> & Record<'seededPresetIds', unknown>;
    const skills = Array.isArray(parsed?.skills)
      ? parsed.skills
          .map(parseSkillRecord)
          .filter((skill): skill is GlobalSkillRecord => skill !== null)
          .sort((a, b) => a.name.localeCompare(b.name))
      : [];
    const store: SkillsStoreFile = {
      version: parsed?.version === SKILLS_STORE_VERSION ? SKILLS_STORE_VERSION : 1,
      skills,
      seededPresetIds: normalizeSeededPresetIds(parsed?.seededPresetIds),
    };
    const seeded = applySeedSkillPresets(store);
    if (seeded.changed) {
      await writeStore(seeded.store);
    }
    return seeded.store;
  } catch (error) {
    console.warn('⚠️ [GlobalSkills] Failed to read skills store:', error);
    const recovered = await restoreSkills<SkillsStoreFile>('global-skills');
    if (recovered && Array.isArray(recovered.skills)) return recovered;
    return applySeedSkillPresets({
      version: SKILLS_STORE_VERSION,
      skills: [],
      seededPresetIds: [],
    }).store;
  }
};

const writeStore = async (store: SkillsStoreFile): Promise<void> => {
  const filePath = getSkillsFilePath();
  await fsPromises.mkdir(path.dirname(filePath), { recursive: true });
  const payload = JSON.stringify(store, null, 2);
  const tempPath = `${filePath}.tmp-${Date.now()}`;
  await fsPromises.writeFile(tempPath, payload, 'utf-8');
  await fsPromises.rename(tempPath, filePath);
  await backupSkills('global-skills', store).catch(error =>
    console.warn('[GlobalSkills] Backup failed:', error.message)
  );
};

const serializeWrite = async <T>(writer: () => Promise<T>): Promise<T> => {
  let resolveResult: (value: T | PromiseLike<T>) => void;
  let rejectResult: (reason?: unknown) => void;
  const resultPromise = new Promise<T>((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });

  writeQueue = writeQueue
    .catch(() => undefined)
    .then(async () => {
      try {
        const result = await writer();
        resolveResult(result);
      } catch (error) {
        rejectResult(error);
      }
    });

  return resultPromise;
};

/** Root procedures are code-owned knowledge, independent of workspace assignments. */
function inheritCodeManagedRootSkills(
  skills: GlobalSkillRecord[],
  agentId?: string
): GlobalSkillRecord[] {
  const custom = withRootWorkspaceSkills(skills).filter(
    (skill): skill is GlobalSkillRecord => !isCodeManagedRootSkillId(skill.id)
  );
  const roots = getCodeManagedRootSkills(agentId).map(skill =>
    enrichSkillDisplay({ ...skill, actions: skill.actions ?? [] })
  );
  return [...custom, ...roots].sort((a, b) => a.name.localeCompare(b.name));
}

export async function listGlobalSkills(): Promise<GlobalSkillRecord[]> {
  const store = await readStore();
  const mergedById = new Map<string, GlobalSkillRecord>();
  store.skills.forEach(skill => {
    mergedById.set(skill.id, enrichSkillDisplay(skill));
  });

  const snapshot = await getManagedResourcesSnapshot(getStorageManager());
  snapshot.skills.forEach(entry => {
    const managedSkill = enrichSkillDisplay(entry.skill as unknown as GlobalSkillRecord);
    mergedById.set(managedSkill.id, managedSkill);
  });

  return inheritCodeManagedRootSkills(Array.from(mergedById.values()));
}

export async function getGlobalSkill(skillId: string): Promise<GlobalSkillRecord | null> {
  const normalizedId = normalizeString(skillId);
  if (!normalizedId) {
    return null;
  }
  const root = getCodeManagedRootSkills().find(skill => skill.id === normalizedId);
  if (root) {
    return enrichSkillDisplay({ ...root, actions: root.actions ?? [] });
  }
  const snapshot = await getManagedResourcesSnapshot(getStorageManager());
  const managed = snapshot.skills.find(entry => entry.id === normalizedId);
  if (managed) {
    return enrichSkillDisplay(managed.skill as unknown as GlobalSkillRecord);
  }
  const store = await readStore();
  const skill = store.skills.find(entry => entry.id === normalizedId) ?? null;
  return skill ? enrichSkillDisplay(skill) : null;
}

export async function createGlobalSkill(input: CreateGlobalSkillInput): Promise<GlobalSkillRecord> {
  const name = clamp(normalizeString(input.name), MAX_SKILL_NAME_LENGTH);
  if (!name) {
    throw new Error('Skill name is required');
  }

  const description = clamp(normalizeString(input.description), MAX_DESCRIPTION_LENGTH);
  const kind = normalizeKind(input.kind);
  const website = normalizeString(input.website) || undefined;
  const appId = normalizeString(input.appId) || undefined;
  const tags = normalizeTags(input.tags);
  const content = typeof input.content === 'string' ? input.content : '';
  ensureContentLimit(content);
  const actions = normalizeSkillActionsInput(input.actions);
  const agentIds = normalizeAgentIds(input.agentIds);

  return serializeWrite(async () => {
    const now = new Date().toISOString();
    const id = `skill_${randomUUID()}`;
    const nextSkill: GlobalSkillRecord = {
      id,
      name,
      description,
      kind,
      ...(website ? { website } : {}),
      ...(appId ? { appId } : {}),
      tags,
      content,
      actions,
      agentIds,
      createdAt: now,
      updatedAt: now,
    };

    const store = await readStore();
    store.skills.push(nextSkill);
    store.skills.sort((a, b) => a.name.localeCompare(b.name));
    await writeStore(store);
    return enrichSkillDisplay(nextSkill);
  });
}

export async function updateGlobalSkill(
  skillId: string,
  updates: UpdateGlobalSkillInput
): Promise<GlobalSkillRecord | null> {
  const normalizedId = normalizeString(skillId);
  if (!normalizedId) {
    return null;
  }
  if (isCodeManagedRootSkillId(normalizedId)) {
    throw new Error(`Skill "${normalizedId}" is code-managed and cannot be edited locally.`);
  }
  if (await isManagedSkillId(getStorageManager(), normalizedId)) {
    throw new Error(
      `Skill "${normalizedId}" is managed by an Aglit pointer reference and is read-only.`
    );
  }

  return serializeWrite(async () => {
    const store = await readStore();
    const index = store.skills.findIndex(skill => skill.id === normalizedId);
    if (index === -1) {
      return null;
    }

    const existing = store.skills[index];
    const nextName =
      updates.name !== undefined
        ? clamp(normalizeString(updates.name), MAX_SKILL_NAME_LENGTH)
        : existing.name;
    if (!nextName) {
      throw new Error('Skill name cannot be empty');
    }

    const nextDescription =
      updates.description !== undefined
        ? clamp(normalizeString(updates.description), MAX_DESCRIPTION_LENGTH)
        : existing.description;

    const nextKind = updates.kind !== undefined ? normalizeKind(updates.kind) : existing.kind;
    const nextWebsite =
      updates.website !== undefined
        ? normalizeString(updates.website) || undefined
        : existing.website;
    const nextAppId =
      updates.appId !== undefined ? normalizeString(updates.appId) || undefined : existing.appId;
    const nextTags = updates.tags !== undefined ? normalizeTags(updates.tags) : existing.tags;
    const nextContent = updates.content !== undefined ? updates.content : existing.content;
    ensureContentLimit(nextContent);
    const nextActions =
      updates.actions !== undefined
        ? normalizeSkillActionsInput(updates.actions)
        : existing.actions;
    const nextAgentIds =
      updates.agentIds !== undefined ? normalizeAgentIds(updates.agentIds) : existing.agentIds;

    const updated: GlobalSkillRecord = {
      ...existing,
      name: nextName,
      description: nextDescription,
      kind: nextKind,
      website: nextWebsite,
      appId: nextAppId,
      tags: nextTags,
      content: nextContent,
      actions: nextActions,
      agentIds: nextAgentIds,
      updatedAt: new Date().toISOString(),
    };

    store.skills[index] = updated;
    store.skills.sort((a, b) => a.name.localeCompare(b.name));
    await writeStore(store);
    return enrichSkillDisplay(updated);
  });
}

export async function deleteGlobalSkill(skillId: string): Promise<boolean> {
  const normalizedId = normalizeString(skillId);
  if (!normalizedId) {
    return false;
  }
  if (isCodeManagedRootSkillId(normalizedId)) {
    throw new Error(`Skill "${normalizedId}" is code-managed and cannot be deleted locally.`);
  }
  if (await isManagedSkillId(getStorageManager(), normalizedId)) {
    throw new Error(
      `Skill "${normalizedId}" is managed by an Aglit pointer reference and cannot be deleted locally.`
    );
  }

  return serializeWrite(async () => {
    const store = await readStore();
    const nextSkills = store.skills.filter(skill => skill.id !== normalizedId);
    if (nextSkills.length === store.skills.length) {
      return false;
    }
    store.skills = nextSkills;
    await writeStore(store);
    return true;
  });
}

export async function listGlobalSkillsForAgent(agentId: string): Promise<GlobalSkillRecord[]> {
  const normalizedAgentId = normalizeString(agentId);
  if (!normalizedAgentId) {
    return [];
  }
  if (normalizedAgentId === ROOT_AGENT_ID) {
    return listGlobalSkills();
  }
  const skills = await listGlobalSkills();
  return inheritCodeManagedRootSkills(
    skills.filter(skill => skill.agentIds.includes(normalizedAgentId)),
    normalizedAgentId
  );
}

export async function addGlobalSkillsToAgent(
  agentId: string,
  skillIds: string[]
): Promise<GlobalSkillRecord[]> {
  const normalizedAgentId = normalizeString(agentId);
  if (!normalizedAgentId) {
    return [];
  }
  if (normalizedAgentId === ROOT_AGENT_ID) {
    return listGlobalSkills();
  }

  const desiredIds = new Set(normalizeUniqueIds(skillIds));
  if (desiredIds.size === 0) {
    return listGlobalSkillsForAgent(normalizedAgentId);
  }

  return serializeWrite(async () => {
    const store = await readStore();
    let changed = false;
    const now = new Date().toISOString();

    store.skills = store.skills.map(skill => {
      if (isCodeManagedRootSkillId(skill.id)) return skill;
      if (!desiredIds.has(skill.id) || skill.agentIds.includes(normalizedAgentId)) {
        return skill;
      }

      changed = true;
      return {
        ...skill,
        agentIds: [...skill.agentIds, normalizedAgentId],
        updatedAt: now,
      };
    });

    if (changed) {
      await writeStore(store);
    }

    return inheritCodeManagedRootSkills(
      store.skills.filter(skill => skill.agentIds.includes(normalizedAgentId)).map(enrichSkillDisplay),
      normalizedAgentId
    );
  });
}

export async function replaceGlobalSkillsForAgent(
  agentId: string,
  skillIds: string[]
): Promise<GlobalSkillRecord[]> {
  const normalizedAgentId = normalizeString(agentId);
  if (!normalizedAgentId) {
    return [];
  }
  if (normalizedAgentId === ROOT_AGENT_ID) {
    return listGlobalSkills();
  }
  const desiredIds = new Set(normalizeUniqueIds(skillIds));

  return serializeWrite(async () => {
    const store = await readStore();
    store.skills = store.skills.map(skill => {
      if (isCodeManagedRootSkillId(skill.id)) return skill;
      const hasAgent = skill.agentIds.includes(normalizedAgentId);
      const shouldHaveAgent = desiredIds.has(skill.id);
      if (hasAgent === shouldHaveAgent) {
        return skill;
      }

      const nextAgentIds = shouldHaveAgent
        ? [...skill.agentIds, normalizedAgentId]
        : skill.agentIds.filter(entry => entry !== normalizedAgentId);

      return {
        ...skill,
        agentIds: nextAgentIds,
        updatedAt: new Date().toISOString(),
      };
    });

    await writeStore(store);
    return inheritCodeManagedRootSkills(
      store.skills.filter(skill => skill.agentIds.includes(normalizedAgentId)).map(enrichSkillDisplay),
      normalizedAgentId
    );
  });
}

export const GLOBAL_SKILL_LIMITS = {
  maxNameLength: MAX_SKILL_NAME_LENGTH,
  maxDescriptionLength: MAX_DESCRIPTION_LENGTH,
  maxContentBytes: MAX_CONTENT_BYTES,
  maxActionsPerSkill: MAX_ACTIONS_PER_SKILL,
  maxActionNameLength: MAX_ACTION_NAME_LENGTH,
  maxActionDescriptionLength: MAX_ACTION_DESCRIPTION_LENGTH,
  maxActionContentBytes: MAX_ACTION_CONTENT_BYTES,
} as const;
