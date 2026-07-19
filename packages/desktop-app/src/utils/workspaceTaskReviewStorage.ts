export type WorkspaceTaskReviewUpdate = {
  text: string;
  markdown?: string;
  updatedAt: number;
  rangeStartMs?: number;
};

export type WorkspaceTaskReviewScope = {
  workspaceId?: string | null;
  agentId?: string | null;
};

type WorkspaceTaskReviewReadOptions = WorkspaceTaskReviewScope & {
  legacyRangeStartMs?: number | null;
};

export const WORKSPACE_TASK_REVIEW_UPDATED_EVENT = 'aglit:workspace-task-review-updated';

const STORAGE_KEY_PREFIX = 'aglit:workspace-task-review:v1';

const normalizeScopePart = (value: string | null | undefined, fallback: string): string => {
  const normalized = value?.trim();
  return encodeURIComponent(normalized || fallback);
};

export const getWorkspaceTaskReviewStorageKey = ({
  workspaceId,
  agentId,
}: WorkspaceTaskReviewScope): string =>
  `${STORAGE_KEY_PREFIX}:${normalizeScopePart(workspaceId, 'workspace')}:${normalizeScopePart(
    agentId,
    'agent'
  )}`;

const getLegacyTaskReviewStorageKey = ({
  workspaceId,
  agentId,
  legacyRangeStartMs,
}: WorkspaceTaskReviewReadOptions): string =>
  `aglit:task-review-update:${workspaceId?.trim() || 'workspace'}:${
    agentId?.trim() || 'agent'
  }:${legacyRangeStartMs ?? 'range'}`;

const parseWorkspaceTaskReviewUpdate = (raw: string | null): WorkspaceTaskReviewUpdate | null => {
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<WorkspaceTaskReviewUpdate>;
    if (typeof parsed.text !== 'string' || !parsed.text.trim()) {
      return null;
    }
    return {
      text: parsed.text.trim(),
      markdown: typeof parsed.markdown === 'string' ? parsed.markdown : undefined,
      updatedAt:
        typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt)
          ? parsed.updatedAt
          : Date.now(),
      rangeStartMs:
        typeof parsed.rangeStartMs === 'number' && Number.isFinite(parsed.rangeStartMs)
          ? parsed.rangeStartMs
          : undefined,
    };
  } catch {
    return null;
  }
};

export const readWorkspaceTaskReviewUpdate = (
  options: WorkspaceTaskReviewReadOptions
): WorkspaceTaskReviewUpdate | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const storageKey = getWorkspaceTaskReviewStorageKey(options);
    const persisted = parseWorkspaceTaskReviewUpdate(window.localStorage.getItem(storageKey));
    if (persisted) {
      return persisted;
    }

    if (options.legacyRangeStartMs == null) {
      return null;
    }
    const legacy = parseWorkspaceTaskReviewUpdate(
      window.localStorage.getItem(getLegacyTaskReviewStorageKey(options))
    );
    if (!legacy) {
      return null;
    }
    const migrated = {
      ...legacy,
      rangeStartMs: options.legacyRangeStartMs,
    };
    window.localStorage.setItem(storageKey, JSON.stringify(migrated));
    return migrated;
  } catch {
    return null;
  }
};

export const persistWorkspaceTaskReviewUpdate = (
  scope: WorkspaceTaskReviewScope,
  update: WorkspaceTaskReviewUpdate
): void => {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(getWorkspaceTaskReviewStorageKey(scope), JSON.stringify(update));
    window.dispatchEvent(
      new CustomEvent(WORKSPACE_TASK_REVIEW_UPDATED_EVENT, {
        detail: {
          workspaceId: scope.workspaceId?.trim() || null,
          agentId: scope.agentId?.trim() || null,
        },
      })
    );
  } catch {
    // Workspace updates are best effort; storage failures must not break the header.
  }
};

const stripMarkdownDecoration = (value: string): string =>
  value
    .replace(/^#{1,6}\s*/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/^>\s*/, '')
    .replace(/\*\*|__|\*|_/g, '')
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

const GENERIC_AUDIT_HEADINGS = new Set([
  'task update',
  'task updates',
  'workspace task update',
  'workspace task updates',
  'latest workspace audit',
  'audit',
  'todos',
  'blockers',
]);

const makeConciseSentence = (value: string, maxLength = 160): string => {
  const cleaned = stripMarkdownDecoration(value).replace(/^(?:title|summary|status)\s*:\s*/i, '');
  const firstSentence = cleaned.match(/^.+?[.!?](?:\s|$)/)?.[0]?.trim() || cleaned;
  if (firstSentence.length <= maxLength) {
    return firstSentence;
  }
  const clipped = firstSentence.slice(0, maxLength - 1);
  const wordBoundary = clipped.lastIndexOf(' ');
  return `${clipped.slice(0, wordBoundary > 80 ? wordBoundary : clipped.length).trimEnd()}…`;
};

export const extractWorkspaceTaskReviewTitle = (value: string): string => {
  const lines = value
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);

  for (const label of ['title', 'summary', 'status']) {
    const candidate = lines.find(line => new RegExp(`^${label}\\s*:`, 'i').test(line));
    if (candidate) {
      const concise = makeConciseSentence(candidate);
      if (concise) {
        return concise;
      }
    }
  }

  for (const line of lines) {
    if (/^[-*]\s*\[[ x-]\]/i.test(line)) {
      continue;
    }
    const concise = makeConciseSentence(line);
    if (!concise || GENERIC_AUDIT_HEADINGS.has(concise.replace(/:$/, '').toLowerCase())) {
      continue;
    }
    return concise;
  }

  return makeConciseSentence(value);
};

export const formatWorkspaceTaskReviewUpdatedAgo = (
  timestamp: number | null | undefined
): string => {
  if (!timestamp) {
    return 'No update yet';
  }
  const diffMs = Math.max(0, Date.now() - timestamp);
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diffMs < minute) {
    return 'Last update just now';
  }
  if (diffMs < hour) {
    return `Last update ${Math.floor(diffMs / minute)}m ago`;
  }
  if (diffMs < day) {
    return `Last update ${Math.floor(diffMs / hour)}h ago`;
  }
  return `Last update ${Math.floor(diffMs / day)}d ago`;
};
