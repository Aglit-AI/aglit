import type { ToolExecutionRecord } from '@aglit-ai/types';

import { normalizeToolIdentifier } from '../toolIdentifiers';

const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;

const identity = (tool: ToolExecutionRecord): string | undefined =>
  (typeof tool.id === 'string' ? tool.id.trim() : '') ||
  (typeof tool.toolUseId === 'string' ? tool.toolUseId.trim() : '') || undefined;

const invocation = (tool: ToolExecutionRecord): string | undefined => {
  const metadata = object(tool.metadata);
  const resultMeta = object(object(tool.result)?._meta);
  const executionMeta = object((tool as ToolExecutionRecord & { _meta?: unknown })._meta);
  const value = metadata?.openAutomationInvocationId ??
    resultMeta?.openAutomationInvocationId ?? executionMeta?.openAutomationInvocationId;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
};

const nativeAudit = (tool: ToolExecutionRecord): boolean =>
  object(tool.metadata)?.source === 'open_automation' || object(tool.metadata)?.nativeActionAudit === true;

/** Presentation only. The original execution and approval records stay intact. */
export const getNativeActionExecutions = (tool: ToolExecutionRecord): ToolExecutionRecord[] => {
  const value = object(tool.metadata)?.nativeActionExecutions;
  return Array.isArray(value)
    ? value.filter((item): item is ToolExecutionRecord =>
        Boolean(object(item)) && typeof item.id === 'string' && typeof item.toolName === 'string')
    : [];
};

/** Prefer the host's display label; normalize method names only for saved legacy audits. */
export const getNativeActionLabel = (tool: ToolExecutionRecord): string => {
  const metadata = object(tool.metadata);
  const label = metadata?.nativeActionLabel;
  const method = typeof metadata?.nativeTool === 'string' ? metadata.nativeTool : 'Device action';
  // Older receipts saved the raw method as their label. Format those as well.
  const source = typeof label === 'string' && label.trim() ? label.trim() : method;
  const words = source.replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_./-]+/g, ' ').trim()
    .replace(/\bCdp\b/gi, 'CDP').replace(/\bDom\b/gi, 'DOM');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** A native action is nested only when its host-recorded parent is in this same
 * conversation page. Unmatched actions and distinct retries remain visible. */
export const groupNativeActionExecutions = (
  tools: ToolExecutionRecord[]
): ToolExecutionRecord[] => {
  const parentsById = new Map<string, ToolExecutionRecord>();
  const parentsByInvocation = new Map<string, ToolExecutionRecord>();
  for (const tool of tools) {
    if (nativeAudit(tool)) continue;
    const name = normalizeToolIdentifier(tool.toolName);
    if (name !== 'p1_computer_use' && name !== 'p1_browser_use') continue;
    const id = identity(tool);
    if (id) parentsById.set(id, tool);
    const key = invocation(tool);
    if (key) parentsByInvocation.set(name + ':' + key, tool);
  }
  const children = new Map<ToolExecutionRecord, ToolExecutionRecord[]>();
  const nested = new Set<ToolExecutionRecord>();
  for (const tool of tools) {
    if (!nativeAudit(tool)) continue;
    const name = normalizeToolIdentifier(tool.toolName);
    const parentId = object(tool.metadata)?.parentExecutionId;
    const key = invocation(tool);
    const parent = (typeof parentId === 'string' ? parentsById.get(parentId) : undefined) ??
      (key ? parentsByInvocation.get(name + ':' + key) : undefined);
    if (!parent || parent === tool || normalizeToolIdentifier(parent.toolName) !== name) continue;
    const group = children.get(parent) ?? [];
    group.push(tool);
    children.set(parent, group);
    nested.add(tool);
  }
  if (!nested.size) return tools;
  return tools.filter(tool => !nested.has(tool)).map(tool => {
    const additions = children.get(tool);
    if (!additions) return tool;
    const byId = new Map<string, ToolExecutionRecord>();
    for (const child of [...getNativeActionExecutions(tool), ...additions]) {
      const id = identity(child);
      if (id) byId.set(id, child);
    }
    return {
      ...tool,
      metadata: { ...tool.metadata, nativeActionExecutions: [...byId.values()] },
    } as ToolExecutionRecord;
  });
};
