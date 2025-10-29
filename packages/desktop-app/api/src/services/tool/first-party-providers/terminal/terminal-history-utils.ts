import { CallToolResult } from '@aglit-ai/types';

export interface TerminalHistoryPaths {
  sessionId: string;
  terminalId: string;
  agentId: string;
  storageNamespace: string;
  commandHistoryPath: string;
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
  const resolvedAgentId = agentId && agentId.trim() ? agentId : 'default';
  const resolvedSessionId = sessionId && sessionId.trim() ? sessionId : terminalId;
  const resolvedTerminalId = terminalId && terminalId.trim() ? terminalId : resolvedSessionId;
  const storageNamespace = `agents/${resolvedAgentId}/sessions/${resolvedSessionId}/terminals/${resolvedTerminalId}/terminal`;

  return {
    sessionId: resolvedSessionId,
    terminalId: resolvedTerminalId,
    agentId: resolvedAgentId,
    storageNamespace,
    commandHistoryPath: `${storageNamespace}/commandHistory.json`,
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
  options?: { includeInstructions?: boolean }
): CallToolResult {
  if (!sessionId) {
    return result;
  }

  const { includeInstructions = true } = options || {};
  const paths = buildTerminalHistoryPaths(sessionId, terminalId, agentId);

  const content = Array.isArray(result.content) ? [...result.content] : [];

  if (includeInstructions) {
    const tipText = `\n\n**Explore Terminal History**\n- Storage namespace: \`${paths.storageNamespace}\`\n- Command history JSON: \`${paths.commandHistoryPath}\`\n- Inspect via StorageManager: \`storageManager.get('${paths.storageNamespace}', 'commandHistory')\`\n- Individual command artifacts: \`${paths.commandsDir}\`\n- Logs & buffers: \`${paths.logsDir}\`, \`${paths.terminalBufferDir}\`\n- Snapshots: \`${paths.snapshotsDir}\`\nTry: \`cat ${paths.commandHistoryPath} | jq '.[] | select(.exitCode != 0)'\` to surface failed commands.`;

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
        text: `**Explore Terminal History**\n- Storage namespace: \`${paths.storageNamespace}\`\n- Command history JSON: \`${paths.commandHistoryPath}\`\n- Individual command artifacts: \`${paths.commandsDir}\`\n- Logs: \`${paths.logsDir}\`\n- Snapshots: \`${paths.snapshotsDir}\``
      });
    }
  }

  const updatedResult: CallToolResult = {
    ...result,
    content,
    _meta: {
      ...result._meta,
      terminal: {
        ...(result._meta?.terminal ?? {}),
        sessionId: paths.sessionId,
        terminalId: paths.terminalId,
        agentId: paths.agentId,
        storageNamespace: paths.storageNamespace,
        commandHistoryPath: paths.commandHistoryPath,
        metadataPath: paths.metadataPath,
        commandsDir: paths.commandsDir,
        logsDir: paths.logsDir,
        snapshotsDir: paths.snapshotsDir,
        terminalBufferDir: paths.terminalBufferDir
      }
    }
  };

  return updatedResult;
}
