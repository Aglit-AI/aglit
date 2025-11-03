import { CallToolResult } from '@aglit-ai/types';
import { TerminalService } from '../../../core/terminal-service';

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
    terminalBufferDir: `${storageNamespace}/terminalBuffer`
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

  const terminalMetadata =
    metadataMode === 'minimal'
      ? ({
          terminalId: paths.terminalId,
          terminalJsonPath: paths.terminalJsonPath,
        } as const)
      : ({
          sessionId: paths.sessionId,
          terminalId: paths.terminalId,
          agentId: paths.agentId,
          storageNamespace: paths.storageNamespace,
          terminalJsonPath: paths.terminalJsonPath,
          metadataPath: paths.metadataPath,
          commandsDir: paths.commandsDir,
          logsDir: paths.logsDir,
          snapshotsDir: paths.snapshotsDir,
          terminalBufferDir: paths.terminalBufferDir,
        } as const);

  if (includeInstructions) {
    const tipText = `\n\n**Explore Terminal History**\n- Storage namespace: \`${paths.storageNamespace}\`\n- Terminal data file: \`${paths.terminalJsonPath}\` (contains command-history, metadata, and terminalBacklog)\n- View full terminal output: \`jq '.terminalBacklog.content' ${paths.terminalJsonPath}\`\n- View command history: \`jq '."command-history"' ${paths.terminalJsonPath}\`\n- Individual command artifacts: \`${paths.commandsDir}\`\n- Logs & buffers: \`${paths.logsDir}\`, \`${paths.terminalBufferDir}\`\n- Snapshots: \`${paths.snapshotsDir}\`\nTry: \`jq '."command-history"[] | select(.exitCode != 0)' ${paths.terminalJsonPath}\` to surface failed commands.`;

    const firstTextEntryIndex = content.findIndex(entry => entry?.type === 'text' && typeof entry.text === 'string');
    if (firstTextEntryIndex >= 0) {
      const entry = content[firstTextEntryIndex];
      content[firstTextEntryIndex] = {
        ...entry,
        text: `${entry.text}${tipText}`
      };
    } else {
      content.push({
        type: 'text',
        text: `**Explore Terminal History**\n- Storage namespace: \`${paths.storageNamespace}\`\n- Terminal data file: \`${paths.terminalJsonPath}\` (contains command-history, metadata, and terminalBacklog)\n- View full output: \`jq '.terminalBacklog.content' ${paths.terminalJsonPath}\`\n- View command history: \`jq '."command-history"' ${paths.terminalJsonPath}\`\n- Individual command artifacts: \`${paths.commandsDir}\`\n- Logs: \`${paths.logsDir}\`\n- Snapshots: \`${paths.snapshotsDir}\``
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
      }
    }
  };

  if (!updatedResult.metadata || typeof updatedResult.metadata !== 'object') {
    (updatedResult as any).metadata = {};
  }

  const targetMetadata = updatedResult.metadata as Record<string, unknown>;
  if (metadataMode === 'minimal') {
    Object.assign(targetMetadata, {
      terminalId: paths.terminalId,
      terminalJsonPath: paths.terminalJsonPath,
    });
  } else {
    Object.assign(targetMetadata, {
      terminalSessionId: paths.terminalId,
      sessionId: paths.sessionId,
      terminalId: paths.terminalId,
      agentId: paths.agentId,
      terminalJsonPath: paths.terminalJsonPath,
    });
  }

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
