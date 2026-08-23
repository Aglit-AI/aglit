import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { FileFrame, LiveStream, ToolAnnotation, VisualFrame } from '@aglit-ai/types';
import { deriveStreamTitle } from '@aglit-ai/types';
import {
  File,
  FileText,
  Image as ImageIcon,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Save,
} from 'lucide-react';

import { p1_fileTools } from '../../../generated/tool-client';
import { SecureAudio, SecureImage, SecureTrack, SecureVideo } from '../../shared/SecureMedia';
import { Model3DPreview } from '../tools/response/file/Model3DPreview';
import { CodePreview } from './CodePreview';
import { LiveStreamWindowFooter, PREVIEW_FOOTER_HEIGHT } from './LiveStreamWindowFooter';
import { LiveStreamWindowHeader } from './LiveStreamWindowHeader';
import type { FileStreamWindowProps, LiveStreamInteractionMode } from './live-stream-props';
import {
  PREVIEW_COMPACT_HEIGHT,
  PREVIEW_HEADER_HEIGHT,
  PREVIEW_HEIGHT_BORDERLESS,
  PREVIEW_HEIGHT_SIDE,
  PREVIEW_HEIGHT_SIDE_COMPACT,
  PREVIEW_MAX_WIDTH_COMPACT,
} from './live-stream-props';

/** File type categories for rendering */
type FileCategory = 'image' | 'video' | 'audio' | 'pdf' | 'model3d' | 'code' | 'unknown';

type FileStreamIconPalette = {
  accent: string;
  background: string;
};

interface TextSpanPreviewMetadata {
  id?: string;
  label?: string;
  color?: string;
  startLine?: number;
  endLine?: number;
  startColumn?: number;
  endColumn?: number;
  snippet?: string;
  displayLines?: string[];
}

const TEXT_SPAN_DEFAULT_COLOR = '#38bdf8';

const FILE_STREAM_ICON_COLORS: Record<FileCategory, FileStreamIconPalette> = {
  code: { accent: '#7dd3fc', background: '#0f172a' },
  image: { accent: '#f472b6', background: '#2b1034' },
  audio: { accent: '#34d399', background: '#062a1c' },
  pdf: { accent: '#fb7185', background: '#3b101c' },
  model3d: { accent: '#60a5fa', background: '#0d1b34' },
  video: { accent: '#facc15', background: '#2a1f0a' },
  unknown: { accent: '#cbd5f5', background: '#1f2140' },
};

const FILE_STREAM_ICON_CACHE: Partial<Record<FileCategory, string>> = {};

const createFileStreamIcon = ({ accent, background }: FileStreamIconPalette): string => {
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48">
      <rect width="48" height="48" rx="12" fill="${background}" />
      <path d="M16 12H28L36 20V36H16Z" fill="none" stroke="${accent}" stroke-width="2" stroke-linejoin="round" />
      <path d="M28 12V20H36" fill="none" stroke="${accent}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
      <path d="M19 26H33" stroke="${accent}" stroke-width="2" stroke-linecap="round" />
      <path d="M19 31H33" stroke="${accent}" stroke-width="2" stroke-linecap="round" />
    </svg>
  `;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
};

const getFileStreamIcon = (category: FileCategory): string => {
  if (!FILE_STREAM_ICON_CACHE[category]) {
    const palette = FILE_STREAM_ICON_COLORS[category] ?? FILE_STREAM_ICON_COLORS.unknown;
    FILE_STREAM_ICON_CACHE[category] = createFileStreamIcon(palette);
  }
  return FILE_STREAM_ICON_CACHE[category] as string;
};

const normalizeHexToRgba = (color: string | undefined, alpha: number): string => {
  const fallback = `rgba(56, 189, 248, ${alpha})`; // sky-400
  if (!color) {
    return fallback;
  }
  const normalized = color.trim().replace(/^#/, '');
  const expandHex = (value: string): string => {
    if (value.length === 3) {
      return value
        .split('')
        .map(char => char + char)
        .join('');
    }
    return value;
  };
  const hex = expandHex(normalized);
  if (!/^[0-9a-f]{6}$/i.test(hex)) {
    return fallback;
  }
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

const extractTextSpanMetadata = (frame: FileFrame | null): TextSpanPreviewMetadata[] => {
  if (!frame || !frame.metadata || typeof frame.metadata !== 'object') {
    return [];
  }

  const metadata = frame.metadata as Record<string, unknown>;
  const parseCandidate = (candidate: unknown): TextSpanPreviewMetadata | null => {
    if (!candidate || typeof candidate !== 'object') {
      return null;
    }
    const record = candidate as Record<string, unknown>;
    const getNumber = (value: unknown): number | undefined =>
      typeof value === 'number' && Number.isFinite(value) ? value : undefined;
    return {
      id: typeof record.id === 'string' ? record.id : undefined,
      label: typeof record.label === 'string' ? record.label : undefined,
      color: typeof record.color === 'string' ? record.color : undefined,
      startLine: getNumber(record.startLine),
      endLine: getNumber(record.endLine),
      startColumn: getNumber(record.startColumn),
      endColumn: getNumber(record.endColumn),
      snippet: typeof record.snippet === 'string' ? record.snippet : undefined,
      displayLines: Array.isArray(record.displayLines)
        ? (record.displayLines.filter(line => typeof line === 'string') as string[])
        : undefined,
    };
  };

  const spans: TextSpanPreviewMetadata[] = [];
  const singleSpan = parseCandidate(metadata.textSpan);
  if (singleSpan) {
    spans.push(singleSpan);
  }
  if (Array.isArray(metadata.textSpans)) {
    metadata.textSpans.forEach(candidate => {
      const parsed = parseCandidate(candidate);
      if (parsed) {
        spans.push(parsed);
      }
    });
  }
  return spans;
};

const formatTextSpanRange = (span: TextSpanPreviewMetadata | null): string | null => {
  if (!span) {
    return null;
  }
  const { startLine, endLine } = span;
  if (!startLine && !endLine) {
    return null;
  }
  if (typeof startLine === 'number' && typeof endLine === 'number' && endLine !== startLine) {
    return `Lines ${startLine}-${endLine}`;
  }
  const singleLine = startLine ?? endLine;
  return typeof singleLine === 'number' ? `Line ${singleLine}` : null;
};

/**
 * Props for FileLiveStreamWindow.
 * File streams are replay-only and don't support interaction mode.
 */
export type FileLiveStreamWindowProps = FileStreamWindowProps;

const FILE_PATH_MAX_SEGMENTS = 4;

const AUDIO_WAVE_BAR_HEIGHTS = [7, 12, 9, 16, 10, 14, 8, 17, 11, 13, 9, 15];
const FILE_STREAM_META_HEADER_HEIGHT = 30;

function formatAudioClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return '0:00';
  }
  const whole = Math.floor(seconds);
  const mins = Math.floor(whole / 60);
  const secs = whole % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

interface AudioLiveStreamPreviewProps {
  src: string;
  title?: string;
  compact?: boolean;
}

const AudioLiveStreamPreview = memo(function AudioLiveStreamPreview({
  src,
  title,
  compact = false,
}: AudioLiveStreamPreviewProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isReady, setIsReady] = useState(false);

  useEffect(() => {
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setIsReady(false);
  }, [src]);

  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) {
      return;
    }
    if (audio.paused) {
      void audio.play().catch(() => {
        setIsPlaying(false);
      });
    } else {
      audio.pause();
    }
  }, []);

  const progressPercent = useMemo(() => {
    if (!Number.isFinite(duration) || duration <= 0) {
      return 0;
    }
    return Math.max(0, Math.min(100, (currentTime / duration) * 100));
  }, [currentTime, duration]);

  return (
    <div className="w-full rounded-xl border border-emerald-300/20 bg-gradient-to-br from-slate-900/90 to-emerald-950/50 p-3">
      <SecureAudio
        ref={audioRef}
        src={src}
        preload="metadata"
        className="hidden"
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={() => setIsPlaying(false)}
        onLoadedMetadata={event => {
          const media = event.currentTarget;
          setDuration(Number.isFinite(media.duration) ? media.duration : 0);
          setIsReady(true);
        }}
        onTimeUpdate={event => {
          setCurrentTime(event.currentTarget.currentTime || 0);
        }}
      />

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={togglePlay}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-emerald-300/45 bg-emerald-400/12 text-emerald-200 transition hover:bg-emerald-400/20 disabled:cursor-not-allowed disabled:opacity-50"
          disabled={!isReady}
          aria-label={isPlaying ? 'Pause audio preview' : 'Play audio preview'}
          title={isPlaying ? 'Pause' : 'Play'}
        >
          {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 ml-0.5" />}
        </button>

        <div className="min-w-0 flex-1">
          <div className="mb-1 text-[11px] font-medium text-emerald-100/90 truncate">
            {title || 'Audio Preview'}
          </div>
          <div className="mb-2 flex h-7 items-end gap-1">
            {AUDIO_WAVE_BAR_HEIGHTS.map((baseHeight, index) => (
              <span
                key={`audio-wave-${index}`}
                className={`w-1 rounded-sm bg-emerald-300/90 ${
                  isPlaying ? 'animate-pulse opacity-100' : 'opacity-40'
                }`}
                style={{
                  height: `${compact ? Math.max(5, baseHeight - 2) : baseHeight}px`,
                  animationDelay: `${index * 90}ms`,
                }}
              />
            ))}
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full rounded-full bg-emerald-300/80 transition-[width] duration-200"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
          <div className="mt-1 flex items-center justify-between text-[10px] text-slate-300/80">
            <span>{formatAudioClock(currentTime)}</span>
            <span>{formatAudioClock(duration)}</span>
          </div>
        </div>
      </div>
    </div>
  );
});

/**
 * Shorten a file path for display, keeping the last N segments.
 */
function shortenFileDisplayPath(value?: string | null): string {
  if (!value) {
    return 'File';
  }
  const normalized = value.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) {
    return normalized;
  }
  if (segments.length <= FILE_PATH_MAX_SEGMENTS) {
    return segments.join('/');
  }
  return `…/${segments.slice(-FILE_PATH_MAX_SEGMENTS).join('/')}`;
}

/**
 * Infer the language format from file path extension.
 */
function inferFormatFromPath(filePath?: string | null): string | null {
  if (!filePath) {
    return null;
  }
  const lower = filePath.toLowerCase();
  const endsWith = (suffix: string) => lower.endsWith(suffix);
  if (endsWith('.ts') || endsWith('.tsx')) return 'typescript';
  if (endsWith('.js') || endsWith('.jsx')) return 'javascript';
  if (endsWith('.json')) return 'json';
  if (endsWith('.md') || endsWith('.mdx')) return 'markdown';
  if (endsWith('.yml') || endsWith('.yaml')) return 'yaml';
  if (endsWith('.py')) return 'python';
  if (endsWith('.rb')) return 'ruby';
  if (endsWith('.go')) return 'go';
  if (endsWith('.rs')) return 'rust';
  if (endsWith('.java')) return 'java';
  if (endsWith('.swift')) return 'swift';
  if (endsWith('.cs')) return 'csharp';
  if (endsWith('.sh') || endsWith('.bash')) return 'shell';
  if (endsWith('.html') || endsWith('.htm')) return 'html';
  if (endsWith('.css') || endsWith('.scss') || endsWith('.sass')) return 'css';
  if (endsWith('.sql')) return 'sql';
  if (endsWith('.xml')) return 'xml';
  if (endsWith('.toml')) return 'toml';
  return null;
}

/**
 * Determine the file category for rendering based on file path or window name.
 */
function is3DModelPath(pathToCheck?: string | null): boolean {
  const lower = (pathToCheck || '').toLowerCase();
  return /\.(glb|gltf|stl|fbx)$/.test(lower);
}

function is3DModelMimeType(mimeType?: string | null): boolean {
  const lower = (mimeType || '').toLowerCase();
  if (!lower) {
    return false;
  }
  return lower.includes('gltf') || lower.includes('stl') || lower.includes('fbx');
}

function isImageMimeType(mimeType?: string | null): boolean {
  const lower = (mimeType || '').toLowerCase();
  if (!lower) {
    return false;
  }
  return lower.startsWith('image/');
}

function isVideoMimeType(mimeType?: string | null): boolean {
  const lower = (mimeType || '').toLowerCase();
  if (!lower) {
    return false;
  }
  if (lower.startsWith('video/')) {
    return true;
  }
  return lower.includes('x-matroska') || lower.includes('quicktime');
}

function isAudioMimeType(mimeType?: string | null): boolean {
  const lower = (mimeType || '').toLowerCase();
  if (!lower) {
    return false;
  }
  if (lower.startsWith('audio/')) {
    return true;
  }
  return (
    lower.includes('application/ogg') ||
    lower.includes('application/x-flac') ||
    lower.includes('application/vnd.apple.mpegurl')
  );
}

function inferFileCategory(
  filePath?: string | null,
  windowName?: string | null,
  mimeType?: string | null,
  appName?: string | null
): FileCategory {
  const pathToCheck = filePath || windowName || '';
  const lower = pathToCheck.toLowerCase();
  const normalizedAppName = (appName || '').trim().toLowerCase();
  const normalizedWindowName = (windowName || '').trim().toLowerCase();

  if (
    lower.startsWith('p1_image:') ||
    normalizedAppName === 'image' ||
    normalizedAppName === 'p1_image' ||
    normalizedWindowName.includes('generating image') ||
    normalizedWindowName.includes('image inpaint') ||
    normalizedWindowName.includes('image upscale')
  ) {
    return 'image';
  }

  // Image extensions
  if (/\.(jpg|jpeg|png|gif|webp|bmp|svg|ico|tiff?)$/i.test(lower)) {
    return 'image';
  }
  if (isImageMimeType(mimeType)) {
    return 'image';
  }

  // Video extensions
  if (/\.(mp4|webm|mov|avi|mkv|m4v)$/i.test(lower)) {
    return 'video';
  }
  if (isVideoMimeType(mimeType)) {
    return 'video';
  }

  // Audio extensions
  if (/\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|weba|aif|aiff|amr|wma|caf|alac)$/i.test(lower)) {
    return 'audio';
  }
  if (/\.(mp2|mpa|mka|m3u8|pls)$/i.test(lower)) {
    return 'audio';
  }
  if (isAudioMimeType(mimeType)) {
    return 'audio';
  }

  // PDF
  if (lower.endsWith('.pdf')) {
    return 'pdf';
  }

  // 3D model extensions / mime
  if (is3DModelPath(pathToCheck) || is3DModelMimeType(mimeType)) {
    return 'model3d';
  }

  // Code/text files - check if we have a language format
  if (inferFormatFromPath(pathToCheck)) {
    return 'code';
  }

  // Common text file extensions not in inferFormatFromPath
  if (/\.(txt|log|csv|env|gitignore|dockerignore|editorconfig)$/i.test(lower)) {
    return 'code';
  }

  return 'unknown';
}

/**
 * Get visual frames from the frames array.
 */
function getVisualFrames(frames: LiveStream['frames']): VisualFrame[] {
  if (!Array.isArray(frames) || frames.length === 0) {
    return [];
  }
  return frames.filter((frame): frame is VisualFrame => frame.type === 'visual');
}

/**
 * Format an operation type for display.
 */
function formatOperationLabel(operation: FileFrame['operation']): string {
  const labels: Record<string, string> = {
    create: 'Created',
    update: 'Updated',
    delete: 'Deleted',
    read: 'Read',
    replace: 'Replaced',
    insert: 'Inserted',
    append: 'Appended',
    revert: 'Reverted',
  };
  return labels[operation] ?? operation;
}

/**
 * Extract file frames from frames array.
 */
function getFileFrames(frames: LiveStream['frames']): FileFrame[] {
  if (!Array.isArray(frames) || frames.length === 0) {
    return [];
  }
  return frames.filter((frame): frame is FileFrame => frame.type === 'file');
}

function extractFrameMimeType(frame: FileFrame | null): string | null {
  if (!frame?.metadata || typeof frame.metadata !== 'object') {
    return null;
  }
  const metadata = frame.metadata as Record<string, unknown>;
  if (typeof metadata.mimeType === 'string' && metadata.mimeType.trim()) {
    return metadata.mimeType.trim();
  }
  const nestedMetadata = metadata.metadata;
  if (nestedMetadata && typeof nestedMetadata === 'object') {
    const nestedMimeType = (nestedMetadata as Record<string, unknown>).mimeType;
    if (typeof nestedMimeType === 'string' && nestedMimeType.trim()) {
      return nestedMimeType.trim();
    }
  }
  return null;
}

function extractFramePreferredPath(frame: FileFrame | null): string | null {
  if (!frame?.metadata || typeof frame.metadata !== 'object') {
    return null;
  }
  const metadata = frame.metadata as Record<string, unknown>;

  const pickString = (value: unknown): string | null => {
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
    return null;
  };

  const directSessionReadPath = pickString(metadata.sessionReadPath);
  if (directSessionReadPath) {
    return directSessionReadPath;
  }

  const directSharedPath = pickString(metadata.sharedPath);
  if (directSharedPath) {
    return directSharedPath;
  }

  const directFilePath = pickString(metadata.filePath);
  if (directFilePath) {
    return directFilePath;
  }

  const nestedMetadata = metadata.metadata;
  if (nestedMetadata && typeof nestedMetadata === 'object') {
    const nested = nestedMetadata as Record<string, unknown>;
    const nestedSessionReadPath = pickString(nested.sessionReadPath);
    if (nestedSessionReadPath) {
      return nestedSessionReadPath;
    }
    const nestedSharedPath = pickString(nested.sharedPath);
    if (nestedSharedPath) {
      return nestedSharedPath;
    }
    const nestedFilePath = pickString(nested.filePath);
    if (nestedFilePath) {
      return nestedFilePath;
    }
  }

  return null;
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
 * Extract diff statistics (lines added/removed) from diff text.
 */
function extractDiffStats(diffText?: string | null): { added: number; removed: number } | null {
  if (!diffText || typeof diffText !== 'string') {
    return null;
  }
  const lines = diffText.split('\n');
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.startsWith('+') && !line.startsWith('+++')) {
      added++;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      removed++;
    }
  }
  if (added === 0 && removed === 0) {
    return null;
  }
  return { added, removed };
}

/**
 * Generate a unified diff from before and after content.
 */
function generateUnifiedDiff(
  beforeContent: string,
  afterContent: string,
  filePath: string
): string {
  const beforeLines = beforeContent.split('\n');
  const afterLines = afterContent.split('\n');

  const diffLines: string[] = [];
  diffLines.push(`--- ${filePath}`);
  diffLines.push(`+++ ${filePath}`);

  let beforeIndex = 0;
  let afterIndex = 0;

  while (beforeIndex < beforeLines.length || afterIndex < afterLines.length) {
    // Find next difference
    while (
      beforeIndex < beforeLines.length &&
      afterIndex < afterLines.length &&
      beforeLines[beforeIndex] === afterLines[afterIndex]
    ) {
      beforeIndex++;
      afterIndex++;
    }

    // If we found a difference, output it
    if (beforeIndex < beforeLines.length || afterIndex < afterLines.length) {
      const contextBefore = Math.max(0, beforeIndex - 3);

      // Calculate the range
      const beforeStart = contextBefore + 1;
      const beforeCount = Math.min(
        beforeLines.length - contextBefore,
        beforeIndex - contextBefore + 10
      );
      const afterStart = contextBefore + 1;
      const afterCount = Math.min(
        afterLines.length - contextBefore,
        afterIndex - contextBefore + 10
      );

      diffLines.push(`@@ -${beforeStart},${beforeCount} +${afterStart},${afterCount} @@`);

      // Add context before
      for (let i = contextBefore; i < beforeIndex && i < beforeLines.length; i++) {
        diffLines.push(` ${beforeLines[i]}`);
      }

      // Add removed lines
      let removedCount = 0;
      while (
        beforeIndex < beforeLines.length &&
        (afterIndex >= afterLines.length || beforeLines[beforeIndex] !== afterLines[afterIndex]) &&
        removedCount < 100
      ) {
        diffLines.push(`-${beforeLines[beforeIndex]}`);
        beforeIndex++;
        removedCount++;
      }

      // Add added lines
      let addedCount = 0;
      while (
        afterIndex < afterLines.length &&
        (beforeIndex >= beforeLines.length ||
          beforeLines[beforeIndex] !== afterLines[afterIndex]) &&
        addedCount < 100
      ) {
        diffLines.push(`+${afterLines[afterIndex]}`);
        afterIndex++;
        addedCount++;
      }
    }
  }

  return diffLines.join('\n');
}

/**
 * Get color style classes based on file operation type.
 */
function getOperationStyle(operation: FileFrame['operation']): string {
  switch (operation) {
    case 'create':
      return 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30';
    case 'delete':
      return 'bg-rose-500/20 text-rose-300 border border-rose-500/30';
    case 'update':
    case 'replace':
    case 'insert':
    case 'append':
      return 'bg-amber-500/20 text-amber-300 border border-amber-500/30';
    case 'revert':
      return 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/30';
    case 'read':
    default:
      return 'bg-slate-700/60 text-slate-300';
  }
}

/**
 * FileLiveStreamWindow - Universal file previewer for all file types.
 *
 * Supports:
 * - Images (jpg, png, gif, webp, etc.) - rendered as <img>
 * - Videos (mp4, webm, mov, etc.) - rendered as <video>
 * - PDFs - rendered in iframe
 * - Code/text files - rendered with syntax highlighting
 * - Other files - shown with file icon and metadata
 *
 * Uses:
 * - event.frames (FileFrame[] for code, VisualFrame[] for images/videos)
 * - event.annotations for footer text (tool reasons)
 * - event.windowId for file path
 * - event.windowName for display name
 */
export const FileLiveStreamWindow = memo(function FileLiveStreamWindow({
  event,
  variant = 'full',
  onClose,
  showControls = true,
  hideWindowHeader = false,
  className,
  deviceId,
  fitPreviewToContent = false,
  hideUserActionsFromAgent,
  startFrame,
  zIndex,
  compact,
  borderless = false,
}: FileLiveStreamWindowProps) {
  const { t } = useTypedTranslation();
  const { sessionId, agentId, appName, windowId, windowName, frames, annotations, status } = event;

  const isPreview = variant === 'preview';
  const sideHeight = compact ? PREVIEW_HEIGHT_SIDE_COMPACT : PREVIEW_HEIGHT_SIDE;
  const basePreviewHeight = sideHeight;
  // When we’re rendering a tiny, borderless preview (collapsed stream tile), shrink the internal
  // height so scaling doesn’t crop content.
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
    : containerHeight -
      PREVIEW_HEADER_HEIGHT -
      PREVIEW_FOOTER_HEIGHT -
      FILE_STREAM_META_HEADER_HEIGHT;

  // Check if we have the required context for interactive mode
  const hasInteractionContext = Boolean(sessionId && agentId && windowId);

  // Internal mode state - only used in full variant
  const defaultMode: LiveStreamInteractionMode =
    !isPreview && hasInteractionContext ? 'interact' : 'replay';
  const [mode] = useState<LiveStreamInteractionMode>(defaultMode);
  const isInteractive = mode === 'interact';

  // windowId is typically the file path for file streams
  const filePath = windowId;

  // Get frames based on file category
  const fileFrames = useMemo(() => getFileFrames(frames), [frames]);
  const visualFrames = useMemo(() => getVisualFrames(frames), [frames]);

  const latestFrameMimeType = useMemo(
    () => extractFrameMimeType(fileFrames[fileFrames.length - 1] ?? null),
    [fileFrames]
  );
  const latestFramePreferredPath = useMemo(
    () => extractFramePreferredPath(fileFrames[fileFrames.length - 1] ?? null),
    [fileFrames]
  );

  // Determine file category for rendering
  const fileCategory = useMemo(
    () => inferFileCategory(filePath, windowName, latestFrameMimeType, appName),
    [appName, filePath, windowName, latestFrameMimeType]
  );

  const resolvedAppIcon = useMemo(
    () => event.appIcon ?? getFileStreamIcon(fileCategory),
    [event.appIcon, fileCategory]
  );

  // Derive display title
  const title = useMemo(
    () => deriveStreamTitle(appName, windowName) || shortenFileDisplayPath(filePath),
    [appName, windowName, filePath]
  );

  // Detect if this is a transcript stream (should scroll to bottom)
  const isTranscriptStream = useMemo(() => {
    const lowerWindowName = (windowName || '').toLowerCase();
    const lowerAppName = (appName || '').toLowerCase();
    return (
      lowerWindowName.includes('transcript') ||
      lowerAppName.includes('transcription') ||
      lowerAppName.includes('transcript') ||
      (event.streamId?.startsWith('transcript-') ?? false)
    );
  }, [windowName, appName, event.streamId]);

  // Resolve the latest visual frame's path to a valid URL
  const latestVisualSrc = useMemo(() => {
    if (visualFrames.length === 0) return null;
    const latestPath = visualFrames[visualFrames.length - 1]?.path;
    if (!latestPath) return null;
    return (
      resolveSessionAssetSrc([latestPath], {
        hostFileContext: { agentId, sessionId },
      }) ?? null
    );
  }, [agentId, sessionId, visualFrames]);
  const latestFileAssetSrc = useMemo(
    () =>
      resolveSessionAssetSrc([latestFramePreferredPath, filePath], {
        hostFileContext: { agentId, sessionId },
      }) ?? null,
    [agentId, filePath, latestFramePreferredPath, sessionId]
  );
  const latestImageSrc = useMemo(
    () => latestVisualSrc ?? latestFileAssetSrc,
    [latestVisualSrc, latestFileAssetSrc]
  );
  const latestVideoSrc = useMemo(
    () => latestVisualSrc ?? latestFileAssetSrc,
    [latestVisualSrc, latestFileAssetSrc]
  );
  const latestAudioSrc = useMemo(
    () => latestFileAssetSrc ?? latestVisualSrc,
    [latestFileAssetSrc, latestVisualSrc]
  );
  const latestPdfSrc = useMemo(
    () => latestFileAssetSrc ?? latestVisualSrc,
    [latestFileAssetSrc, latestVisualSrc]
  );

  const hasFileContent = useMemo(
    () => fileFrames.some(frame => (frame.after ?? '').trim().length > 0),
    [fileFrames]
  );
  const shouldUseVisualFallback = Boolean(!hasFileContent && latestVisualSrc);

  // Special index: -1 means "Latest" (editable current content)
  // 0+ means viewing historical frames (0 = most recent frame, 1 = second most recent, etc.)
  const [selectedFrameIndex, setSelectedFrameIndex] = useState(-1);

  // Track the pinned frame timestamp when startFrame is applied (so we can find it even as new frames arrive)
  const [pinnedFrameTimestamp, setPinnedFrameTimestamp] = useState<number | null>(null);

  // Track whether the initial startFrame has been applied (to avoid re-applying it when user navigates away)
  const startFrameAppliedRef = useRef(false);

  // Find the starting frame index based on startFrame prop (timestamp in ms)
  const resolveStartFrameIndex = useCallback((): number | null => {
    if (startFrame === undefined || startFrame === null) {
      return null;
    }
    if (fileFrames.length === 0) {
      return null;
    }

    // startFrame is a timestamp - find the closest frame
    if (typeof startFrame === 'number') {
      let closestIndex = -1;
      let minTimeDiff = Infinity;

      for (let i = 0; i < fileFrames.length; i++) {
        const frame = fileFrames[i];
        const timeDiff = Math.abs(startFrame - frame.timestamp);
        if (timeDiff < minTimeDiff) {
          minTimeDiff = timeDiff;
          closestIndex = i;
        }
      }

      // Return the chronological index (we'll convert to reversed UI index when setting)
      if (closestIndex >= 0) {
        return closestIndex;
      }
    }

    return null;
  }, [startFrame, fileFrames]);

  // Apply startFrame when it's provided and frames are available (only once on mount)
  useEffect(() => {
    // Skip if we've already applied the initial startFrame
    if (startFrameAppliedRef.current) {
      return;
    }
    if (fileFrames.length === 0) {
      return;
    }

    const chronologicalIndex = resolveStartFrameIndex();

    if (chronologicalIndex !== null) {
      const pinnedFrame = fileFrames[chronologicalIndex];
      if (pinnedFrame) {
        // Convert to reversed UI index (0 = most recent)
        const reversedIndex = fileFrames.length - 1 - chronologicalIndex;
        setSelectedFrameIndex(reversedIndex);
        // Store the timestamp so we can find this frame even as array indices shift
        setPinnedFrameTimestamp(pinnedFrame.timestamp);
        // Mark that we've applied the initial startFrame
        startFrameAppliedRef.current = true;
      }
    }
  }, [fileFrames, resolveStartFrameIndex]);

  // Update selected frame index when frames change to maintain the pinned frame position
  useEffect(() => {
    if (fileFrames.length === 0) return;
    if (pinnedFrameTimestamp === null) return;

    // Find the pinned frame by timestamp in the updated array
    const chronologicalIndex = fileFrames.findIndex(f => f.timestamp === pinnedFrameTimestamp);

    if (chronologicalIndex !== -1) {
      // Convert to reversed UI index
      const reversedIndex = fileFrames.length - 1 - chronologicalIndex;
      setSelectedFrameIndex(reversedIndex);
    }
    // If pinned frame is no longer found, keep current index (it will clamp in currentFrame useMemo)
  }, [fileFrames, pinnedFrameTimestamp]);

  // Interactive editing state
  const [editedContent, setEditedContent] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isReverting, setIsReverting] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Get the latest content from frames
  const latestContent = useMemo(() => {
    if (fileFrames.length === 0) return '';
    const latestFrame = fileFrames[fileFrames.length - 1];
    return latestFrame?.after ?? '';
  }, [fileFrames]);

  // Initialize edited content when entering interact mode or when latest changes
  const currentEditContent = editedContent ?? latestContent;

  // Get the currently displayed frame (null when viewing "Latest")
  const currentFrame = useMemo(() => {
    if (selectedFrameIndex < 0 || fileFrames.length === 0) {
      return null;
    }
    // Frames are in chronological order, we want most recent first
    const reversedIndex = fileFrames.length - 1 - selectedFrameIndex;
    return fileFrames[Math.max(0, Math.min(reversedIndex, fileFrames.length - 1))] ?? null;
  }, [fileFrames, selectedFrameIndex]);

  const activeFrame = useMemo(() => {
    if (selectedFrameIndex < 0) {
      return fileFrames[fileFrames.length - 1] ?? null;
    }
    return currentFrame;
  }, [fileFrames, selectedFrameIndex, currentFrame]);

  const textSpanMetadataList = useMemo(() => extractTextSpanMetadata(activeFrame), [activeFrame]);

  // Get latest annotation for footer
  const latestAnnotation = useMemo(() => getLatestAnnotation(annotations), [annotations]);

  // Determine language format for syntax highlighting
  const languageFormat = useMemo(() => inferFormatFromPath(filePath), [filePath]);

  // Content to display - "Latest" shows latestContent, historical frames show frame.after
  const displayContent = selectedFrameIndex < 0 ? latestContent : (currentFrame?.after ?? '');
  const operationLabel = currentFrame ? formatOperationLabel(currentFrame.operation) : null;
  const operationStyle = currentFrame ? getOperationStyle(currentFrame.operation) : null;
  const footerText = useMemo(
    () => currentFrame?.summary ?? formatFooterText(latestAnnotation),
    [currentFrame?.summary, latestAnnotation]
  );
  const imageGenerationLabel =
    latestAnnotation?.toolReason ||
    (status === 'running' ? 'Generating image preview...' : 'Image preview unavailable');

  const textSpanLineHighlights = useMemo(() => {
    if (!textSpanMetadataList.length || !displayContent) {
      return undefined;
    }
    const lines = displayContent.split(/\r?\n/);
    const totalLines = Math.max(lines.length, 1);
    const clampLine = (value: number) => Math.min(Math.max(value, 1), totalLines);

    const resolveRange = (
      span: TextSpanPreviewMetadata
    ): { startLine: number; endLine: number } | null => {
      if (typeof span.startLine === 'number' || typeof span.endLine === 'number') {
        const start = clampLine(span.startLine ?? span.endLine ?? 1);
        const end = clampLine(span.endLine ?? span.startLine ?? start);
        return { startLine: start, endLine: Math.max(end, start) };
      }
      if (typeof span.snippet === 'string' && span.snippet.length > 0) {
        const snippet = span.snippet;
        const joined = displayContent;
        const index = joined.indexOf(snippet);
        if (index !== -1) {
          const prefix = joined.slice(0, index);
          const start = clampLine(prefix.split(/\r?\n/).length);
          const end = clampLine(start + snippet.split(/\r?\n/).length - 1);
          return { startLine: start, endLine: Math.max(end, start) };
        }
        const firstLine = span.displayLines?.[0];
        if (firstLine) {
          const targetIndex = lines.findIndex(line => line.includes(firstLine));
          if (targetIndex !== -1) {
            const start = clampLine(targetIndex + 1);
            const end = clampLine(start + (span.displayLines?.length ?? 1) - 1);
            return { startLine: start, endLine: Math.max(end, start) };
          }
        }
      }
      return null;
    };

    const buildSegments = (
      span: TextSpanPreviewMetadata,
      range: { startLine: number; endLine: number }
    ): Array<{ line: number; startColumn?: number; endColumn?: number }> => {
      if (typeof span.startColumn !== 'number' && typeof span.endColumn !== 'number') {
        return [];
      }
      const startColumn = span.startColumn ?? 1;
      const endColumn = span.endColumn ?? undefined;
      const segments: Array<{ line: number; startColumn?: number; endColumn?: number }> = [
        {
          line: range.startLine,
          startColumn,
          endColumn: range.startLine === range.endLine ? endColumn : undefined,
        },
      ];
      if (range.endLine > range.startLine) {
        segments.push({
          line: range.endLine,
          startColumn: 1,
          endColumn,
        });
      }
      return segments;
    };

    const highlights = textSpanMetadataList.reduce<
      Array<{
        startLine: number;
        endLine: number;
        color: string;
        lineSegments?: Array<{ line: number; startColumn?: number; endColumn?: number }>;
      }>
    >((acc, span) => {
      const range = resolveRange(span);
      if (!range) {
        return acc;
      }
      acc.push({
        startLine: range.startLine,
        endLine: range.endLine,
        color: span.color ?? TEXT_SPAN_DEFAULT_COLOR,
        lineSegments: buildSegments(span, range),
      });
      return acc;
    }, []);

    return highlights.length ? highlights : undefined;
  }, [textSpanMetadataList, displayContent]);

  const textSpanHeader = useMemo(() => {
    if (!textSpanMetadataList.length) {
      return null;
    }
    return (
      <div className="flex flex-col gap-2 px-3 py-2 bg-slate-900/40">
        {textSpanMetadataList.map(span => {
          const chipColor = span.color ?? TEXT_SPAN_DEFAULT_COLOR;
          const chipBackground = normalizeHexToRgba(chipColor, 0.18);
          const chipBorder = normalizeHexToRgba(chipColor, 0.7);
          const rangeLabel = formatTextSpanRange(span);
          const contextLines = span.displayLines?.length
            ? span.displayLines
            : span.snippet
              ? [span.snippet]
              : null;
          return (
            <div
              key={span.id ?? `${span.label}-${rangeLabel ?? 'range'}`}
              className="flex flex-col gap-1"
            >
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-200">
                <span
                  className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide"
                  style={{
                    backgroundColor: chipBackground,
                    border: `1px solid ${chipBorder}`,
                    color: chipBorder,
                  }}
                >
                  {span.label ?? 'Text span'}
                </span>
                {rangeLabel ? (
                  <span className="text-[11px] text-slate-400">{rangeLabel}</span>
                ) : null}
              </div>
              {contextLines ? (
                <pre className="rounded bg-slate-950/60 px-2 py-1 text-[11px] text-slate-300 whitespace-pre-wrap">
                  {contextLines.join('\n')}
                </pre>
              ) : null}
            </div>
          );
        })}
      </div>
    );
  }, [textSpanMetadataList]);

  // Compute diff content (use provided diff or generate from before/after)
  const diffContent = useMemo(() => {
    if (!currentFrame) {
      return null;
    }
    // If diff is provided, use it
    if (currentFrame.diff) {
      return currentFrame.diff;
    }
    // Generate diff from before/after if both are available
    if (currentFrame.before && currentFrame.after) {
      return generateUnifiedDiff(currentFrame.before, currentFrame.after, filePath || 'file');
    }
    return null;
  }, [currentFrame, filePath]);

  const latestPreviewDiff = useMemo(() => {
    if (!isPreview || selectedFrameIndex >= 0 || fileFrames.length === 0) {
      return null;
    }
    const latestFrame = fileFrames[fileFrames.length - 1];
    if (!latestFrame) {
      return null;
    }
    if (typeof latestFrame.diff === 'string' && latestFrame.diff.trim().length > 0) {
      return latestFrame.diff;
    }
    if (latestFrame.before && latestFrame.after) {
      return generateUnifiedDiff(latestFrame.before, latestFrame.after, filePath || 'file');
    }
    return null;
  }, [fileFrames, filePath, isPreview, selectedFrameIndex]);

  const latestPreviewDiffSnippet = useMemo(() => {
    if (!latestPreviewDiff) {
      return null;
    }
    return latestPreviewDiff.split('\n').slice(0, 80).join('\n');
  }, [latestPreviewDiff]);

  const latestPreviewDiffStats = useMemo(
    () => extractDiffStats(latestPreviewDiff),
    [latestPreviewDiff]
  );
  const activeDiffStats = useMemo(() => {
    if (selectedFrameIndex >= 0 && diffContent) {
      return extractDiffStats(diffContent);
    }
    return latestPreviewDiffStats;
  }, [diffContent, latestPreviewDiffStats, selectedFrameIndex]);

  const selectedFrameEventId = useMemo(() => {
    if (!currentFrame?.metadata || typeof currentFrame.metadata !== 'object') {
      return undefined;
    }
    const eventId = (currentFrame.metadata as Record<string, unknown>).eventId;
    if (typeof eventId !== 'string' || eventId.trim().length === 0) {
      return undefined;
    }
    return eventId.trim();
  }, [currentFrame]);

  // Save file handler
  const handleSaveFile = useCallback(async () => {
    if (!hasInteractionContext || !filePath || editedContent === null) return;

    setIsSaving(true);
    try {
      await p1_fileTools.file(
        {
          action: 'update',
          file_path: filePath,
          content: editedContent,
          // No line_numbers = replace entire file
        },
        'User edited file in live stream',
        {
          agentId,
          sessionId,
          source: 'user',
          hiddenFromConversation: hideUserActionsFromAgent === true,
          userInitiated: true,
        }
      );
      // Reset edited content after successful save
      setEditedContent(null);
    } catch (error) {
      console.error('[FileLiveStreamWindow] Failed to save file:', error);
    } finally {
      setIsSaving(false);
    }
  }, [
    hasInteractionContext,
    filePath,
    editedContent,
    agentId,
    sessionId,
    hideUserActionsFromAgent,
  ]);

  // Handle opening file in editor
  const handleOpenInEditor = useCallback(async () => {
    if (!filePath) return;

    try {
      await p1_fileTools.file(
        {
          action: 'open',
          file_path: filePath,
        },
        'UI: Open file in editor from live stream',
        {
          agentId: agentId ?? undefined,
          sessionId: sessionId ?? undefined,
          source: 'user',
          userInitiated: true,
        }
      );
    } catch (error) {
      console.error('[FileLiveStreamWindow] Failed to open file:', error);
    }
  }, [filePath, agentId, sessionId]);

  const canRevertToSelectedFrame = Boolean(
    hasInteractionContext && filePath && selectedFrameIndex >= 0 && currentFrame
  );

  const handleRevertToSelectedFrame = useCallback(async () => {
    if (!filePath || !currentFrame || !hasInteractionContext || selectedFrameIndex < 0) {
      return;
    }

    setIsReverting(true);
    try {
      await p1_fileTools.file(
        {
          action: 'revert',
          file_path: filePath,
          target_content: currentFrame.after ?? '',
          target_event_id: selectedFrameEventId,
          target_timestamp: currentFrame.timestamp,
        },
        'User reverted file to selected stream version',
        {
          agentId,
          sessionId,
          source: 'user',
          hiddenFromConversation: hideUserActionsFromAgent === true,
          userInitiated: true,
        }
      );
      setEditedContent(null);
      setSelectedFrameIndex(-1);
      setPinnedFrameTimestamp(null);
    } catch (error) {
      console.error('[FileLiveStreamWindow] Failed to revert file:', error);
    } finally {
      setIsReverting(false);
    }
  }, [
    filePath,
    currentFrame,
    hasInteractionContext,
    selectedFrameIndex,
    selectedFrameEventId,
    agentId,
    sessionId,
    hideUserActionsFromAgent,
  ]);

  // Determine if open button should be shown
  const isRemoteScopedStream = Boolean(typeof deviceId === 'string' && deviceId.trim().length > 0);
  const canOpenInEditor = Boolean(filePath && !isRemoteScopedStream);

  // Check if content has been modified
  const hasUnsavedChanges = editedContent !== null && editedContent !== latestContent;
  const fileDisplayPath = shortenFileDisplayPath(filePath || windowName || title);
  const fileModeLabel =
    selectedFrameIndex >= 0 && diffContent
      ? 'Diff'
      : selectedFrameIndex >= 0
        ? 'Snapshot'
        : isInteractive && hasInteractionContext && !isPreview
          ? 'Editor'
          : 'Preview';
  const fileFormatLabel =
    languageFormat ?? (fileCategory !== 'unknown' ? fileCategory.toUpperCase() : 'File');
  const editorShellClasses = isPreview
    ? 'h-full min-h-0 w-full overflow-hidden bg-slate-950'
    : 'h-full min-h-0 w-full overflow-hidden border-t border-slate-800/70 bg-slate-950 shadow-inner';

  // Container classes
  // Full variant: height is controlled by parent Dialog, no max-h needed
  // Preview: rounded-xl, Full: rounded-xl to align with dialog container radius
  const containerClasses = isPreview
    ? `relative rounded-xl border border-slate-800/70 shadow-[0_20px_40px_rgba(8,15,28,0.5)] backdrop-blur-2xl overflow-hidden flex flex-col ${className ?? ''}`
    : hideWindowHeader
      ? `flex h-full min-h-0 flex-col overflow-hidden ${className ?? ''}`
      : `flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-slate-800/70 ${className ?? ''}`;

  const previewTextSize = isPreview ? 'xs' : 'xs';
  const shouldFitPreviewToContent = fitPreviewToContent && isPreview && fileCategory !== 'model3d';
  const previewWidthStyle = shouldFitPreviewToContent
    ? { width: 'fit-content', maxWidth: `${PREVIEW_MAX_WIDTH_COMPACT}px` }
    : { width: '100%' };

  return (
    <div
      className={containerClasses}
      style={{
        ...(isPreview ? { height: `${containerHeight}px`, minHeight: `${containerHeight}px` } : {}),
        ...previewWidthStyle,
        ...(zIndex !== undefined ? { zIndex, position: 'relative' as const } : {}),
      }}
    >
      {/* Header - hidden in borderless mode or when an outer Dialog owns chrome */}
      {!borderless && !hideWindowHeader && (
        <LiveStreamWindowHeader
          title={title}
          variant={variant}
          status={status}
          showControls={showControls}
          onClose={onClose}
          stream={event}
          appIcon={resolvedAppIcon}
          onOpenInEditor={canOpenInEditor ? handleOpenInEditor : undefined}
        />
      )}

      {!borderless && (
        <div
          className={`flex shrink-0 items-center justify-between gap-2 border-b border-slate-800/70 bg-slate-950/95 text-slate-300 ${
            isPreview ? 'px-2 py-1' : 'px-3 py-2'
          }`}
        >
          <div className="flex min-w-0 items-center gap-2">
            <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-sky-400/25 bg-sky-400/10 text-sky-200">
              <FileText className="h-3 w-3" />
            </span>
            <span className="shrink-0 rounded border border-slate-700/80 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-normal text-slate-300">
              {fileModeLabel}
            </span>
            <span className="min-w-0 truncate font-mono text-[11px] text-slate-200">
              {fileDisplayPath}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <span className="rounded border border-slate-700/80 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-normal text-slate-400">
              {fileFormatLabel}
            </span>
            {activeDiffStats ? (
              <span className="rounded border border-slate-700/80 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px]">
                <span className="text-emerald-400">+{activeDiffStats.added}</span>{' '}
                <span className="text-rose-400">-{activeDiffStats.removed}</span>
              </span>
            ) : null}
          </div>
        </div>
      )}

      {/* File content - renders based on file category */}
      <div
        className={`${isPreview ? 'cursor-pointer flex flex-col w-full h-full' : 'min-h-0 flex-1'} overflow-hidden`}
        style={{
          ...(isPreview ? { height: `${previewBodyHeight}px` } : { height: '100%', minHeight: 0 }),
          ...(isPreview && fileCategory !== 'model3d'
            ? {
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'flex-start',
                alignContent: 'flex-start',
                textAlign: 'left',
                width: '100%',
                paddingInline: '0px',
              }
            : {}),
        }}
        onClick={undefined}
        onWheel={
          isPreview
            ? event => {
                event.preventDefault();
                event.stopPropagation();
              }
            : undefined
        }
        onTouchMove={
          isPreview
            ? event => {
                event.preventDefault();
                event.stopPropagation();
              }
            : undefined
        }
      >
        {/* Image files */}
        {fileCategory === 'image' && latestImageSrc ? (
          <div
            className={`h-full flex items-start justify-start bg-slate-900/50 ${
              isPreview ? 'p-0' : 'p-2'
            }`}
          >
            <SecureImage
              src={latestImageSrc}
              alt={windowName || 'Image preview'}
              className="max-h-full max-w-full object-contain object-left-top rounded"
            />
          </div>
        ) : fileCategory === 'image' ? (
          <div
            className={`flex h-full w-full flex-col bg-slate-950/90 ${
              isPreview
                ? 'items-start justify-start px-3 py-3 text-left'
                : 'items-center justify-center px-5 py-6 text-center'
            }`}
          >
            <div
              className={`flex items-center gap-3 rounded-2xl border border-fuchsia-400/20 bg-slate-900/90 text-slate-100 shadow-[0_18px_48px_-28px_rgba(217,70,239,0.6)] ${
                isPreview ? 'px-3 py-2' : 'px-4 py-3'
              }`}
            >
              <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-fuchsia-400/25 bg-fuchsia-500/10 text-fuchsia-200">
                {status === 'running' ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <ImageIcon className="h-4 w-4" />
                )}
              </span>
              <div className="min-w-0">
                <div className="truncate text-sm font-medium text-white">
                  {windowName || 'Image'}
                </div>
                <div className="mt-0.5 text-xs leading-5 text-slate-300">
                  {imageGenerationLabel}
                </div>
              </div>
            </div>
            {!isPreview ? (
              <p className="mt-3 max-w-sm text-xs leading-5 text-slate-400">
                This stream is still rendering. The preview will switch to the final image as soon
                as the first artifact lands.
              </p>
            ) : null}
          </div>
        ) : fileCategory === 'video' && latestVideoSrc ? (
          /* Video files */
          <div
            className={`h-full flex items-start justify-start bg-slate-900/50 ${
              isPreview ? 'p-0' : 'p-2'
            }`}
          >
            <SecureVideo
              src={latestVideoSrc}
              controls
              playsInline
              preload="metadata"
              className="max-h-full max-w-full rounded"
            >
              {(event.subtitleTracks ?? [])
                .filter(track => track && typeof track.path === 'string' && track.path.trim())
                .map((track, idx) => {
                  const src = resolveSessionAssetSrc([track.path]) ?? track.path;
                  const label =
                    (typeof track.label === 'string' && track.label.trim()) ||
                    (typeof track.language === 'string' && track.language.trim()) ||
                    `Subtitles ${idx + 1}`;
                  return (
                    <SecureTrack
                      key={`${track.path}-${idx}`}
                      src={src}
                      kind={track.kind ?? 'subtitles'}
                      srcLang={track.language}
                      label={label}
                      default={track.default === true}
                    />
                  );
                })}
            </SecureVideo>
          </div>
        ) : fileCategory === 'audio' && latestAudioSrc ? (
          /* Audio files */
          <div
            className={`h-full flex items-start justify-start bg-slate-900/50 ${
              isPreview ? 'p-0' : 'p-3'
            }`}
          >
            <AudioLiveStreamPreview src={latestAudioSrc} title={windowName} compact={isPreview} />
          </div>
        ) : fileCategory === 'pdf' && latestPdfSrc ? (
          /* PDF files */
          <iframe
            src={latestPdfSrc}
            className="h-full w-full border-0"
            title={windowName || 'PDF preview'}
          />
        ) : fileCategory === 'model3d' && filePath ? (
          /* 3D model files */
          <div className={`h-full bg-slate-900/50 overflow-hidden ${isPreview ? 'p-0' : 'p-2'}`}>
            <Model3DPreview
              filePath={latestFramePreferredPath ?? filePath}
              mimeType={latestFrameMimeType ?? undefined}
              height="100%"
              viewResetKey={`${event.streamId}:${variant}`}
              showHeader={!isPreview}
            />
          </div>
        ) : shouldUseVisualFallback ? (
          /* Fallback to latest visual frame when file content is missing */
          <div
            className={`h-full flex items-start justify-start bg-slate-900/50 ${
              isPreview ? 'p-0' : 'p-2'
            }`}
          >
            <SecureImage
              src={latestVisualSrc as string}
              alt={windowName || 'File preview'}
              className="max-h-full max-w-full object-contain object-left-top rounded"
            />
          </div>
        ) : fileCategory === 'code' || fileFrames.length > 0 ? (
          /* Code/text files */
          <div className={editorShellClasses}>
            {/* Interactive editor mode */}
            {isInteractive && selectedFrameIndex < 0 && hasInteractionContext && !isPreview ? (
              <div className="h-full flex flex-col">
                {/* Save button bar */}
                <div className="flex items-center justify-between px-3 py-2 border-b border-slate-800/50 bg-slate-900/60">
                  <span className="text-[11px] text-slate-400">
                    {hasUnsavedChanges
                      ? t('liveStream.fileWindow.unsavedChanges')
                      : t('liveStream.fileWindow.editingFile')}
                  </span>
                  <button
                    type="button"
                    onClick={handleSaveFile}
                    disabled={isSaving || !hasUnsavedChanges}
                    className="flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1 text-[11px] font-medium text-white transition-colors hover:bg-sky-500 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <Save className="h-3 w-3" />
                    {isSaving ? t('liveStream.fileWindow.saving') : t('common.action.save')}
                  </button>
                </div>
                {/* Editable textarea */}
                <textarea
                  ref={textareaRef}
                  value={currentEditContent}
                  onChange={e => setEditedContent(e.target.value)}
                  className="flex-1 w-full resize-none bg-slate-950 p-4 font-mono text-xs text-slate-200 focus:outline-none scrollbar-thin scrollbar-thumb-slate-700 scrollbar-track-slate-900"
                  spellCheck={false}
                  style={{ minHeight: '200px' }}
                />
              </div>
            ) : selectedFrameIndex >= 0 && diffContent ? (
              // Historical frame - show diff (the delta)
              <CodePreview
                value={diffContent}
                language="diff"
                className="h-full"
                scrollable={!isPreview}
                textSize={previewTextSize}
                showLineNumbers={!isPreview}
                compact={isPreview}
                scrollToBottom={isTranscriptStream}
              />
            ) : selectedFrameIndex >= 0 && !diffContent && displayContent ? (
              // Historical frame but no diff available - show file content with message
              <div className="h-full flex flex-col">
                <div className="px-3 py-2 border-b border-slate-800/50 bg-slate-900/60 text-[11px] text-slate-400">
                  {t('liveStream.fileWindow.noDiffForFrame')}
                </div>
                <CodePreview
                  value={displayContent}
                  language={languageFormat ?? undefined}
                  className="flex-1"
                  scrollable={!isPreview}
                  textSize={previewTextSize}
                  showLineNumbers={!isPreview}
                  header={textSpanHeader ?? undefined}
                  lineHighlights={textSpanLineHighlights}
                  compact={isPreview}
                  scrollToBottom={isTranscriptStream}
                />
              </div>
            ) : isPreview && selectedFrameIndex < 0 && latestPreviewDiffSnippet ? (
              <div className="h-full flex flex-col">
                <div className="flex items-center justify-between border-b border-slate-800/60 bg-slate-900/70 px-2 py-1 text-[10px] text-slate-300">
                  <span>{t('liveStream.fileWindow.latestChange')}</span>
                  {latestPreviewDiffStats ? (
                    <span className="font-mono">
                      <span className="text-emerald-400">+{latestPreviewDiffStats.added}</span>{' '}
                      <span className="text-rose-400">-{latestPreviewDiffStats.removed}</span>
                    </span>
                  ) : null}
                </div>
                <CodePreview
                  value={latestPreviewDiffSnippet}
                  language="diff"
                  className="h-full"
                  scrollable={false}
                  textSize={previewTextSize}
                  showLineNumbers={false}
                  compact
                  scrollToBottom={false}
                />
              </div>
            ) : displayContent ? (
              // Latest/current - show full file content
              <CodePreview
                value={displayContent}
                language={languageFormat ?? undefined}
                className="h-full"
                scrollable={!isPreview}
                textSize={previewTextSize}
                showLineNumbers={!isPreview}
                header={textSpanHeader ?? undefined}
                lineHighlights={textSpanLineHighlights}
                compact={isPreview}
                scrollToBottom={isTranscriptStream}
              />
            ) : (
              <div className="flex h-full items-center justify-center text-slate-500 text-sm">
                {t('liveStream.fileWindow.noFileContent')}
              </div>
            )}
          </div>
        ) : latestImageSrc ? (
          /* Fallback: if we have visual frames but unknown category, show as image */
          <div className="h-full flex items-center justify-center bg-slate-900/50 p-2">
            <SecureImage
              src={latestImageSrc}
              alt={windowName || t('liveStream.fileWindow.filePreviewAlt')}
              className="max-h-full max-w-full object-contain object-left-top rounded"
            />
          </div>
        ) : (
          /* Unknown file type with no frames */
          <div className="h-full flex flex-col items-center justify-center text-slate-400 gap-3 p-4">
            <File className="h-12 w-12 text-slate-500" />
            <span className="text-sm">{windowName || t('liveStream.fileWindow.unknownFile')}</span>
            <span className="text-xs text-slate-500">
              {t('liveStream.fileWindow.previewNotAvailable')}
            </span>
          </div>
        )}
      </div>

      {/* Frame history strip (full variant only, at bottom like visual streams) */}
      {!isPreview && (
        <div className="border-t border-slate-800/60 bg-[linear-gradient(180deg,rgba(15,23,42,0.64),rgba(2,6,23,0.9))] backdrop-blur-xl">
          {/* Header row */}
          <div className="flex items-center justify-between px-4 py-2 border-b border-slate-800/30">
            <span className="text-[11px] text-slate-400">
              {fileFrames.length > 0
                ? t('liveStream.fileWindow.versionsCount', { count: fileFrames.length })
                : t('liveStream.fileWindow.currentFile')}
            </span>
            <div className="flex items-center gap-2">
              {operationLabel && operationStyle && selectedFrameIndex >= 0 && (
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${operationStyle}`}
                >
                  {operationLabel}
                </span>
              )}
              {selectedFrameIndex >= 0 && (
                <button
                  type="button"
                  onClick={event => {
                    event.stopPropagation();
                    void handleRevertToSelectedFrame();
                  }}
                  disabled={!canRevertToSelectedFrame || isReverting}
                  className="inline-flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/10 px-2 py-1 text-[10px] font-medium text-cyan-200 hover:bg-cyan-500/20 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <RotateCcw className="h-3 w-3" />
                  {isReverting ? t('liveStream.fileWindow.reverting') : t('common.action.revert')}
                </button>
              )}
            </div>
          </div>
          {/* Clickable frame cards */}
          <div className="flex gap-2 overflow-x-auto p-3 scrollbar-thin scrollbar-thumb-slate-700 scrollbar-track-slate-900">
            {/* Historical frame cards (oldest first, newest on right before Latest) */}
            {fileFrames.map((frame, chronologicalIdx) => {
              // Convert chronological index to reversed UI index (0 = most recent)
              const idx = fileFrames.length - 1 - chronologicalIdx;
              const isActive = idx === selectedFrameIndex;
              const frameOp = formatOperationLabel(frame.operation);
              const frameStyle = getOperationStyle(frame.operation);
              const frameDiff = frame.diff
                ? extractDiffStats(frame.diff)
                : frame.before && frame.after
                  ? extractDiffStats(generateUnifiedDiff(frame.before, frame.after, filePath || ''))
                  : null;
              const timestamp = new Date(frame.timestamp);
              const timeStr = timestamp.toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
              });
              // Preview of the diff or content
              const previewText = frame.diff
                ? frame.diff
                    .split('\n')
                    .filter(l => l.startsWith('+') || l.startsWith('-'))
                    .slice(0, 4)
                    .join('\n')
                : (frame.after?.split('\n').slice(0, 4).join('\n') ?? '');

              return (
                <div
                  key={`${frame.timestamp}-${idx}`}
                  onClick={() => {
                    setSelectedFrameIndex(idx);
                    setPinnedFrameTimestamp(frame.timestamp); // Pin to this frame's timestamp
                  }}
                  className={`flex-shrink-0 cursor-pointer rounded-lg border p-2 transition-all min-w-[140px] max-w-[180px] ${
                    isActive
                      ? 'border-sky-500 bg-sky-500/10 ring-1 ring-sky-500/50'
                      : 'border-slate-700/50 bg-slate-800/30 hover:border-slate-600 hover:bg-slate-800/50'
                  }`}
                >
                  {/* Timestamp and operation */}
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[9px] font-mono text-slate-400">{timeStr}</span>
                    <span className={`rounded px-1 py-0.5 text-[8px] font-medium ${frameStyle}`}>
                      {frameOp}
                    </span>
                  </div>
                  {/* Preview of changes */}
                  <div className="rounded bg-slate-900/80 p-1.5 border border-slate-700/30 mb-1">
                    <pre className="text-[8px] font-mono leading-tight overflow-hidden max-h-[48px]">
                      {previewText.split('\n').map((line, i) => (
                        <div
                          key={i}
                          className={
                            line.startsWith('+')
                              ? 'text-emerald-400'
                              : line.startsWith('-')
                                ? 'text-rose-400'
                                : 'text-slate-400'
                          }
                        >
                          {line.slice(0, 30) || ' '}
                        </div>
                      ))}
                    </pre>
                  </div>
                  {/* Diff stats */}
                  {frameDiff && (
                    <div className="text-[9px] font-mono">
                      <span className="text-emerald-400">+{frameDiff.added}</span>{' '}
                      <span className="text-rose-400">-{frameDiff.removed}</span>
                    </div>
                  )}
                  {/* Summary (truncated) */}
                  {frame.summary && (
                    <div className="text-[9px] text-slate-400 mt-0.5 truncate">{frame.summary}</div>
                  )}
                </div>
              );
            })}

            {/* "Latest" card - on the right */}
            <div
              onClick={e => {
                e.stopPropagation();
                setSelectedFrameIndex(-1);
                setPinnedFrameTimestamp(null); // Clear pinned frame when selecting "Latest"
              }}
              className={`flex-shrink-0 cursor-pointer rounded-lg border p-2 transition-all min-w-[140px] max-w-[180px] ${
                selectedFrameIndex < 0
                  ? 'border-sky-500 bg-sky-500/10 ring-1 ring-sky-500/50'
                  : 'border-slate-700/50 bg-slate-800/30 hover:border-slate-600 hover:bg-slate-800/50'
              }`}
            >
              {/* Latest label */}
              <div className="flex items-center gap-1.5 mb-1">
                <FileText className="h-3 w-3 text-sky-400" />
                <span className="text-[10px] font-semibold text-sky-400">
                  {t('liveStream.fileWindow.latestBadge')}
                </span>
              </div>
              {/* Preview of latest content */}
              <div className="rounded bg-slate-900/80 p-1.5 border border-slate-700/30 mb-1">
                <pre className="text-[8px] font-mono text-slate-400 leading-tight overflow-hidden max-h-[48px]">
                  {latestContent
                    ? latestContent.split('\n').slice(0, 4).join('\n').slice(0, 100) +
                      (latestContent.length > 100 ? '...' : '')
                    : t('liveStream.fileWindow.emptyFile')}
                </pre>
              </div>
              {/* Line count */}
              <div className="text-[9px] text-slate-500">
                {t('liveStream.fileWindow.linesCount', {
                  count: latestContent ? latestContent.split('\n').length : 0,
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Footer with annotation - hidden in borderless mode or outer Dialog chrome */}
      {!borderless && !hideWindowHeader && (
        <LiveStreamWindowFooter text={footerText} variant={variant} />
      )}
    </div>
  );
});
