import fs from 'node:fs/promises';
import path from 'node:path';

type JsonRecord = Record<string, unknown>;

interface ExportSanityResources {
  agents: JsonRecord[];
  tasks: JsonRecord[];
  customTools: JsonRecord[];
  agentOverrides?: JsonRecord[];
  widgets?: JsonRecord[];
  browserProfiles: JsonRecord[];
  containerProfiles: JsonRecord[];
  desktopAppProfiles: JsonRecord[];
}

interface ExportSanityOptions {
  packageRoot: string;
  packageName: string;
  companyLogoUrl?: string;
  primaryAssistantAgentId: string;
  primaryAssistantName: string;
  resources: ExportSanityResources;
}

const BUILTIN_AGENT_IDS = new Set(['root-agent']);
const HTTP_URL_PATTERN = /^https?:\/\//i;
const URI_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:/i;

function asRecord(value: unknown): JsonRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as JsonRecord;
}

function asTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function collectIds(
  resourceName: string,
  values: JsonRecord[],
  errors: string[],
  options?: { idKey?: string }
): Set<string> {
  const idKey = options?.idKey || 'id';
  const ids = new Set<string>();
  for (let index = 0; index < values.length; index += 1) {
    const resource = asRecord(values[index]) || {};
    const id = asTrimmedString(resource[idKey]);
    if (!id) {
      errors.push(`${resourceName}[${index}] is missing a valid ${idKey}.`);
      continue;
    }
    if (ids.has(id)) {
      errors.push(`${resourceName} has a duplicate ${idKey}: ${id}`);
      continue;
    }
    ids.add(id);
  }
  return ids;
}

function resolveLocalFilePath(packageRoot: string, value: string | undefined): string | null {
  if (!value) {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed || HTTP_URL_PATTERN.test(trimmed) || URI_SCHEME_PATTERN.test(trimmed)) {
    return null;
  }
  return path.resolve(packageRoot, trimmed);
}

async function assertFileExists(filePath: string, label: string, errors: string[]): Promise<void> {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) {
      errors.push(`${label} is not a file: ${filePath}`);
    }
  } catch {
    errors.push(`${label} was not found: ${filePath}`);
  }
}

export async function assertExportSanity(options: ExportSanityOptions): Promise<void> {
  const {
    resources,
    packageRoot,
    packageName,
    companyLogoUrl,
    primaryAssistantAgentId,
    primaryAssistantName,
  } = options;
  const errors: string[] = [];

  const agentIds = collectIds('agents', resources.agents || [], errors);
  const taskIds = collectIds('tasks', resources.tasks || [], errors);
  collectIds('customTools', resources.customTools || [], errors);
  const browserProfileIds = collectIds('browserProfiles', resources.browserProfiles || [], errors);
  const terminalProfileIds = collectIds(
    'containerProfiles',
    resources.containerProfiles || [],
    errors
  );
  const desktopAppProfileIds = collectIds(
    'desktopAppProfiles',
    resources.desktopAppProfiles || [],
    errors
  );
  collectIds('widgets', resources.widgets || [], errors);

  const normalizedPrimaryAssistantAgentId = asTrimmedString(primaryAssistantAgentId);
  const normalizedPrimaryAssistantName = asTrimmedString(primaryAssistantName);
  if (!normalizedPrimaryAssistantAgentId) {
    errors.push('primaryAssistantAgentId is required.');
  }
  if (!normalizedPrimaryAssistantName) {
    errors.push('primaryAssistantName is required.');
  }
  if (
    normalizedPrimaryAssistantAgentId &&
    !agentIds.has(normalizedPrimaryAssistantAgentId) &&
    !BUILTIN_AGENT_IDS.has(normalizedPrimaryAssistantAgentId)
  ) {
    errors.push(
      `primaryAssistantAgentId references missing agent: ${normalizedPrimaryAssistantAgentId}`
    );
  }
  if (normalizedPrimaryAssistantAgentId && normalizedPrimaryAssistantName) {
    const primaryAssistant = resources.agents.find(agentRaw => {
      const agent = asRecord(agentRaw) || {};
      return asTrimmedString(agent.id) === normalizedPrimaryAssistantAgentId;
    });
    const exportedAgentName = asTrimmedString(asRecord(primaryAssistant)?.name);
    if (exportedAgentName && exportedAgentName !== normalizedPrimaryAssistantName) {
      errors.push(
        `primaryAssistantName "${normalizedPrimaryAssistantName}" does not match agent "${normalizedPrimaryAssistantAgentId}" name "${exportedAgentName}".`
      );
    }
  }

  for (const agentRaw of resources.agents || []) {
    const agent = asRecord(agentRaw) || {};
    const agentId = asTrimmedString(agent.id) || '<unknown-agent>';
    const security = asRecord(agent.securityConfig);
    if (security) {
      const browserProfileId = asTrimmedString(security.browserProfileId);
      if (browserProfileId && !browserProfileIds.has(browserProfileId)) {
        errors.push(`Agent ${agentId} references missing browser profile: ${browserProfileId}`);
      }
      const terminalProfileId = asTrimmedString(security.terminalProfileId);
      if (terminalProfileId && !terminalProfileIds.has(terminalProfileId)) {
        errors.push(`Agent ${agentId} references missing terminal profile: ${terminalProfileId}`);
      }
      const desktopAppProfileId = asTrimmedString(security.desktopAppProfileId);
      if (desktopAppProfileId && !desktopAppProfileIds.has(desktopAppProfileId)) {
        errors.push(
          `Agent ${agentId} references missing desktop app profile: ${desktopAppProfileId}`
        );
      }
    }
  }

  for (const taskTemplateRaw of resources.tasks || []) {
    const taskTemplate = asRecord(taskTemplateRaw) || {};
    const taskTemplateId = asTrimmedString(taskTemplate.id) || '<unknown-task-template>';
    const task = asRecord(taskTemplate.task) || {};
    const sequence = asRecord(task.sequence) || {};
    const toolNode = asRecord(sequence.tool) || {};
    const config = asRecord(toolNode.config) || {};

    const args = asRecord(config.arguments) || {};
    const taskAgentId = asTrimmedString(args.agent_id);
    if (taskAgentId && !agentIds.has(taskAgentId) && !BUILTIN_AGENT_IDS.has(taskAgentId)) {
      errors.push(`Task ${taskTemplateId} references unknown agent_id "${taskAgentId}".`);
    }
  }

  for (const widgetRaw of resources.widgets || []) {
    const widget = asRecord(widgetRaw) || {};
    const widgetId = asTrimmedString(widget.id) || '<unknown-widget>';
    const updateTaskId = asTrimmedString(widget.updateTaskId);
    if (updateTaskId && !taskIds.has(updateTaskId)) {
      errors.push(`Widget ${widgetId} references missing updateTaskId: ${updateTaskId}`);
    }

    const icon = asTrimmedString(widget.icon);
    const iconPath = resolveLocalFilePath(packageRoot, icon);
    if (iconPath) {
      await assertFileExists(iconPath, `Widget ${widgetId} icon`, errors);
    }
  }

  const logoPath = resolveLocalFilePath(packageRoot, asTrimmedString(companyLogoUrl));
  if (logoPath) {
    await assertFileExists(logoPath, 'Company logo', errors);
  }

  for (const overrideRaw of resources.agentOverrides || []) {
    const override = asRecord(overrideRaw) || {};
    const agentId = asTrimmedString(override.agentId);
    if (!agentId) {
      errors.push('agentOverrides entry is missing agentId.');
      continue;
    }
    if (!agentIds.has(agentId) && !BUILTIN_AGENT_IDS.has(agentId)) {
      errors.push(`agentOverrides references missing agent: ${agentId}`);
    }
  }

  if (errors.length > 0) {
    const detail = errors.map(error => `- ${error}`).join('\n');
    throw new Error(`Export sanity checks failed for ${packageName}:\n${detail}`);
  }
}
