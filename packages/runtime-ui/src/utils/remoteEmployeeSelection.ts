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

export const resolveOpenChatStashEmployeeId = (options: {
  conversationEmployeeId?: string | null;
  createdSessionEmployeeId?: string | null;
  explicitRouteEmployeeId?: string | null;
}): string | null =>
  trimNonEmpty(options.conversationEmployeeId) ??
  trimNonEmpty(options.createdSessionEmployeeId) ??
  trimNonEmpty(options.explicitRouteEmployeeId);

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
}): string | null => {
  const deviceId = trimNonEmpty(options.deviceId);
  if (!deviceId) {
    return null;
  }
  return encodeURIComponent(deviceId);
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
  employeeId: string | null | undefined,
  storage: StorageWriter | null = getDefaultStorage()
): void => {
  const normalizedEmployeeId = trimNonEmpty(employeeId);
  if (!scopeKey || !normalizedEmployeeId || !storage) {
    return;
  }
  try {
    const selections = parseSelections(storage.getItem(REMOTE_EMPLOYEE_SELECTION_STORAGE_KEY));
    if (selections[scopeKey] === normalizedEmployeeId) {
      return;
    }
    storage.setItem(
      REMOTE_EMPLOYEE_SELECTION_STORAGE_KEY,
      JSON.stringify({ ...selections, [scopeKey]: normalizedEmployeeId })
    );
  } catch {
    // Persistence must never prevent a selected route from rendering.
  }
};

export const resolveRemoteEmployeeSelection = (options: {
  explicitEmployeeId?: string | null;
  persistedEmployeeId?: string | null;
  primaryAssistantId?: string | null;
  rootEmployeeId: string;
}): string =>
  trimNonEmpty(options.explicitEmployeeId) ??
  trimNonEmpty(options.persistedEmployeeId) ??
  trimNonEmpty(options.primaryAssistantId) ??
  options.rootEmployeeId;
