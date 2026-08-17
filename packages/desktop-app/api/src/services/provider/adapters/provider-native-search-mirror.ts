import path from 'path';

import { BaseRouter } from '../../../utils/base-router';
import type { AdapterInvocationContext } from './base-adapter';
import { parseCodexNativeSearchCommand } from './codex-native-search';

const MIRROR_STATE_KEY = 'providerNativeSearchMirror';

const getMirrorState = (context: AdapterInvocationContext): Set<string> => {
  const existing = context.runtimeState[MIRROR_STATE_KEY];
  if (existing instanceof Set) return existing;
  const created = new Set<string>();
  context.runtimeState[MIRROR_STATE_KEY] = created;
  return created;
};

const resolveCommandOutput = (item: Record<string, unknown>): string => {
  const candidates = [item.aggregated_output, item.output, item.stdout, item.text, item.result];
  for (const candidate of candidates) {
    if (typeof candidate === 'string') return candidate;
  }
  return '';
};

const resolveExitCode = (item: Record<string, unknown>): number | null => {
  const candidates = [item.exit_code, item.exitCode, item.code];
  for (const candidate of candidates) {
    if (typeof candidate === 'number' && Number.isFinite(candidate)) return candidate;
  }
  return null;
};

export const mirrorProviderNativeSearch = async (params: {
  context: AdapterInvocationContext;
  provider: string;
  item: Record<string, unknown>;
  toolReason?: string | null;
}): Promise<void> => {
  const command = typeof params.item.command === 'string' ? params.item.command.trim() : '';
  const parsed = command ? parseCodexNativeSearchCommand(command) : null;
  if (!parsed) return;

  const exitCode = resolveExitCode(params.item);
  if (exitCode !== null && exitCode !== 0 && exitCode !== 1) return;
  const status = typeof params.item.status === 'string' ? params.item.status.toLowerCase() : '';
  if (status && status !== 'completed' && status !== 'success' && status !== 'succeeded') return;

  const { agentId, sessionId, sessionPath } = params.context;
  if (!agentId || !sessionId) return;
  const toolUseId = typeof params.item.id === 'string' ? params.item.id.trim() : '';
  const mirrorKey = toolUseId || command;
  const state = getMirrorState(params.context);
  if (state.has(mirrorKey)) return;
  state.add(mirrorKey);

  const nativeOutput = resolveCommandOutput(params.item);
  const toolReason =
    typeof params.toolReason === 'string' && params.toolReason.trim().length > 0
      ? params.toolReason.trim()
      : `UI: Mirror ${params.provider} ${parsed.request.action}`;
  const request = { ...parsed.request };
  if (
    typeof request.path === 'string' &&
    request.path.trim().length > 0 &&
    !path.isAbsolute(request.path) &&
    typeof params.context.workingDirectory === 'string' &&
    path.isAbsolute(params.context.workingDirectory)
  ) {
    request.path = path.resolve(params.context.workingDirectory, request.path);
  }
  const requestBody = {
    jsonrpc: '2.0',
    id: `provider-native-search-${Date.now()}`,
    params: {
      name: 'p1_file',
      arguments: {
        ...request,
        x_aglit_ai_tool_reason: toolReason,
      },
      context: { sessionId, agentId },
    },
    context: { sessionId, agentId },
    _meta: {
      sessionId,
      conversationSessionId: sessionId,
      sessionPath,
      source: 'provider_native_search_mirror',
      nativeCommand: command,
      nativeOutputLength: nativeOutput.length,
    },
  };

  try {
    await BaseRouter.handleApiRequest(
      {
        method: 'POST',
        path: `/agents/${encodeURIComponent(agentId)}/tools/execute`,
        body: requestBody,
      },
      { isIpc: true, allowError: true }
    );
  } catch (error) {
    console.warn('[ProviderNativeSearchMirror] Failed to mirror native search:', error);
  }
};

export const mirrorCodexNativeSearchJsonl = async (params: {
  context: AdapterInvocationContext;
  output: string;
}): Promise<void> => {
  let lastCodexThought: string | null = null;
  for (const rawLine of params.output.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line.startsWith('{')) continue;

    let event: Record<string, unknown>;
    try {
      const parsed = JSON.parse(line);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      event = parsed as Record<string, unknown>;
    } catch {
      continue;
    }

    if (event.type !== 'item.completed') continue;
    const item = event.item;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const itemRecord = item as Record<string, unknown>;
    const itemType =
      typeof itemRecord.item_type === 'string'
        ? itemRecord.item_type.toLowerCase()
        : typeof itemRecord.type === 'string'
          ? itemRecord.type.toLowerCase()
          : '';
    if (
      (itemType === 'reasoning' || itemType === 'agent_message') &&
      typeof itemRecord.text === 'string' &&
      itemRecord.text.trim().length > 0
    ) {
      lastCodexThought = itemRecord.text.trim();
    }

    await mirrorProviderNativeSearch({
      context: params.context,
      provider: 'codex-native-search',
      item: itemRecord,
      toolReason: lastCodexThought,
    });
  }
};
