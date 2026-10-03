const REMOTE_EMPLOYEE_SELECTION_STORAGE_KEY = 'aglit.remoteEmployeeSelection.v1';

type StorageReader = Pick<Storage, 'getItem'>;
type StorageWriter = Pick<Storage, 'getItem' | 'setItem'>;

const trimNonEmpty = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export const resolveOpenChatStashAgentId = (options: {
  conversationAgentId?: string | null;
  createdSessionAgentId?: string | null;
  explicitRouteAgentId?: string | null;
}): string | null =>
  trimNonEmpty(options.conversationAgentId) ??
  trimNonEmpty(options.createdSessionAgentId) ??
  trimNonEmpty(options.explicitRouteAgentId);

const getDefaultStorage = (): Storage | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

const parseSelections = (raw: string | null): Record<string, string> => {
  if (!raw) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    return Object.fromEntries(
      Object.entries(parsed)
        .map(([key, value]) => [key, trimNonEmpty(value)] as const)
        .filter((entry): entry is readonly [string, string] => Boolean(entry[1]))
    );
  } catch {
    return {};
  }
};

export const buildRemoteEmployeeSelectionScopeKey = (options: {
  deviceId?: string | null;
  workspaceId?: string | null;
}): string | null => {
  const deviceId = trimNonEmpty(options.deviceId);
  const workspaceId = trimNonEmpty(options.workspaceId);
  if (!deviceId || !workspaceId) {
    return null;
  }
  return `${encodeURIComponent(deviceId)}::${encodeURIComponent(workspaceId)}`;
};

export const readRemoteEmployeeSelection = (
  scopeKey: string | null,
  storage: StorageReader | null = getDefaultStorage()
): string | null => {
  if (!scopeKey || !storage) {
    return null;
  }
  try {
    return trimNonEmpty(
      parseSelections(storage.getItem(REMOTE_EMPLOYEE_SELECTION_STORAGE_KEY))[scopeKey]
    );
  } catch {
    return null;
  }
};

export const persistRemoteEmployeeSelection = (
  scopeKey: string | null,
  agentId: string | null | undefined,
  storage: StorageWriter | null = getDefaultStorage()
): void => {
  const normalizedAgentId = trimNonEmpty(agentId);
  if (!scopeKey || !normalizedAgentId || !storage) {
    return;
  }
  try {
    const selections = parseSelections(storage.getItem(REMOTE_EMPLOYEE_SELECTION_STORAGE_KEY));
    if (selections[scopeKey] === normalizedAgentId) {
      return;
    }
    storage.setItem(
      REMOTE_EMPLOYEE_SELECTION_STORAGE_KEY,
      JSON.stringify({ ...selections, [scopeKey]: normalizedAgentId })
    );
  } catch {
    // Persistence must never prevent a selected route from rendering.
  }
};

export const resolveRemoteEmployeeSelection = (options: {
  explicitAgentId?: string | null;
  persistedAgentId?: string | null;
  primaryAssistantId?: string | null;
  rootAgentId: string;
}): string =>
  trimNonEmpty(options.explicitAgentId) ??
  trimNonEmpty(options.persistedAgentId) ??
  trimNonEmpty(options.primaryAssistantId) ??
  options.rootAgentId;
