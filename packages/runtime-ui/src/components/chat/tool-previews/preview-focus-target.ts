type FocusIdentifier = string | number;

export type ToolPreviewFocusTarget =
  | {
      kind: 'native-stream';
      streamId: string;
      surface: 'browser' | 'computer';
    }
  | {
      kind: 'browser-tab';
      tabId: FocusIdentifier;
      windowId?: FocusIdentifier;
    }
  | {
      kind: 'desktop-target';
      appId?: string;
      windowId?: FocusIdentifier;
      display?: FocusIdentifier;
    };

const toIdentifier = (value: unknown): FocusIdentifier | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return undefined;
};

const toStringIdentifier = (value: unknown): string | undefined => {
  const identifier = toIdentifier(value);
  return identifier == null ? undefined : String(identifier);
};

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;

/**
 * Resolves only backend-authored identifiers. No app/provider/domain inference is allowed here.
 * Explicit previewFocusTarget/focusTarget payloads win; legacy exact identifier fields remain
 * supported so persisted executions can receive the same control.
 */
export const resolveToolPreviewFocusTarget = ({
  args,
  metadata,
}: {
  args?: Record<string, unknown> | null;
  metadata?: Record<string, unknown> | null;
}): ToolPreviewFocusTarget | null => {
  // Compact persisted results can omit their source label. An explicit capability
  // denial still wins over synthetic snapshot IDs and legacy identifier fallbacks.
  if (metadata?.focusSupported === false) return null;
  // Native target bindings are persisted by the backend in the original session.
  // A URL, live selected tab, or a replacement capture cannot identify this proof.
  if (metadata?.source === 'codex_native_control' || metadata?.source === 'open_automation') {
    if (metadata.focusSupported !== true) return null;
    const streamId = toStringIdentifier(metadata.streamId);
    if (streamId) {
      return {
        kind: 'native-stream',
        streamId,
        surface: toIdentifier(metadata.tabId) != null ? 'browser' : 'computer',
      };
    }
    return null;
  }
  const explicitTarget =
    asRecord(metadata?.previewFocusTarget) ??
    asRecord(metadata?.focusTarget) ??
    asRecord(metadata?.previewTarget);
  const sources = [explicitTarget, metadata ?? undefined, args ?? undefined].filter(
    (value): value is Record<string, unknown> => Boolean(value)
  );

  const firstIdentifier = (...keys: string[]): FocusIdentifier | undefined => {
    for (const source of sources) {
      for (const key of keys) {
        const value = toIdentifier(source[key]);
        if (value != null) return value;
      }
    }
    return undefined;
  };
  const firstString = (...keys: string[]): string | undefined => {
    for (const source of sources) {
      for (const key of keys) {
        const value = toStringIdentifier(source[key]);
        if (value) return value;
      }
    }
    return undefined;
  };

  const tabId = firstIdentifier('tabId', 'targetTabId', 'browserTabId');
  const windowId = firstIdentifier('windowId', 'targetWindowId', 'browserWindowId');
  if (tabId != null) {
    return {
      kind: 'browser-tab',
      tabId,
      ...(windowId != null ? { windowId } : {}),
    };
  }

  const appId = firstString('appId', 'targetAppId');
  const display = firstIdentifier('display', 'displayId', 'targetDisplayId');
  if (windowId != null || display != null) {
    return {
      kind: 'desktop-target',
      ...(appId ? { appId } : {}),
      ...(windowId != null ? { windowId } : {}),
      ...(display != null ? { display } : {}),
    };
  }

  return null;
};
