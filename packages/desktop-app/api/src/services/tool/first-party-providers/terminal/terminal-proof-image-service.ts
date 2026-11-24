import { createToolPresentation } from '@aglit-ai/types';
import { isAnySessionAssetUri } from '@aglit-ai/runtime-api/node/conversations/app-scheme';
import * as crypto from 'crypto';
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as fsPromises from 'fs/promises';
import * as path from 'path';
import { isTextProofPath } from '../../../agent/file-text-preview-policy';
import { PathManager } from '../../../../utils/path-manager';
import {
  getTerminalProofQualityWarnings,
  writeTerminalProofQualityMetadata,
} from '../../terminal-proof-quality';
const TERMINAL_PREVIEW_MAX_LINE_LENGTH = 110;
const NON_IMAGE_PREVIEW_MAX_LINES = 40;
const NON_IMAGE_PREVIEW_MAX_CHARACTERS = 2000;
const NON_IMAGE_TEXT_PREVIEW_MAX_BYTES = 256 * 1024;
const ANSI_ESCAPE_SEQUENCE_REGEX = /\u001B\[[0-?]*[ -/]*[@-~]/g;
const ANSI_SINGLE_CHAR_ESCAPE_REGEX = /\u001B[@-_]/g;
const ANSI_OSC_SEQUENCE_REGEX = /\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)/g;

const decodeSegment = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const parseSessionAssetPath = (
  rawPath: string
): { employeeId: string; sessionId: string; restSegments: string[] } | null => {
  if (!rawPath || typeof rawPath !== 'string') {
    return null;
  }

  const parseFromPathname = (
    pathname: string
  ): { employeeId: string; sessionId: string; restSegments: string[] } | null => {
    const normalized = pathname.replace(/\\/g, '/');
    const match = normalized.match(/(?:^|\/)session-assets\/([^/]+)\/([^/]+)\/(.+)$/);
    if (!match) {
      return null;
    }
    const [, rawEmployeeId, rawSessionId, rawRest] = match;
    const restSegments = rawRest
      .split('/')
      .filter(segment => segment.length > 0)
      .map(segment => decodeSegment(segment));
    if (restSegments.length === 0) {
      return null;
    }
    return {
      employeeId: decodeSegment(rawEmployeeId),
      sessionId: decodeSegment(rawSessionId),
      restSegments,
    };
  };

  if (isAnySessionAssetUri(rawPath)) {
    const withoutScheme = rawPath.replace(/^aglit-ai(?:-[a-z]+)?:\/\//, '');
    const uriMatch = withoutScheme.match(/^session\/agents\/([^/]+)\/sessions\/([^/]+)\/(.+)$/);
    if (!uriMatch) {
      return null;
    }
    const [, rawEmployeeId, rawSessionId, rawRest] = uriMatch;
    const restSegments = rawRest
      .split('/')
      .filter(segment => segment.length > 0)
      .map(segment => decodeSegment(segment));
    if (restSegments.length === 0) {
      return null;
    }
    return {
      employeeId: decodeSegment(rawEmployeeId),
      sessionId: decodeSegment(rawSessionId),
      restSegments,
    };
  }

  const withoutFragment = rawPath.split('#', 1)[0] ?? rawPath;
  const withoutQuery = withoutFragment.split('?', 1)[0] ?? withoutFragment;
  const direct = parseFromPathname(withoutQuery);
  if (direct) {
    return direct;
  }

  try {
    const parsed = new URL(rawPath);
    return parseFromPathname(parsed.pathname);
  } catch {
    return null;
  }
};

const sanitizeTerminalLine = (value: string): string =>
  value
    .replace(ANSI_OSC_SEQUENCE_REGEX, '')
    .replace(ANSI_ESCAPE_SEQUENCE_REGEX, '')
    .replace(ANSI_SINGLE_CHAR_ESCAPE_REGEX, '')
    .replace(/\r/g, '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');

// Preserve source indentation and Unicode; the shared component wraps text for its surface.
const normalizeNonImagePreviewLine = (value: string): string => {
  return sanitizeTerminalLine(value).trimEnd();
};

const resolveSessionAssetPathToLocalPath = (
  rawPath: string,
  sessionPath: string,
  employeeId: string,
  sessionId: string
): string | null => {
  if (!rawPath || typeof rawPath !== 'string') {
    return null;
  }

  if (path.isAbsolute(rawPath) && fs.existsSync(rawPath)) {
    return rawPath;
  }

  const parsed = parseSessionAssetPath(rawPath);
  if (!parsed) {
    return null;
  }
  const matchesGlobalSession = parsed.employeeId === 'sessions' && parsed.sessionId === sessionId;
  const matchesAgentSession = parsed.employeeId === employeeId && parsed.sessionId === sessionId;
  if (!matchesGlobalSession && !matchesAgentSession) {
    return null;
  }

  const resolved = path.join(sessionPath, ...parsed.restSegments);
  return fs.existsSync(resolved) ? resolved : null;
};

const VIDEO_PROOF_EXTENSIONS = new Set(['.mp4', '.mov', '.m4v', '.webm', '.avi', '.mkv']);

const sessionProofAssetPath = (
  sessionPath: string,
  employeeId: string,
  sessionId: string,
  fileName: string
): string => {
  const globalSessionPath = path.join(PathManager.getUserDataPath(), 'sessions', sessionId);
  const scope =
    path.resolve(sessionPath) === path.resolve(globalSessionPath) ? 'sessions' : employeeId;
  return `/session-assets/${encodeURIComponent(scope)}/${encodeURIComponent(sessionId)}/proofs/${encodeURIComponent(fileName)}`;
};

const extractVideoProofFrame = async (sourcePath: string, outputPath: string): Promise<boolean> => {
  try {
    await new Promise<void>((resolve, reject) => {
      execFile(
        PathManager.getFfmpegBinaryPath(),
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-ss',
          '0.5',
          '-i',
          sourcePath,
          '-frames:v',
          '1',
          '-vf',
          'scale=min(1280\\,iw):-2',
          '-y',
          outputPath,
        ],
        { timeout: 10_000 },
        error => (error ? reject(error) : resolve())
      );
    });
    const stats = await fsPromises.stat(outputPath);
    return stats.isFile() && stats.size > 0;
  } catch (error) {
    console.warn('[PTYProofImage] Failed to extract a still frame from video proof:', error);
    return false;
  }
};

export const getNonImagePreviewLines = async (localPath: string): Promise<string[]> => {
  if (!isTextProofPath(localPath)) {
    return [];
  }

  let stats: fs.Stats;
  try {
    stats = await fsPromises.stat(localPath);
  } catch {
    return [];
  }
  if (!stats.isFile() || stats.size <= 0 || stats.size > NON_IMAGE_TEXT_PREVIEW_MAX_BYTES) {
    return [];
  }

  try {
    const raw = await fsPromises.readFile(localPath, 'utf-8');
    const lines = raw
      .split(/\r?\n/)
      .map(line => normalizeNonImagePreviewLine(line))
      .filter(line => line.length > 0);
    if (lines.length === 0) {
      return [];
    }
    const preview: string[] = [];
    let characters = 0;
    let omitted = false;
    for (const line of lines) {
      const remaining = NON_IMAGE_PREVIEW_MAX_CHARACTERS - characters;
      if (preview.length >= NON_IMAGE_PREVIEW_MAX_LINES || remaining <= 0) {
        omitted = true;
        break;
      }
      preview.push(line.slice(0, remaining));
      characters += line.length + 1;
      if (line.length > remaining) {
        omitted = true;
        break;
      }
    }
    if (omitted) {
      preview.push('[Preview excerpt — some content omitted. Open the original file for full text.]');
    }
    return preview;
  } catch {
    return [];
  }
};

/** Preserve the full selected output after terminal-control and whitespace normalization. */
export const terminalSnapshotLines = (content: string, lastLines: number): string[] => {
  const selected = content
    .split(/\r?\n/)
    .map(line => sanitizeTerminalLine(line).replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(-lastLines);
  const wrapped: string[] = [];
  for (const line of selected) {
    for (let offset = 0; offset < line.length; ) {
      if (wrapped.length >= 200) {
        throw new Error(
          'Terminal proof is too large for one readable image. Request fewer lines or narrower command output.'
        );
      }
      let end = Math.min(line.length, offset + TERMINAL_PREVIEW_MAX_LINE_LENGTH);
      if (end < line.length) {
        const space = line.lastIndexOf(' ', end);
        if (space > offset) end = space + 1;
      }
      wrapped.push(line.slice(offset, end));
      offset = end;
    }
  }
  return wrapped;
};

export const createTerminalSnapshotProofImage = async (options: {
  sessionPath: string;
  employeeId: string;
  sessionId: string;
  windowId: string;
  executionId: string;
  content: string;
  lastLines: number;
  title?: string;
}): Promise<{ localPath: string; sessionAssetUri: string; lineCount: number }> => {
  const previewLines = terminalSnapshotLines(options.content, options.lastLines);
  const safeExecutionId = options.executionId.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 80);
  const fileName = `terminal-snapshot-${safeExecutionId || Date.now()}.png`;
  const localPath = path.join(options.sessionPath, 'proofs', fileName);
  await fsPromises.mkdir(path.dirname(localPath), { recursive: true });
  const { captureToolPreviewImage } = await import('../../../agent/approval-notification-preview');
  const output = previewLines.join('\n');
  const captured = await captureToolPreviewImage(
    {
      phase: 'response',
      execution: {
        id: options.executionId,
        toolName: 'p1_terminal',
        arguments: { action: 'snapshot', windowId: options.windowId },
        result: { output },
        isError: false,
        timestamp: new Date(),
        filePath: '',
        presentation: createToolPresentation({
          toolName: 'p1_terminal',
          displayName: 'Terminal',
          actionLabel: options.title?.trim() || 'Terminal output',
        }),
        metadata: { result: { output } },
      },
    },
    localPath
  );
  if (!captured) throw new Error('Could not capture the shared terminal preview');
  await writeTerminalProofQualityMetadata(localPath, getTerminalProofQualityWarnings(previewLines));
  return {
    localPath,
    sessionAssetUri: sessionProofAssetPath(
      options.sessionPath,
      options.employeeId,
      options.sessionId,
      fileName
    ),
    lineCount: previewLines.length,
  };
};

export const ensureFileProofImage = async ({
  sessionPath,
  employeeId,
  sessionId,
  sourcePath,
}: {
  sessionPath: string;
  employeeId: string;
  sessionId: string;
  sourcePath: string;
}): Promise<string | undefined> => {
  const localSourcePath = resolveSessionAssetPathToLocalPath(
    sourcePath,
    sessionPath,
    employeeId,
    sessionId
  );
  if (!localSourcePath) {
    return undefined;
  }

  let stats: fs.Stats;
  try {
    stats = await fsPromises.stat(localSourcePath);
  } catch {
    return undefined;
  }
  if (!stats.isFile() || stats.size <= 0) {
    return undefined;
  }

  const hash = crypto
    .createHash('sha1')
    .update(`${localSourcePath}:${stats.size}:${stats.mtimeMs}`)
    .digest('hex')
    .slice(0, 12);
  const fileName = `file-preview-${hash}.png`;
  const sourceExt = path.extname(localSourcePath).toLowerCase();
  const resolvedFileName = VIDEO_PROOF_EXTENSIONS.has(sourceExt)
    ? `video-proof-frame-${hash}.png`
    : fileName;
  const outputPath = path.join(sessionPath, 'proofs', resolvedFileName);

  try {
    const existing = await fsPromises.stat(outputPath);
    if (existing.isFile() && existing.size > 0) {
      return sessionProofAssetPath(sessionPath, employeeId, sessionId, resolvedFileName);
    }
  } catch {
    // Not generated yet.
  }

  try {
    await fsPromises.mkdir(path.dirname(outputPath), { recursive: true });
    if (
      VIDEO_PROOF_EXTENSIONS.has(sourceExt) &&
      (await extractVideoProofFrame(localSourcePath, outputPath))
    ) {
      return sessionProofAssetPath(sessionPath, employeeId, sessionId, resolvedFileName);
    }
    const { captureFileTextProofImage } =
      await import('../../../agent/approval-notification-preview');
    if (
      !(await captureFileTextProofImage({
        sourcePath: localSourcePath,
        outputPath,
        displayPath: localSourcePath,
      }))
    )
      return undefined;
    if (fs.existsSync(outputPath)) {
      return sessionProofAssetPath(sessionPath, employeeId, sessionId, resolvedFileName);
    }
  } catch (error) {
    console.warn('[PTYProofImage] Failed to create file preview image:', error);
  }

  return undefined;
};
