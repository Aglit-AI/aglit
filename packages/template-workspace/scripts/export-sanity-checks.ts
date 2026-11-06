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
  primaryAssistantEmployeeId: string;
  primaryAssistantName: string;
  resources: ExportSanityResources;
}

const BUILTIN_EMPLOYEE_IDS = new Set(['root-agent']);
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
    primaryAssistantEmployeeId,
    primaryAssistantName,
  } = options;
  const errors: string[] = [];

  const employeeIds = collectIds('agents', resources.agents || [], errors);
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

  const normalizedPrimaryAssistantEmployeeId = asTrimmedString(primaryAssistantEmployeeId);
  const normalizedPrimaryAssistantName = asTrimmedString(primaryAssistantName);
  if (!normalizedPrimaryAssistantEmployeeId) {
    errors.push('primaryAssistantEmployeeId is required.');
  }
  if (!normalizedPrimaryAssistantName) {
    errors.push('primaryAssistantName is required.');
  }
  if (
    normalizedPrimaryAssistantEmployeeId &&
    !employeeIds.has(normalizedPrimaryAssistantEmployeeId) &&
    !BUILTIN_EMPLOYEE_IDS.has(normalizedPrimaryAssistantEmployeeId)
  ) {
    errors.push(
      `primaryAssistantEmployeeId references missing agent: ${normalizedPrimaryAssistantEmployeeId}`
    );
  }
  if (normalizedPrimaryAssistantEmployeeId && normalizedPrimaryAssistantName) {
    const primaryAssistant = resources.agents.find(agentRaw => {
      const agent = asRecord(agentRaw) || {};
      return asTrimmedString(agent.id) === normalizedPrimaryAssistantEmployeeId;
    });
    const exportedAgentName = asTrimmedString(asRecord(primaryAssistant)?.name);
    if (exportedAgentName && exportedAgentName !== normalizedPrimaryAssistantName) {
      errors.push(
        `primaryAssistantName "${normalizedPrimaryAssistantName}" does not match agent "${normalizedPrimaryAssistantEmployeeId}" name "${exportedAgentName}".`
      );
    }
  }

  for (const agentRaw of resources.agents || []) {
    const agent = asRecord(agentRaw) || {};
    const employeeId = asTrimmedString(agent.id) || '<unknown-agent>';
    const security = asRecord(agent.securityConfig);
    if (security) {
      const browserProfileId = asTrimmedString(security.browserProfileId);
      if (browserProfileId && !browserProfileIds.has(browserProfileId)) {
        errors.push(`Agent ${employeeId} references missing browser profile: ${browserProfileId}`);
      }
      const terminalProfileId = asTrimmedString(security.terminalProfileId);
      if (terminalProfileId && !terminalProfileIds.has(terminalProfileId)) {
        errors.push(`Agent ${employeeId} references missing terminal profile: ${terminalProfileId}`);
      }
      const desktopAppProfileId = asTrimmedString(security.desktopAppProfileId);
      if (desktopAppProfileId && !desktopAppProfileIds.has(desktopAppProfileId)) {
        errors.push(
          `Agent ${employeeId} references missing desktop app profile: ${desktopAppProfileId}`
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
    const taskEmployeeId = asTrimmedString(args.employee_id);
    if (taskEmployeeId && !employeeIds.has(taskEmployeeId) && !BUILTIN_EMPLOYEE_IDS.has(taskEmployeeId)) {
      errors.push(`Task ${taskTemplateId} references unknown employee_id "${taskEmployeeId}".`);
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
    const employeeId = asTrimmedString(override.employeeId);
    if (!employeeId) {
      errors.push('agentOverrides entry is missing employeeId.');
      continue;
    }
    if (!employeeIds.has(employeeId) && !BUILTIN_EMPLOYEE_IDS.has(employeeId)) {
      errors.push(`agentOverrides references missing agent: ${employeeId}`);
    }
  }

  if (errors.length > 0) {
    const detail = errors.map(error => `- ${error}`).join('\n');
    throw new Error(`Export sanity checks failed for ${packageName}:\n${detail}`);
  }
}
