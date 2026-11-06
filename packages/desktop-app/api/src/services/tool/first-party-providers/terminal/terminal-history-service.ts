import { CallToolResult } from '@aglit-ai/types';
import * as os from 'node:os';
import { TerminalService } from '../../../core/terminal/terminal-automation-service';
import { PathManager } from '../../../../utils/path-manager';

export interface TerminalHistoryPaths {
  sessionId: string;
  windowId: string;
  employeeId: string;
  storageNamespace: string;
  terminalJsonPath: string;
  metadataPath: string;
  commandsDir: string;
  logsDir: string;
  snapshotsDir: string;
  terminalBufferDir: string;
}

const getShellSessionRoot = (): string => {
  const userDataRoot = PathManager.getUserDataPath().replace(/\\/g, '/').replace(/\/+$/, '');
  const homeRoot = os.homedir().replace(/\\/g, '/').replace(/\/+$/, '');
  return userDataRoot === homeRoot || userDataRoot.startsWith(`${homeRoot}/`)
    ? `~${userDataRoot.slice(homeRoot.length)}`
    : userDataRoot;
};

const toShellSessionPath = (value?: string): string | undefined => {
  if (!value) {
    return undefined;
  }

  const shellSessionRoot = getShellSessionRoot();

  if (value.startsWith(`${shellSessionRoot}/`) || value === shellSessionRoot) {
    return value;
  }

  const trimmed = value.replace(/^\/+/, '');
  if (!trimmed) {
    return shellSessionRoot;
  }

  return `${shellSessionRoot}/${trimmed}`;
};

export function buildTerminalHistoryPaths(
  sessionId: string,
  windowId: string,
  employeeId?: string
): TerminalHistoryPaths {
  if (!sessionId || !sessionId.trim()) {
    throw new Error('sessionId is required to build terminal history paths.');
  }
  if (!windowId || !windowId.trim()) {
    throw new Error('windowId is required to build terminal history paths.');
  }

  const resolvedSessionId = sessionId.trim();
  const resolvedTerminalId = windowId.trim();
  const storageNamespace = `sessions/${resolvedSessionId}/terminals/${resolvedTerminalId}/terminal`;

  return {
    sessionId: resolvedSessionId,
    windowId: resolvedTerminalId,
    employeeId: employeeId && employeeId.trim() ? employeeId.trim() : 'default',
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
  windowId: string,
  employeeId?: string,
  options?: { includeInstructions?: boolean; metadataMode?: 'full' | 'minimal' }
): CallToolResult {
  if (!sessionId) {
    return result;
  }

  const { includeInstructions = true, metadataMode = 'full' } = options || {};
  const paths = buildTerminalHistoryPaths(sessionId, windowId, employeeId);

  const content = Array.isArray(result.content) ? [...result.content] : [];

  const shellTerminalJsonPath = toShellSessionPath(paths.terminalJsonPath);

  const terminalMetadata =
    metadataMode === 'minimal'
      ? ({
          windowId: paths.windowId,
          terminalJsonPath: shellTerminalJsonPath ?? paths.terminalJsonPath,
        } as const)
      : ({
          sessionId: paths.sessionId,
          windowId: paths.windowId,
          employeeId: paths.employeeId,
          terminalJsonPath: shellTerminalJsonPath ?? paths.terminalJsonPath,
        } as const);

  if (includeInstructions) {
    const tipText = `\n\n**Explore Terminal History**\nUse p1_terminal action="view" with windowId="${paths.windowId}" for the full buffer.`;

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
        text: `**Explore Terminal History**\nUse p1_terminal action="view" with windowId="${paths.windowId}" for the full buffer.`,
      });
    }
  }

  const updatedResult: CallToolResult = {
    ...result,
    content,
    _meta: {
      ...result._meta,
      ...(metadataMode !== 'minimal' ? { terminalSessionId: paths.windowId } : {}),
      windowId: paths.windowId,
      ...(metadataMode !== 'minimal' ? { terminalEmployeeId: paths.employeeId } : {}),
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
          windowId: paths.windowId,
          terminalJsonPath: shellTerminalJsonPath ?? paths.terminalJsonPath,
        }
      : {
          terminalSessionId: paths.windowId,
          sessionId: paths.sessionId,
          windowId: paths.windowId,
          employeeId: paths.employeeId,
          terminalJsonPath: shellTerminalJsonPath ?? paths.terminalJsonPath,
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
