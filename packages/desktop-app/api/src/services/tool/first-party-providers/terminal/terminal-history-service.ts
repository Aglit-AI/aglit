import { CallToolResult } from '@aglit-ai/types';
import { TerminalService } from '../../../core/terminal/terminal-automation-service';

export interface TerminalHistoryPaths {
  sessionId: string;
  terminalId: string;
  agentId: string;
  storageNamespace: string;
  terminalJsonPath: string;
  metadataPath: string;
  commandsDir: string;
  logsDir: string;
  snapshotsDir: string;
  terminalBufferDir: string;
}

const SHARED_ROOT_PREFIX = '~/.aglit-ai';

const toSharedPath = (value?: string): string | undefined => {
  if (!value) {
    return undefined;
  }

  if (value.startsWith(`${SHARED_ROOT_PREFIX}/`) || value === SHARED_ROOT_PREFIX) {
    return value;
  }

  const trimmed = value.replace(/^\/+/, '');
  if (!trimmed) {
    return SHARED_ROOT_PREFIX;
  }

  return `${SHARED_ROOT_PREFIX}/${trimmed}`;
};

export function buildTerminalHistoryPaths(
  sessionId: string,
  terminalId: string,
  agentId?: string
): TerminalHistoryPaths {
  if (!sessionId || !sessionId.trim()) {
    throw new Error('sessionId is required to build terminal history paths.');
  }
  if (!terminalId || !terminalId.trim()) {
    throw new Error('terminalId is required to build terminal history paths.');
  }

  const resolvedAgentId = agentId && agentId.trim() ? agentId : 'default';
  const resolvedSessionId = sessionId.trim();
  const resolvedTerminalId = terminalId.trim();
  const storageNamespace = `agents/${resolvedAgentId}/sessions/${resolvedSessionId}/terminals/${resolvedTerminalId}/terminal`;

  return {
    sessionId: resolvedSessionId,
    terminalId: resolvedTerminalId,
    agentId: resolvedAgentId,
    storageNamespace,
    terminalJsonPath: `${storageNamespace}.json`,
    metadataPath: `${storageNamespace}/metadata.json`,
    commandsDir: `${storageNamespace}/commands`,
    logsDir: `${storageNamespace}/logs`,
    snapshotsDir: `${storageNamespace}/snapshots`,
    terminalBufferDir: `${storageNamespace}/terminalBuffer`,
  };
}

export function augmentResultWithTerminalHistory(
  result: CallToolResult,
  sessionId: string,
  terminalId: string,
  agentId?: string,
  options?: { includeInstructions?: boolean; metadataMode?: 'full' | 'minimal' }
): CallToolResult {
  if (!sessionId) {
    return result;
  }

  const { includeInstructions = true, metadataMode = 'full' } = options || {};
  const paths = buildTerminalHistoryPaths(sessionId, terminalId, agentId);

  const content = Array.isArray(result.content) ? [...result.content] : [];

  const sharedTerminalJsonPath = toSharedPath(paths.terminalJsonPath);

  const terminalMetadata =
    metadataMode === 'minimal'
      ? ({
          terminalId: paths.terminalId,
          terminalJsonPath: sharedTerminalJsonPath ?? paths.terminalJsonPath,
        } as const)
      : ({
          sessionId: paths.sessionId,
          terminalId: paths.terminalId,
          agentId: paths.agentId,
          terminalJsonPath: sharedTerminalJsonPath ?? paths.terminalJsonPath,
        } as const);

  if (includeInstructions) {
    const terminalPathLabel = sharedTerminalJsonPath ?? paths.terminalJsonPath;
    const tipText = `\n\n**Explore Terminal History**\nTerminal log: \`${terminalPathLabel}\`\n- View full output: \`jq '.terminalBacklog.content' ${terminalPathLabel}\`\n- View command history: \`jq '."command-history"' ${terminalPathLabel}\`\n- Surface failures: \`jq '."command-history"[] | select(.exitCode != 0)' ${terminalPathLabel}\``;

    const firstTextEntryIndex = content.findIndex(entry => entry?.type === 'text');
    if (firstTextEntryIndex >= 0) {
      const entry = content[firstTextEntryIndex];
      if (entry.type === 'text') {
        content[firstTextEntryIndex] = {
          ...entry,
          text: `${entry.text}${tipText}`,
        };
      }
    } else {
      content.push({
        type: 'text',
        text: `**Explore Terminal History**\nTerminal log: \`${terminalPathLabel}\`\n- View full output: \`jq '.terminalBacklog.content' ${terminalPathLabel}\`\n- View command history: \`jq '."command-history"' ${terminalPathLabel}\`\n- Surface failures: \`jq '."command-history"[] | select(.exitCode != 0)' ${terminalPathLabel}\``,
      });
    }
  }

  const updatedResult: CallToolResult = {
    ...result,
    content,
    _meta: {
      ...result._meta,
      ...(metadataMode !== 'minimal' ? { terminalSessionId: paths.terminalId } : {}),
      terminalId: paths.terminalId,
      ...(metadataMode !== 'minimal' ? { terminalAgentId: paths.agentId } : {}),
      terminal: {
        ...(result._meta?.terminal ?? {}),
        ...terminalMetadata,
      },
    },
  };

  if (!updatedResult.metadata || typeof updatedResult.metadata !== 'object') {
    (updatedResult as any).metadata = {};
  }

  const targetMetadata = updatedResult.metadata as Record<string, unknown>;
  Object.assign(
    targetMetadata,
    metadataMode === 'minimal'
      ? {
          terminalId: paths.terminalId,
          terminalJsonPath: sharedTerminalJsonPath ?? paths.terminalJsonPath,
        }
      : {
          terminalSessionId: paths.terminalId,
          sessionId: paths.sessionId,
          terminalId: paths.terminalId,
          agentId: paths.agentId,
          terminalJsonPath: sharedTerminalJsonPath ?? paths.terminalJsonPath,
        }
  );

  return updatedResult;
}

export function resolveTerminalIdSelection(
  terminalService: TerminalService,
  options: {
    requestedId?: string;
    contextTerminalId?: string;
    conversationSessionId?: string;
  }
): string | undefined {
  const { requestedId, contextTerminalId, conversationSessionId } = options;

  const normalizedRequest = requestedId?.trim();

  if (normalizedRequest && normalizedRequest.length > 0 && normalizedRequest !== 'default') {
    return normalizedRequest;
  }

  if (contextTerminalId && contextTerminalId.trim().length > 0) {
    return contextTerminalId.trim();
  }

  if (conversationSessionId) {
    const latest = terminalService.getLatestTerminalId(conversationSessionId.trim());
    if (latest) {
      return latest;
    }
    if (normalizedRequest === 'default') {
      return undefined;
    }
  }

  return undefined;
}
