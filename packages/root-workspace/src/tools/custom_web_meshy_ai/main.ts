#!/usr/bin/env -S npx ts-node
import type { MeshyWebToolOutput } from './shared/action-tool-types';
import { resolveToolInput, finalizeWebToolOutput, resetWebToolRuntimeState } from '../web-sdk';
import { GENERATED_ACTION_HANDLERS } from './actions/generated';

type MeshyTabSnapshot = {
  tabId?: string | number;
  url?: string;
  active?: boolean;
};

type MeshyLink = {
  url?: string;
  [key: string]: unknown;
};

type TexturingResolutionInput = {
  createdUrl?: string;
  createdSnapshot?: { taskId?: string; url?: string };
  origin: string;
  awaitMode: boolean;
};

export const __internal_CREDITS_ERROR_RE_SOURCE =
  '(insufficient\\s+credits|out\\s+of\\s+credits|not\\s+enough\\s+credits)';

const normalizeTabId = (value: unknown): string | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return String(Math.trunc(value));
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
};

const isMeshyUrl = (value?: string): boolean => /app\.meshy\.ai/i.test(String(value || ''));

const extractTaskIdFromUrl = (value?: string): string | undefined => {
  const text = String(value || '');
  const match = text.match(
    /[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i
  );
  return match?.[0]?.toLowerCase();
};

export const __internal_extractCreditsErrorFromText = (
  value: string,
  options?: { ctaPresent?: boolean }
): string | null => {
  const text = String(value || '');
  const re = new RegExp(__internal_CREDITS_ERROR_RE_SOURCE, 'i');
  if (re.test(text)) {
    return text.match(re)?.[0] || 'credits_error';
  }

  if (options?.ctaPresent && /\bcredits?\s*[:=]?\s*0\b/i.test(text)) {
    return 'credits_0_with_cta';
  }

  return null;
};

export const __internal_isTexturedModelUrl = (url: string): boolean =>
  /\/output\/textured(\.|\/)/i.test(String(url || ''));

export const __internal_pickLinkByFormat = (
  links: MeshyLink[],
  format: string,
  options?: { requireTextured?: boolean; preferTextured?: boolean }
): MeshyLink | null => {
  const normalizedFormat = String(format || '')
    .trim()
    .toLowerCase();
  if (!normalizedFormat) return null;

  const candidates = (Array.isArray(links) ? links : []).filter(link =>
    String(link?.url || '')
      .toLowerCase()
      .includes(`.${normalizedFormat}`)
  );
  if (candidates.length === 0) return null;

  if (normalizedFormat === 'stl') {
    return candidates[0] || null;
  }

  const textured = candidates.find(link => __internal_isTexturedModelUrl(String(link?.url || '')));
  if (options?.requireTextured) {
    return textured || null;
  }
  if (options?.preferTextured && textured) {
    return textured;
  }

  return candidates[0] || null;
};

export const __internal_resolveTexturingTaskResolution = (input: TexturingResolutionInput) => {
  const createdTaskId = extractTaskIdFromUrl(input.createdUrl);
  if (createdTaskId) {
    return {
      createdTaskId,
      taskResolution: 'created_url' as const,
    };
  }

  const snapshotTaskId = input.createdSnapshot?.taskId?.trim();
  if (snapshotTaskId) {
    return {
      createdTaskId: snapshotTaskId,
      taskResolution: 'library_snapshot' as const,
    };
  }

  if (input.awaitMode) {
    throw new Error(
      'Could not resolve the created Meshy task ID for texturing. Refusing to download an unrelated latest asset.'
    );
  }

  return {
    createdTaskId: undefined,
    taskResolution: 'unresolved' as const,
  };
};

export const __internal_resolveDedicatedMeshyWindowId = (input: {
  dedicatedWindowId?: string;
  createdTabId?: string;
  tabs?: MeshyTabSnapshot[];
}): string | null => {
  const tabs = Array.isArray(input.tabs) ? input.tabs : [];
  const createdTabId = normalizeTabId(input.createdTabId);
  if (createdTabId && tabs.some(tab => normalizeTabId(tab.tabId) === createdTabId)) {
    return createdTabId;
  }

  const dedicatedWindowId = normalizeTabId(input.dedicatedWindowId);
  const dedicatedTab = tabs.find(tab => normalizeTabId(tab.tabId) === dedicatedWindowId);
  if (dedicatedWindowId && dedicatedTab && isMeshyUrl(dedicatedTab.url)) {
    return dedicatedWindowId;
  }

  const nonActiveMeshy = tabs.find(tab => !tab.active && isMeshyUrl(tab.url));
  const recoveredId = normalizeTabId(nonActiveMeshy?.tabId);
  return recoveredId || null;
};

export const __internal_resolveMeshySessionWindowId = (input: {
  savedWindowId?: string;
  requestedWindowId?: string;
  reuseWindowId?: boolean;
}): string | undefined => {
  if (!input.reuseWindowId) return undefined;
  const saved = normalizeTabId(input.savedWindowId);
  const requested = normalizeTabId(input.requestedWindowId);
  if (!saved || !requested) return undefined;
  return saved === requested ? saved : undefined;
};

const TOOL_ID = 'custom_web_meshy_ai';

const parseAction = (input: Record<string, unknown>): string => {
  const value = input.action;
  return typeof value === 'string' ? value.trim() : '';
};

const emitAndExit = (payload: MeshyWebToolOutput) => {
  const serialized = JSON.stringify(finalizeWebToolOutput(payload));
  process.stdout.write(`${serialized}\n`, () => process.exit(0));
};

const runCli = async () => {
  try {
    resetWebToolRuntimeState();
    const rawInput = resolveToolInput({ requireAction: true });
    const action = parseAction(rawInput);
    const handler = GENERATED_ACTION_HANDLERS[action];
    if (!handler) {
      throw new Error(`Unsupported action "${action}" for ${TOOL_ID}.`);
    }

    const data = await handler({ toolId: TOOL_ID, action, input: rawInput });
    const dataRecord =
      data && typeof data === 'object'
        ? (data as Record<string, unknown>)
        : ({} as Record<string, unknown>);
    const successValue =
      typeof dataRecord.success === 'boolean'
        ? dataRecord.success
        : typeof dataRecord.error === 'string'
          ? false
          : true;
    const output = {
      ...dataRecord,
      success: successValue,
      action,
    } as unknown as MeshyWebToolOutput;
    emitAndExit(output);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || 'unknown_error');
    emitAndExit({ success: false, error: message } as MeshyWebToolOutput);
  }
};

const maybeRunAsCli = (): void => {
  const argvEntry = process.argv[1] || '';
  if (!argvEntry.includes('/custom_web_meshy_ai/main')) return;
  void runCli();
};

maybeRunAsCli();
