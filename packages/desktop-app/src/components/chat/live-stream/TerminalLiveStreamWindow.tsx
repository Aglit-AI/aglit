import { useTypedTranslation } from '@/i18n';

import { type CSSProperties, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { LiveStream, TerminalFrame, ToolAnnotation } from '@aglit-ai/types';
import { deriveStreamTitle } from '@aglit-ai/types';
import { Keyboard, Terminal } from 'lucide-react';

import { resolveSessionAssetSrc } from '../../../utils/sessionAssetUtils';
import { fetchTextWithSignedHeaders } from '../../shared/SecureMedia';
import { LiveStreamWindowFooter, PREVIEW_FOOTER_HEIGHT } from './LiveStreamWindowFooter';
import { LiveStreamWindowHeader } from './LiveStreamWindowHeader';
import { TerminalStreamView } from './TerminalStreamView';
import type { LiveStreamInteractionMode, TerminalStreamWindowProps } from './live-stream-props';
import {
  PREVIEW_COMPACT_HEIGHT,
  PREVIEW_HEADER_HEIGHT,
  PREVIEW_HEIGHT_BORDERLESS,
  PREVIEW_HEIGHT_SIDE,
  PREVIEW_HEIGHT_SIDE_COMPACT,
  PREVIEW_MAX_WIDTH_COMPACT,
} from './live-stream-props';
import { useTerminalStream } from './useTerminalStream';

const TERMINAL_FUNCTION_KEYS = Array.from({ length: 12 }, (_, index) => `F${index + 1}`);
// eslint-disable-next-line no-control-regex
const OSC_SEQUENCE_REGEX = /\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g;
// eslint-disable-next-line no-control-regex
const CSI_SEQUENCE_REGEX = /\u001b\[[0-?]*[ -/]*[@-~]/g;
// eslint-disable-next-line no-control-regex
const ESC_SEQUENCE_REGEX = /\u001b[@-Z\\-_]/g;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_REGEX = /[\u0000-\u001f\u007f]/g;

const terminalModifierKeyRows = (platform: 'mac' | 'windows') => {
  if (platform === 'mac') {
    return [
      { key: 'escape', label: 'Esc' },
      { key: 'command', label: 'Cmd' },
      { key: 'option', label: 'Opt' },
      { key: 'control', label: 'Ctrl' },
      { key: 'shift', label: 'Shift' },
      { key: 'fn', label: 'fn' },
    ];
  }
  return [
    { key: 'escape', label: 'Esc' },
    { key: 'command', label: 'Win' },
    { key: 'alt', label: 'Alt' },
    { key: 'control', label: 'Ctrl' },
    { key: 'shift', label: 'Shift' },
    { key: 'fn', label: 'fn' },
  ];
};

const isMacClient = (): boolean => {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/.test(navigator.platform ?? '');
};

const toTerminalControlChar = (value: string): string => {
  const upper = value.toUpperCase();
  if (!/^[A-Z]$/.test(upper)) return value;
  const code = upper.charCodeAt(0) - 64;
  return String.fromCharCode(code);
};

const terminalFunctionKeySequence = (key: string): string | null => {
  const normalized = key.toUpperCase();
  const map: Record<string, string> = {
    F1: '\u001bOP',
    F2: '\u001bOQ',
    F3: '\u001bOR',
    F4: '\u001bOS',
    F5: '\u001b[15~',
    F6: '\u001b[17~',
    F7: '\u001b[18~',
    F8: '\u001b[19~',
    F9: '\u001b[20~',
    F10: '\u001b[21~',
    F11: '\u001b[23~',
    F12: '\u001b[24~',
  };
  return map[normalized] ?? null;
};

/**
 * Props for TerminalLiveStreamWindow.
 */
export type TerminalLiveStreamWindowProps = TerminalStreamWindowProps;

/**
 * Extract all terminal frames from the frames array.
 */
function getTerminalFrames(frames: LiveStream['frames']): TerminalFrame[] {
  if (!Array.isArray(frames) || frames.length === 0) {
    return [];
  }
  return frames.filter((frame): frame is TerminalFrame => frame.type === 'terminal');
}

/**
 * Get the latest annotation for footer display.
 */
function getLatestAnnotation(annotations: ToolAnnotation[] | undefined): ToolAnnotation | null {
  if (!Array.isArray(annotations) || annotations.length === 0) {
    return null;
  }
  return annotations[annotations.length - 1];
}

/**
 * Format footer text from annotation.
 * Includes tool display name when available: "Tool Name: reason"
 */
function formatFooterText(annotation: ToolAnnotation | null): string | null {
  if (!annotation) {
    return null;
  }

  const reason = annotation.toolReason || annotation.action || null;
  if (!reason) {
    return null;
  }

  // Include tool display name as prefix if available
  const displayName = (annotation as any).displayName;
  if (displayName && typeof displayName === 'string' && displayName.trim()) {
    return `${displayName.trim()}: ${reason}`;
  }

  return reason;
}

/**
 * Format timestamp for display.
 */
function formatTimestamp(ts: number): string {
  const date = new Date(ts);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');
  return `${hours}:${minutes}:${seconds}`;
}

/**
 * Truncate text to show first N characters with ellipsis.
 */
function truncateText(text: string, maxLength: number): string {
  if (!text || text.length <= maxLength) return text;
  return text.slice(0, maxLength) + '…';
}

/**
 * Get latest meaningful line from terminal text for preview.
 */
function getLatestPreviewLine(text: string): string {
  if (!text) return '';
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const candidate = lines[i] ?? '';
    if (!hasVisibleTerminalText(candidate)) {
      continue;
    }
    return candidate.trim();
  }
  return '';
}

function hasVisibleTerminalText(value: string): boolean {
  if (!value) return false;
  const withoutOsc = value.replace(OSC_SEQUENCE_REGEX, '');
  const withoutCsi = withoutOsc.replace(CSI_SEQUENCE_REGEX, '');
  const withoutEsc = withoutCsi.replace(ESC_SEQUENCE_REGEX, '');
  const withoutControls = withoutEsc.replace(CONTROL_CHARS_REGEX, '');
  return withoutControls.trim().length > 0;
}

/**
 * Cache for loaded terminal frame content
 */
const terminalContentCache = new Map<string, string>();

/**
 * Load terminal content from asset path
 */
async function loadTerminalContent(path: string): Promise<string> {
  // Check cache first
  const cached = terminalContentCache.get(path);
  if (cached !== undefined) {
    return cached;
  }

  try {
    const url = resolveSessionAssetSrc([path]);
    if (!url) {
      console.warn('[TerminalLiveStreamWindow] Could not resolve asset URL for frame', { path });
      return '';
    }

    // Use secure fetch with signed headers for remote session requests
    const content = await fetchTextWithSignedHeaders(url);
    // Cache the content
    terminalContentCache.set(path, content);
    return content;
  } catch (error) {
    console.warn(`[TerminalLiveStreamWindow] Error loading terminal content from ${path}:`, error);
    return '';
  }
}

/**
 * TerminalLiveStreamWindow - Renders a terminal stream with xterm.js.
 *
 * Uses:
 * - event.frames (TerminalFrame[]) for terminal content snapshots
 * - event.annotations for footer text (tool reasons)
 * - event.appName/windowName for title
 *
 * Supports two variants:
 * - 'preview': Compact view for dock display (fixed height, smaller controls)
 * - 'full': Expanded view with frame timeline for scrubbing through history
 *
 * Supports two interaction modes (full variant only):
 * - 'replay': View-only mode showing terminal history with frame navigation
 * - 'interact': Interactive mode allowing terminal input
 */
export const TerminalLiveStreamWindow = memo(function TerminalLiveStreamWindow({
  event,
  variant = 'full',
  onClose,
  showControls = true,
  onInput,
  className,
  hideUserActionsFromAgent,
  startFrame,
  zIndex,
  fitPreviewToContent = false,
  compact,
  borderless = false,
}: TerminalLiveStreamWindowProps) {
  const {
    streamId,
    sessionId,
    agentId,
    windowId,
    appName,
    windowName,
    frames,
    annotations,
    status,
  } = event;
  const { t } = useTypedTranslation();
  const logTerminalPreviewDebug = useCallback(
    (message: string, payload?: Record<string, unknown>) => {
      if (variant !== 'preview') return;
      console.info(`[TerminalLivePreviewDebug:${streamId}] ${message}`, payload ?? {});
    },
    [streamId, variant]
  );

  const isPreview = variant === 'preview';
  const sideHeight = compact ? PREVIEW_HEIGHT_SIDE_COMPACT : PREVIEW_HEIGHT_SIDE;
  const basePreviewHeight = sideHeight;
  // In borderless mode, use a smaller fixed height with no header/footer overhead
  const previewHeight =
    borderless && isPreview && fitPreviewToContent
      ? PREVIEW_COMPACT_HEIGHT
      : borderless
        ? PREVIEW_HEIGHT_BORDERLESS
        : basePreviewHeight;
  const containerHeight =
    borderless && isPreview && fitPreviewToContent ? previewHeight : previewHeight - 10;
  const previewBodyHeight = borderless
    ? containerHeight
    : containerHeight - PREVIEW_HEADER_HEIGHT - PREVIEW_FOOTER_HEIGHT;

  // Check if we have the required context for interactive mode
  // Allow interaction as long as we have the required identifiers - the PTY may still be alive
  // even if the session has stopped. The backend will return an error if the resource is gone.
  const hasInteractionContext = Boolean(sessionId && agentId && windowId);

  // Internal mode state - only used in full variant
  const defaultMode: LiveStreamInteractionMode =
    !isPreview && hasInteractionContext ? 'interact' : 'replay';
  const [mode] = useState<LiveStreamInteractionMode>(defaultMode);

  // Interaction is only enabled in 'interact' mode and full variant
  const isInteractive = mode === 'interact' && !isPreview;
  const [showTypePanel, setShowTypePanel] = useState(false);
  const [typeInput, setTypeInput] = useState('');
  const [pendingModifier, setPendingModifier] = useState<string | null>(null);

  // Frame timeline state
  const [showAllFrames, setShowAllFrames] = useState(false);
  const [autoScrollFrames, setAutoScrollFrames] = useState(true);
  const frameStripRef = useRef<HTMLDivElement | null>(null);

  const isStreamStatusRunning = status === 'running' || typeof status !== 'string';
  const shouldStreamLiveTerminal =
    hasInteractionContext && (isInteractive || isStreamStatusRunning);

  // Use terminal stream hook for interactive mode
  // Only enable when we have all required context
  // The hook connects to the live PTY regardless of session status
  const terminalStream = useTerminalStream({
    sessionId: sessionId ?? '',
    streamId,
    terminalSessionId: windowId,
    agentId: agentId ?? '', // hasInteractionContext ensures this is valid when enabled
    enabled: shouldStreamLiveTerminal,
    hideUserActionsFromAgent,
  });

  // Derive display title
  const title = useMemo(() => deriveStreamTitle(appName, windowName), [appName, windowName]);

  useEffect(() => {
    if (!isPreview && mode === 'interact' && !hasInteractionContext) {
      console.warn('[TerminalLiveStreamWindow] Interact mode requested without context', {
        streamId,
        sessionId,
        windowId,
      });
    }
  }, [isPreview, mode, hasInteractionContext, streamId, sessionId, windowId]);

  // Get all terminal frames (deduplicated by timestamp)
  const terminalFrames = useMemo(() => {
    const rawFrames = getTerminalFrames(frames);
    // Deduplicate by timestamp - keep the last frame for each timestamp
    const seenTimestamps = new Map<number, TerminalFrame>();
    for (const frame of rawFrames) {
      seenTimestamps.set(frame.timestamp, frame);
    }
    // Sort by timestamp to maintain order
    return Array.from(seenTimestamps.values()).sort((a, b) => a.timestamp - b.timestamp);
  }, [frames]);

  // Build frame-to-annotation map
  const frameToActionMap = useMemo(() => {
    const map = new Map<number, ToolAnnotation>();
    if (terminalFrames.length === 0 || !annotations?.length) return map;

    const findClosestFrameIndex = (targetTimestamp: number): number => {
      let low = 0;
      let high = terminalFrames.length - 1;

      if (terminalFrames.length === 0) return -1;
      if (targetTimestamp <= terminalFrames[0].timestamp) return 0;
      if (targetTimestamp >= terminalFrames[terminalFrames.length - 1].timestamp)
        return terminalFrames.length - 1;

      while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        if (terminalFrames[mid].timestamp === targetTimestamp) return mid;
        if (terminalFrames[mid].timestamp < targetTimestamp) low = mid + 1;
        else high = mid - 1;
      }

      const lower = Math.max(0, high);
      const upper = Math.min(terminalFrames.length - 1, low);
      const diffLower = Math.abs(targetTimestamp - terminalFrames[lower].timestamp);
      const diffUpper = Math.abs(targetTimestamp - terminalFrames[upper].timestamp);
      return diffLower <= diffUpper ? lower : upper;
    };

    annotations.forEach(annotation => {
      const actionTimestamp = annotation.timestamp;
      if (!Number.isFinite(actionTimestamp)) return;

      const closestFrameIndex = findClosestFrameIndex(actionTimestamp);
      const frame = terminalFrames[closestFrameIndex];
      const minTimeDiff = Math.abs(actionTimestamp - frame.timestamp);

      if (closestFrameIndex >= 0 && minTimeDiff < 10000) {
        map.set(closestFrameIndex, annotation);
      }
    });

    return map;
  }, [terminalFrames, annotations]);

  // Find the frame closest to startFrame timestamp
  const startFrameIndex = useMemo((): number | null => {
    if (startFrame === undefined || startFrame === null) return null;
    if (terminalFrames.length === 0) return null;

    let closestIndex = -1;
    let minTimeDiff = Infinity;

    for (let i = 0; i < terminalFrames.length; i++) {
      const frame = terminalFrames[i];
      const timeDiff = Math.abs(startFrame - frame.timestamp);
      if (timeDiff < minTimeDiff) {
        minTimeDiff = timeDiff;
        closestIndex = i;
      }
    }

    return closestIndex >= 0 ? closestIndex : null;
  }, [startFrame, terminalFrames]);

  // Filter frames to show only important ones (with annotations + neighbors)
  // Also include the startFrame if provided
  const filteredFrames = useMemo(() => {
    if (showAllFrames || !annotations?.length) {
      return terminalFrames;
    }

    const actionFrameIndices = new Set<number>();

    frameToActionMap.forEach((_, closestFrameIndex) => {
      if (closestFrameIndex > 0) actionFrameIndices.add(closestFrameIndex - 1);
      actionFrameIndices.add(closestFrameIndex);
      if (closestFrameIndex < terminalFrames.length - 1)
        actionFrameIndices.add(closestFrameIndex + 1);
    });

    // Always include the last frame
    if (terminalFrames.length > 0) {
      actionFrameIndices.add(terminalFrames.length - 1);
    }

    // Include the startFrame index if provided (so we can navigate to it)
    if (startFrameIndex !== null) {
      if (startFrameIndex > 0) actionFrameIndices.add(startFrameIndex - 1);
      actionFrameIndices.add(startFrameIndex);
      if (startFrameIndex < terminalFrames.length - 1) actionFrameIndices.add(startFrameIndex + 1);
    }

    return terminalFrames.filter((_, index) => actionFrameIndices.has(index));
  }, [terminalFrames, frameToActionMap, showAllFrames, annotations, startFrameIndex]);

  // Find the starting frame index in filteredFrames based on startFrame prop (timestamp in ms)
  const resolveStartFrameIndex = useCallback((): number | null => {
    if (startFrameIndex === null) return null;
    if (filteredFrames.length === 0) return null;

    // The target frame from terminalFrames
    const targetFrame = terminalFrames[startFrameIndex];
    if (!targetFrame) return null;

    // Find the index of this frame in filteredFrames
    const indexInFiltered = filteredFrames.findIndex(f => f.timestamp === targetFrame.timestamp);

    return indexInFiltered >= 0 ? indexInFiltered : null;
  }, [startFrameIndex, filteredFrames, terminalFrames]);

  // Track the pinned frame timestamp when startFrame is applied
  const [pinnedFrameTimestamp, setPinnedFrameTimestamp] = useState<number | null>(null);

  // Current frame index for playback
  const [currentFrameIndex, setCurrentFrameIndex] = useState(() =>
    Math.max(0, filteredFrames.length - 1)
  );

  // Apply startFrame when it's provided and frames are available
  useEffect(() => {
    // Skip if we already have a pinned frame
    if (pinnedFrameTimestamp !== null) return;
    if (filteredFrames.length === 0) return;

    const resolvedIndex = resolveStartFrameIndex();
    if (resolvedIndex !== null) {
      const pinnedFrame = filteredFrames[resolvedIndex];
      if (pinnedFrame) {
        setCurrentFrameIndex(resolvedIndex);
        setPinnedFrameTimestamp(pinnedFrame.timestamp);
        setAutoScrollFrames(false);
      }
    }
  }, [filteredFrames, pinnedFrameTimestamp, resolveStartFrameIndex, startFrame]);

  // Auto-scroll frame strip when new frames arrive
  useEffect(() => {
    if (!autoScrollFrames) return;
    const el = frameStripRef.current;
    if (!el) return;
    requestAnimationFrame(() => {
      el.scrollLeft = el.scrollWidth;
    });
  }, [autoScrollFrames, filteredFrames.length]);

  // Update current frame when filtered frames change (only if not pinned and no startFrame)
  useEffect(() => {
    // Don't auto-update if we have a pinned frame or if startFrame is provided
    // (startFrame effect will handle positioning)
    if (pinnedFrameTimestamp !== null) return;
    if (startFrame !== undefined && startFrame !== null) return;
    if (filteredFrames.length > 0) {
      setCurrentFrameIndex(filteredFrames.length - 1);
    }
  }, [filteredFrames.length, pinnedFrameTimestamp, startFrame]);

  // Current frame for display
  const currentFrame = useMemo(() => {
    if (filteredFrames.length === 0) return null;
    const index = Math.min(currentFrameIndex, filteredFrames.length - 1);
    return filteredFrames[index] ?? null;
  }, [filteredFrames, currentFrameIndex]);

  const latestAnnotation = useMemo(() => getLatestAnnotation(annotations), [annotations]);

  const currentAnnotation = useMemo(() => {
    if (!currentFrame) {
      return null;
    }

    const originalIndex = terminalFrames.indexOf(currentFrame);
    if (originalIndex >= 0) {
      const mapped = frameToActionMap.get(originalIndex);
      if (mapped) {
        return mapped;
      }
    }

    if (!annotations?.length) {
      return null;
    }

    const timestamp = typeof currentFrame.timestamp === 'number' ? currentFrame.timestamp : null;
    if (!timestamp) {
      return null;
    }

    let closest: ToolAnnotation | null = null;
    let minDiff = Infinity;
    for (const annotation of annotations) {
      if (typeof annotation.timestamp !== 'number') {
        continue;
      }
      const diff = Math.abs(annotation.timestamp - timestamp);
      if (diff < minDiff) {
        minDiff = diff;
        closest = annotation;
      }
    }
    return closest && minDiff < 10000 ? closest : null;
  }, [annotations, currentFrame, terminalFrames, frameToActionMap]);

  const footerAnnotation = currentAnnotation ?? latestAnnotation;
  const footerText = useMemo(() => formatFooterText(footerAnnotation), [footerAnnotation]);

  // Loaded frame content state
  const [loadedFrameContent, setLoadedFrameContent] = useState<string>('');

  // Load content from asset path when frame changes
  useEffect(() => {
    if (!currentFrame?.path) {
      setLoadedFrameContent('');
      return;
    }

    // Load content from path
    loadTerminalContent(currentFrame.path).then(content => {
      setLoadedFrameContent(content);
    });
  }, [currentFrame?.path]);

  // Terminal content to display
  const terminalContent = useMemo(() => {
    if (shouldStreamLiveTerminal && terminalStream.content) {
      return terminalStream.content;
    }
    return loadedFrameContent;
  }, [shouldStreamLiveTerminal, terminalStream.content, loadedFrameContent]);
  const hasTerminalPreviewContent = useMemo(
    () => hasVisibleTerminalText(terminalContent),
    [terminalContent]
  );

  useEffect(() => {
    logTerminalPreviewDebug('render-source', {
      shouldStreamLiveTerminal,
      liveContentLength: terminalStream.content?.length ?? 0,
      loadedFrameContentLength: loadedFrameContent.length,
      selectedContentLength: terminalContent.length,
      hasTerminalPreviewContent,
      currentFramePath: currentFrame?.path ?? null,
      currentFrameTimestamp: currentFrame?.timestamp ?? null,
      status,
    });
  }, [
    shouldStreamLiveTerminal,
    terminalStream.content,
    loadedFrameContent,
    terminalContent,
    hasTerminalPreviewContent,
    currentFrame?.path,
    currentFrame?.timestamp,
    status,
    logTerminalPreviewDebug,
  ]);

  // Handle terminal input
  useEffect(() => {
    if (isPreview) {
      return;
    }
  }, [
    isPreview,
    streamId,
    isInteractive,
    terminalContent,
    loadedFrameContent,
    currentFrame?.path,
    currentFrame?.timestamp,
  ]);

  const handleInput = useCallback(
    (data: string) => {
      if (isInteractive) {
        terminalStream.sendInput(data);
      }
      onInput?.(data);
    },
    [isInteractive, terminalStream, onInput, isPreview, streamId, mode]
  );

  const handleTerminalPanelKey = useCallback(
    (key: string) => {
      const normalized = key.toLowerCase();
      if (['control', 'command', 'option', 'alt', 'shift', 'fn'].includes(normalized)) {
        setPendingModifier(normalized);
        return;
      }

      const functionSequence = terminalFunctionKeySequence(normalized);
      if (functionSequence) {
        handleInput(functionSequence);
        setPendingModifier(null);
        return;
      }

      if (normalized === 'escape') {
        handleInput('\u001b');
        setPendingModifier(null);
      }
    },
    [handleInput]
  );

  const handleTypeSubmit = useCallback(() => {
    const value = typeInput;
    if (!value) return;
    let next = value;
    if (pendingModifier === 'control') {
      next = value.length === 1 ? toTerminalControlChar(value) : value;
    } else if (pendingModifier === 'option' || pendingModifier === 'alt') {
      next = `\u001b${value}`;
    } else if (pendingModifier === 'shift') {
      next = value.toUpperCase();
    }
    handleInput(next);
    setTypeInput('');
    setPendingModifier(null);
  }, [handleInput, pendingModifier, typeInput]);

  const panelKeys = useMemo(() => {
    const platform: 'mac' | 'windows' = isMacClient() ? 'mac' : 'windows';
    return terminalModifierKeyRows(platform);
  }, []);
  const modifierPanelKeys = useMemo(
    () => panelKeys.filter(item => item.key !== 'escape'),
    [panelKeys]
  );
  const pendingModifierLabel = useMemo(() => {
    if (!pendingModifier) return null;
    return panelKeys.find(item => item.key === pendingModifier)?.label ?? pendingModifier;
  }, [panelKeys, pendingModifier]);
  const sendPreviewLabel = useMemo(() => {
    if (!pendingModifierLabel) return t('common.action.send');
    return t('liveStream.terminalWindow.sendWithModifier', {
      modifier: pendingModifierLabel,
      text: typeInput || '...',
    });
  }, [pendingModifierLabel, t, typeInput]);
  const headerRightContent =
    !isPreview && isInteractive ? (
      <div className="relative">
        <button
          onClick={() => setShowTypePanel(value => !value)}
          className="p-1 hover:bg-slate-700 text-slate-300 hover:text-white rounded transition-colors text-xs font-semibold"
          title={t('liveStream.terminalWindow.terminalKeysTitle')}
        >
          <Keyboard className="h-4 w-4" />
        </button>
        {showTypePanel ? (
          <div className="absolute right-0 top-8 z-40 w-72 rounded-lg border border-slate-700 bg-slate-900/95 p-2 shadow-2xl">
            <div className="mb-2 grid grid-cols-[repeat(13,minmax(0,1fr))] gap-1">
              <button
                onClick={() => handleTerminalPanelKey('escape')}
                className="rounded border border-slate-700 bg-slate-800 px-1 py-1 text-[10px] text-slate-100 hover:bg-slate-700"
              >
                Esc
              </button>
              {TERMINAL_FUNCTION_KEYS.map(fnKey => (
                <button
                  key={fnKey}
                  onClick={() => handleTerminalPanelKey(fnKey)}
                  className="rounded border border-slate-700 bg-slate-800 px-1.5 py-1 text-[10px] text-slate-100 hover:bg-slate-700"
                >
                  {fnKey}
                </button>
              ))}
            </div>
            <div className="flex gap-2">
              {pendingModifierLabel ? (
                <span className="inline-flex items-center rounded border border-sky-500/60 bg-sky-600/20 px-2 py-1 text-[11px] text-sky-100">
                  {pendingModifierLabel}+
                </span>
              ) : null}
              <input
                value={typeInput}
                onChange={e => setTypeInput(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleTypeSubmit();
                  }
                }}
                placeholder={
                  pendingModifierLabel
                    ? t('liveStream.terminalWindow.typeWithModifierPlaceholder', {
                        modifier: pendingModifierLabel,
                      })
                    : t('liveStream.terminalWindow.typeInputPlaceholder')
                }
                className="flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 outline-none focus:border-sky-500"
              />
              <button
                onClick={handleTypeSubmit}
                className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-100 hover:bg-slate-700"
              >
                {sendPreviewLabel}
              </button>
            </div>
            <div className="mt-2 grid grid-cols-6 gap-1">
              {modifierPanelKeys.map(item => (
                <button
                  key={item.key}
                  onClick={() => handleTerminalPanelKey(item.key)}
                  className={`rounded border px-2 py-1 text-[11px] ${
                    pendingModifier === item.key
                      ? 'border-sky-500 bg-sky-600/20 text-sky-100'
                      : 'border-slate-700 bg-slate-800 text-slate-100 hover:bg-slate-700'
                  }`}
                  title={item.key}
                >
                  {item.label}
                </button>
              ))}
              <button
                onClick={() => handleInput(toTerminalControlChar('c'))}
                className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-100 hover:bg-slate-700"
              >
                {t('liveStream.terminalWindow.ctrlC')}
              </button>
            </div>
          </div>
        ) : null}
      </div>
    ) : undefined;

  // Handle frame strip scroll
  const handleFrameStripScroll = useCallback(() => {
    const el = frameStripRef.current;
    if (!el) return;
    const nearEndThreshold = 32;
    const atEnd = el.scrollWidth - (el.scrollLeft + el.clientWidth) <= nearEndThreshold;
    setAutoScrollFrames(atEnd);
  }, []);

  const isRunning = status === 'running';
  // Temporarily hide the frame timeline in full-screen mode to prevent layout conflicts.
  const showTimeline = false;

  // Container classes based on variant
  // Preview: rounded-xl, Full: rounded-xl to align with dialog container radius
  const containerClasses = isPreview
    ? 'relative rounded-xl border border-slate-800/70 shadow-[0_20px_40px_rgba(8,15,28,0.5)] backdrop-blur-2xl overflow-hidden flex flex-col'
    : 'flex flex-col overflow-hidden rounded-xl border border-slate-800/70';

  const containerStyle: CSSProperties = {
    ...(isPreview ? { height: `${containerHeight}px`, minHeight: `${containerHeight}px` } : {}),
    ...(fitPreviewToContent && isPreview
      ? { width: 'fit-content', maxWidth: `${PREVIEW_MAX_WIDTH_COMPACT}px` }
      : { width: '100%' }),
    ...(zIndex !== undefined ? { zIndex, position: 'relative' } : {}),
  };

  return (
    <div className={`${containerClasses} ${className ?? ''}`} style={containerStyle}>
      {/* Header - hidden in borderless mode */}
      {!borderless && (
        <LiveStreamWindowHeader
          title={title}
          variant={variant}
          status={status}
          showControls={showControls}
          onClose={onClose}
          stream={event}
          rightContent={headerRightContent}
        />
      )}

      {/* Terminal body */}
      <div
        className={`${isPreview ? 'cursor-pointer flex flex-col w-full h-full' : 'flex-1 min-h-[150px]'} bg-black`}
        style={
          isPreview
            ? { height: `${previewBodyHeight}px` }
            : { maxHeight: showTimeline ? 'calc(60vh - 200px)' : 'calc(60vh - 80px)' }
        }
        onClick={undefined}
        onWheel={
          isPreview
            ? event => {
                if (event.cancelable) {
                  event.preventDefault();
                }
                event.stopPropagation();
              }
            : undefined
        }
        onTouchMove={
          isPreview
            ? event => {
                if (event.cancelable) {
                  event.preventDefault();
                }
                event.stopPropagation();
              }
            : undefined
        }
      >
        {isPreview && !hasTerminalPreviewContent ? (
          <div className="flex h-full w-full items-center justify-center px-3 text-center">
            <div className="flex flex-col items-center gap-2 text-slate-400">
              <Terminal className="h-4 w-4 text-slate-500" />
              <span className="text-[11px]">{t('liveStream.terminalWindow.noOutputYet')}</span>
            </div>
          </div>
        ) : (
          <TerminalStreamView
            content={terminalContent}
            className="h-full w-full"
            variant={isPreview ? 'compact' : 'full'}
            showHeader={false}
            interactive={isInteractive}
            onInput={handleInput}
            streamId={streamId}
            autoScroll={isPreview || isRunning || isInteractive}
            disableScroll={isPreview}
          />
        )}
      </div>

      {/* Frame timeline (full variant only, with multiple frames, in replay mode) */}
      {showTimeline && (
        <div className="flex-shrink-0 border-t border-slate-700 bg-slate-900 max-h-[160px]">
          {/* Frame filter toggle */}
          <div className="flex items-center justify-between px-3 py-2 border-b border-slate-700/50">
            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-400">
                {t('liveStream.terminalWindow.snapshotsCount', {
                  shown: filteredFrames.length,
                  total: terminalFrames.length,
                })}
              </span>
            </div>
            <button
              onClick={() => setShowAllFrames(!showAllFrames)}
              className="flex items-center gap-2 px-2 py-1 text-xs rounded hover:bg-slate-800 transition-colors"
              title={
                showAllFrames
                  ? t('liveStream.terminalWindow.showOnlyWithCommands')
                  : t('liveStream.terminalWindow.showAllSnapshots')
              }
            >
              <div
                className={`w-3 h-3 rounded border ${
                  showAllFrames ? 'bg-blue-500 border-blue-500' : 'border-slate-500'
                }`}
              >
                {showAllFrames && (
                  <svg className="w-full h-full text-white" viewBox="0 0 12 12" fill="none">
                    <path
                      d="M2 6L5 9L10 3"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                )}
              </div>
              <span className="text-slate-300">{t('liveStream.terminalWindow.showAll')}</span>
            </button>
          </div>

          {/* Frame thumbnails */}
          <div
            ref={frameStripRef}
            onScroll={handleFrameStripScroll}
            className="flex gap-2 overflow-x-auto p-3 scrollbar-thin scrollbar-thumb-slate-700 scrollbar-track-slate-900"
          >
            {filteredFrames.map((frame, idx) => {
              const isActive = idx === currentFrameIndex;
              const originalFrameIndex = terminalFrames.findIndex(f => f === frame);
              const frameAction = frameToActionMap.get(originalFrameIndex);
              // For thumbnails, use cached content if available, otherwise show path-based indicator
              const cachedContent = frame.path ? terminalContentCache.get(frame.path) : undefined;
              const previewText = cachedContent
                ? truncateText(getLatestPreviewLine(cachedContent), 40)
                : frame.path
                  ? t('liveStream.terminalWindow.frameLabel', { index: idx + 1 })
                  : t('liveStream.terminalWindow.emptyLabel');

              return (
                <div
                  key={`${frame.timestamp}-${idx}`}
                  onClick={() => setCurrentFrameIndex(idx)}
                  className={`flex-shrink-0 cursor-pointer transition-all rounded-md border ${
                    isActive
                      ? 'ring-2 ring-sky-500 border-sky-500/50 bg-slate-800'
                      : 'border-slate-700 bg-slate-800/50 opacity-70 hover:opacity-100 hover:border-slate-600'
                  }`}
                  style={{ width: 180, minHeight: 60 }}
                >
                  {/* Timestamp */}
                  <div className="px-2 pt-1.5 text-[9px] text-slate-400 font-mono">
                    {formatTimestamp(frame.timestamp)}
                  </div>
                  {/* Preview text */}
                  <div className="px-2 py-1 text-[10px] text-slate-300 font-mono truncate">
                    {previewText}
                  </div>
                  {/* Action description */}
                  {frameAction && (
                    <div className="px-2 pb-1.5 text-[9px] text-sky-400 truncate">
                      {frameAction.toolReason?.replace(/^Command:\s*/i, '') || frameAction.action}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Footer with annotation - hidden in borderless mode */}
      {!borderless && <LiveStreamWindowFooter text={footerText} variant={variant} />}
    </div>
  );
});
