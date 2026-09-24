import * as crypto from 'crypto';
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as fsPromises from 'fs/promises';
import * as path from 'path';
import { PathManager } from '../../../../utils/path-manager';
import {
  getTerminalProofQualityWarnings,
  writeTerminalProofQualityMetadata,
} from '../../terminal-proof-quality';

const TOOL_USE_PREVIEW_SCAN_LIMIT = 40;
const TERMINAL_PROOF_RELATIVE_PATH = path.join('proofs', 'pty-proof.png');
const TERMINAL_PREVIEW_MAX_LINES = 10;
const TERMINAL_PREVIEW_MAX_LINE_LENGTH = 110;
const NON_IMAGE_PREVIEW_MAX_LINES = 10;
const NON_IMAGE_PREVIEW_MAX_LINE_LENGTH = 110;
const NON_IMAGE_TEXT_PREVIEW_MAX_BYTES = 256 * 1024;
const ANSI_ESCAPE_SEQUENCE_REGEX = /\u001B\[[0-?]*[ -/]*[@-~]/g;
const ANSI_SINGLE_CHAR_ESCAPE_REGEX = /\u001B[@-_]/g;
const ANSI_OSC_SEQUENCE_REGEX = /\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)/g;

const asRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
};

const pickNonEmptyString = (...candidates: unknown[]): string | undefined => {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') {
      continue;
    }
    const trimmed = candidate.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return undefined;
};

const isTerminalToolName = (toolName: string | undefined): boolean => {
  if (!toolName) {
    return false;
  }
  return toolName === 'p1_terminal' || toolName.startsWith('p1_terminal_');
};

const decodeSegment = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const parseSessionAssetPath = (
  rawPath: string
): { agentId: string; sessionId: string; restSegments: string[] } | null => {
  if (!rawPath || typeof rawPath !== 'string') {
    return null;
  }

  const parseFromPathname = (
    pathname: string
  ): { agentId: string; sessionId: string; restSegments: string[] } | null => {
    const normalized = pathname.replace(/\\/g, '/');
    const match = normalized.match(/(?:^|\/)session-assets\/([^/]+)\/([^/]+)\/(.+)$/);
    if (!match) {
      return null;
    }
    const [, rawAgentId, rawSessionId, rawRest] = match;
    const restSegments = rawRest
      .split('/')
      .filter(segment => segment.length > 0)
      .map(segment => decodeSegment(segment));
    if (restSegments.length === 0) {
      return null;
    }
    return {
      agentId: decodeSegment(rawAgentId),
      sessionId: decodeSegment(rawSessionId),
      restSegments,
    };
  };

  if (rawPath.startsWith('aglit-ai://') || rawPath.startsWith('aglit-ai-dev://')) {
    const withoutScheme = rawPath.replace(/^aglit-ai(?:-dev)?:\/\//, '');
    const uriMatch = withoutScheme.match(/^session\/agents\/([^/]+)\/sessions\/([^/]+)\/(.+)$/);
    if (!uriMatch) {
      return null;
    }
    const [, rawAgentId, rawSessionId, rawRest] = uriMatch;
    const restSegments = rawRest
      .split('/')
      .filter(segment => segment.length > 0)
      .map(segment => decodeSegment(segment));
    if (restSegments.length === 0) {
      return null;
    }
    return {
      agentId: decodeSegment(rawAgentId),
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
    .replace(/[^\x09\x20-\x7E]/g, '');

const normalizePreviewLine = (value: string): string => {
  const sanitized = sanitizeTerminalLine(value).replace(/\s+/g, ' ').trim();
  if (!sanitized) {
    return '';
  }
  if (sanitized.length <= TERMINAL_PREVIEW_MAX_LINE_LENGTH) {
    return sanitized;
  }
  return `${sanitized.slice(0, TERMINAL_PREVIEW_MAX_LINE_LENGTH - 3)}...`;
};

const normalizeNonImagePreviewLine = (value: string): string => {
  const sanitized = sanitizeTerminalLine(value).replace(/\s+/g, ' ').trim();
  if (!sanitized) {
    return '';
  }
  if (sanitized.length <= NON_IMAGE_PREVIEW_MAX_LINE_LENGTH) {
    return sanitized;
  }
  return `${sanitized.slice(0, NON_IMAGE_PREVIEW_MAX_LINE_LENGTH - 3)}...`;
};

const resolveSessionAssetPathToLocalPath = (
  rawPath: string,
  sessionPath: string,
  agentId: string,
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
  const matchesGlobalSession = parsed.agentId === 'sessions' && parsed.sessionId === sessionId;
  const matchesAgentSession = parsed.agentId === agentId && parsed.sessionId === sessionId;
  if (!matchesGlobalSession && !matchesAgentSession) {
    return null;
  }

  const resolved = path.join(sessionPath, ...parsed.restSegments);
  return fs.existsSync(resolved) ? resolved : null;
};

const resolveAnsiPathToLocalPath = (
  rawPath: string,
  sessionPath: string,
  agentId: string,
  sessionId: string
): string | null => {
  if (!rawPath.toLowerCase().includes('.ansi')) {
    return null;
  }

  const resolved = resolveSessionAssetPathToLocalPath(rawPath, sessionPath, agentId, sessionId);
  if (!resolved) {
    return null;
  }
  if (!resolved.toLowerCase().endsWith('.ansi')) {
    return null;
  }
  return resolved;
};

const readRecentToolUseEntries = async (sessionPath: string): Promise<string[]> => {
  const toolUsePath = path.join(sessionPath, 'tool-use');
  let entries: string[];
  try {
    entries = await fsPromises.readdir(toolUsePath);
  } catch {
    return [];
  }

  return entries
    .filter(entry => entry.endsWith('.json'))
    .sort()
    .reverse()
    .slice(0, TOOL_USE_PREVIEW_SCAN_LIMIT)
    .map(entry => path.join(toolUsePath, entry));
};

const findLatestAnsiPathFromToolUse = async (
  sessionPath: string,
  agentId: string,
  sessionId: string
): Promise<string | undefined> => {
  const toolUseFiles = await readRecentToolUseEntries(sessionPath);
  for (const filePath of toolUseFiles) {
    try {
      const raw = await fsPromises.readFile(filePath, 'utf-8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const response = asRecord(parsed.response);
      const responseMeta = asRecord(response?._meta);
      const afterFrame = asRecord(responseMeta?.afterFrame);
      const latestFrame = asRecord(responseMeta?.latestFrame);
      const candidates = [
        afterFrame?.path,
        latestFrame?.path,
        responseMeta?.latestFramePath,
      ].filter(
        (candidate): candidate is string =>
          typeof candidate === 'string' && candidate.trim().length > 0
      );
      for (const candidate of candidates) {
        const localPath = resolveAnsiPathToLocalPath(candidate, sessionPath, agentId, sessionId);
        if (localPath) {
          return localPath;
        }
      }
    } catch {
      // Ignore malformed tool-use records.
    }
  }

  return undefined;
};

const findLatestAnsiPathFromTerminalAssets = async (
  sessionPath: string
): Promise<string | undefined> => {
  const terminalAssetsPath = path.join(sessionPath, 'terminal-assets');
  let entries: string[];
  try {
    entries = await fsPromises.readdir(terminalAssetsPath);
  } catch {
    return undefined;
  }

  const candidates = await Promise.all(
    entries
      .filter(name => name.toLowerCase().endsWith('.ansi'))
      .map(async name => {
        const fullPath = path.join(terminalAssetsPath, name);
        try {
          const stats = await fsPromises.stat(fullPath);
          return stats.isFile() ? { fullPath, mtimeMs: stats.mtimeMs } : null;
        } catch {
          return null;
        }
      })
  );

  const sorted = candidates
    .filter((entry): entry is { fullPath: string; mtimeMs: number } => entry !== null)
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  return sorted[0]?.fullPath;
};

const getTerminalPreviewLines = async (
  sessionPath: string,
  agentId: string,
  sessionId: string
): Promise<string[]> => {
  const ansiPath =
    (await findLatestAnsiPathFromToolUse(sessionPath, agentId, sessionId)) ||
    (await findLatestAnsiPathFromTerminalAssets(sessionPath));

  if (!ansiPath) {
    return [];
  }

  try {
    const raw = await fsPromises.readFile(ansiPath, 'utf-8');
    const lines = raw
      .split(/\r?\n/)
      .map(line => normalizePreviewLine(line))
      .filter(line => line.length > 0);
    if (lines.length === 0) {
      return [];
    }
    return lines.slice(-TERMINAL_PREVIEW_MAX_LINES);
  } catch (error) {
    console.warn('[PTYProofImage] Failed to read ANSI transcript for preview:', error);
    return [];
  }
};

const NON_IMAGE_TEXT_EXTENSIONS = new Set([
  '.ansi',
  '.txt',
  '.log',
  '.md',
  '.json',
  '.yaml',
  '.yml',
  '.csv',
  '.tsv',
  '.xml',
  '.html',
  '.js',
  '.ts',
  '.py',
  '.sh',
]);
const VIDEO_PROOF_EXTENSIONS = new Set(['.mp4', '.mov', '.m4v', '.webm', '.avi', '.mkv']);

const sessionProofAssetPath = (
  sessionPath: string,
  agentId: string,
  sessionId: string,
  fileName: string
): string => {
  const globalSessionPath = path.join(PathManager.getUserDataPath(), 'sessions', sessionId);
  const scope =
    path.resolve(sessionPath) === path.resolve(globalSessionPath) ? 'sessions' : agentId;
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

const getNonImagePreviewLines = async (localPath: string): Promise<string[]> => {
  const ext = path.extname(localPath).toLowerCase();
  if (!NON_IMAGE_TEXT_EXTENSIONS.has(ext)) {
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
    return lines.slice(0, NON_IMAGE_PREVIEW_MAX_LINES);
  } catch {
    return [];
  }
};

export const hasTerminalToolActivity = async (sessionPath: string): Promise<boolean> => {
  const toolUsePath = path.join(sessionPath, 'tool-use');
  let entries: string[];
  try {
    entries = await fsPromises.readdir(toolUsePath);
  } catch {
    return false;
  }

  const jsonEntries = entries
    .filter(entry => entry.endsWith('.json'))
    .sort()
    .reverse()
    .slice(0, TOOL_USE_PREVIEW_SCAN_LIMIT);

  for (const fileName of jsonEntries) {
    const filePath = path.join(toolUsePath, fileName);
    try {
      const raw = await fsPromises.readFile(filePath, 'utf-8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const request = asRecord(parsed.request);
      const requestToolName = pickNonEmptyString(request?.toolName);
      if (isTerminalToolName(requestToolName)) {
        return true;
      }
      const metadata = asRecord(parsed.metadata);
      const metadataToolName = pickNonEmptyString(metadata?.toolName, metadata?.resolvedToolId);
      if (isTerminalToolName(metadataToolName)) {
        return true;
      }
    } catch {
      // Ignore malformed records.
    }
  }

  return false;
};

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const buildPtyProofSvg = (agentId: string, sessionId: string, previewLines: string[]): string => {
  const shortSession = sessionId.length > 18 ? `${sessionId.slice(0, 18)}...` : sessionId;
  const lines =
    previewLines.length > 0
      ? [
          '$ terminal transcript snapshot',
          `agent=${agentId}`,
          `session=${shortSession}`,
          '',
          ...previewLines,
        ]
      : [
          '$ p1_terminal run',
          '> Executed command(s) in PTY session',
          '> Captured proof fallback image',
          `agent=${agentId}`,
          `session=${shortSession}`,
        ];
  const text = lines.map((line, index) => {
    const y = 92 + index * 30;
    return `<text x="32" y="${y}" fill="#DDE6FF" font-size="22" font-family="Menlo, Monaco, monospace">${escapeHtml(
      line
    )}</text>`;
  });
  return [
    '<svg width="1280" height="720" viewBox="0 0 1280 720" xmlns="http://www.w3.org/2000/svg">',
    '<defs>',
    '<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">',
    '<stop offset="0%" stop-color="#0B1220"/>',
    '<stop offset="100%" stop-color="#121B33"/>',
    '</linearGradient>',
    '</defs>',
    '<rect width="1280" height="720" fill="url(#bg)"/>',
    '<rect x="24" y="24" width="1232" height="672" rx="16" fill="#0A0F1D" stroke="#33415C"/>',
    '<circle cx="56" cy="52" r="8" fill="#FF6B6B"/>',
    '<circle cx="84" cy="52" r="8" fill="#FFD166"/>',
    '<circle cx="112" cy="52" r="8" fill="#06D6A0"/>',
    ...text,
    '<text x="32" y="688" fill="#8AA0D6" font-size="18" font-family="Menlo, Monaco, monospace">Synthetic PTY proof image</text>',
    '</svg>',
  ].join('');
};

const buildExplicitTerminalSnapshotSvg = (options: {
  title: string;
  windowId: string;
  previewLines: string[];
}): string => {
  const lines = options.previewLines.length > 0 ? options.previewLines : ['(terminal is empty)'];
  const height = Math.max(216, 132 + lines.length * 24);
  const text = lines.map((line, index) => {
    const y = 112 + index * 24;
    return `<text x="32" y="${y}" fill="#DDE6FF" font-size="17" font-family="Menlo, Monaco, monospace">${escapeHtml(
      line
    )}</text>`;
  });
  return [
    `<svg width="1280" height="${height}" viewBox="0 0 1280 ${height}" xmlns="http://www.w3.org/2000/svg">`,
    '<rect width="1280" height="100%" fill="#0B1220"/>',
    `<rect x="24" y="24" width="1232" height="${height - 48}" rx="16" fill="#0A0F1D" stroke="#33415C"/>`,
    '<circle cx="56" cy="52" r="8" fill="#FF6B6B"/>',
    '<circle cx="84" cy="52" r="8" fill="#FFD166"/>',
    '<circle cx="112" cy="52" r="8" fill="#06D6A0"/>',
    `<text x="136" y="59" fill="#FFFFFF" font-size="20" font-family="Menlo, Monaco, monospace">${escapeHtml(options.title)}</text>`,
    '<text x="32" y="84" fill="#8AA0D6" font-size="15" font-family="Menlo, Monaco, monospace">Terminal output</text>',
    ...text,
    '</svg>',
  ].join('');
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
  agentId: string;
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
  const svg = buildExplicitTerminalSnapshotSvg({
    title: options.title?.trim() || 'Terminal proof snapshot',
    windowId: options.windowId,
    previewLines,
  });
  const sharp = require('sharp') as typeof import('sharp').default;
  await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toFile(localPath);
  await writeTerminalProofQualityMetadata(localPath, getTerminalProofQualityWarnings(previewLines));
  return {
    localPath,
    sessionAssetUri: sessionProofAssetPath(
      options.sessionPath,
      options.agentId,
      options.sessionId,
      fileName
    ),
    lineCount: previewLines.length,
  };
};

const buildNonImageProofSvg = (
  agentId: string,
  sessionId: string,
  sourceLabel: string,
  sourceExt: string,
  sourceSizeBytes: number,
  previewLines: string[]
): string => {
  const shortSession = sessionId.length > 18 ? `${sessionId.slice(0, 18)}...` : sessionId;
  const lines = [
    '$ non-image proof snapshot',
    `agent=${agentId}`,
    `session=${shortSession}`,
    `source=${sourceLabel}`,
    `type=${sourceExt || 'unknown'} size=${sourceSizeBytes} bytes`,
    '',
    ...(previewLines.length > 0
      ? previewLines
      : ['(No text preview available for this file type)']),
  ];

  const text = lines.map((line, index) => {
    const y = 92 + index * 30;
    return `<text x="32" y="${y}" fill="#DDE6FF" font-size="22" font-family="Menlo, Monaco, monospace">${escapeHtml(
      line
    )}</text>`;
  });

  return [
    '<svg width="1280" height="720" viewBox="0 0 1280 720" xmlns="http://www.w3.org/2000/svg">',
    '<defs>',
    '<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">',
    '<stop offset="0%" stop-color="#0B1220"/>',
    '<stop offset="100%" stop-color="#121B33"/>',
    '</linearGradient>',
    '</defs>',
    '<rect width="1280" height="720" fill="url(#bg)"/>',
    '<rect x="24" y="24" width="1232" height="672" rx="16" fill="#0A0F1D" stroke="#33415C"/>',
    '<circle cx="56" cy="52" r="8" fill="#FF6B6B"/>',
    '<circle cx="84" cy="52" r="8" fill="#FFD166"/>',
    '<circle cx="112" cy="52" r="8" fill="#06D6A0"/>',
    ...text,
    '<text x="32" y="688" fill="#8AA0D6" font-size="18" font-family="Menlo, Monaco, monospace">Synthetic non-image proof image</text>',
    '</svg>',
  ].join('');
};

export const ensureSyntheticPtyProofImage = async ({
  sessionPath,
  agentId,
  sessionId,
}: {
  sessionPath: string;
  agentId: string;
  sessionId: string;
}): Promise<string | undefined> => {
  const hasTerminalActivity = await hasTerminalToolActivity(sessionPath);
  if (!hasTerminalActivity) {
    return undefined;
  }

  const outputPath = path.join(sessionPath, TERMINAL_PROOF_RELATIVE_PATH);
  try {
    const stats = await fsPromises.stat(outputPath);
    if (stats.isFile() && stats.size > 0) {
      return sessionProofAssetPath(sessionPath, agentId, sessionId, 'pty-proof.png');
    }
  } catch {
    // File does not exist yet.
  }

  try {
    await fsPromises.mkdir(path.dirname(outputPath), { recursive: true });
    const previewLines = await getTerminalPreviewLines(sessionPath, agentId, sessionId);
    const svg = buildPtyProofSvg(agentId, sessionId, previewLines);
    const sharp = require('sharp') as typeof import('sharp').default;
    const png = await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toBuffer();
    await fsPromises.writeFile(outputPath, png);
    if (fs.existsSync(outputPath)) {
      return sessionProofAssetPath(sessionPath, agentId, sessionId, 'pty-proof.png');
    }
  } catch (error) {
    console.warn('[PTYProofImage] Failed to create synthetic PTY proof image:', error);
  }

  return undefined;
};

export const ensureSyntheticNonImageProofImage = async ({
  sessionPath,
  agentId,
  sessionId,
  sourcePath,
}: {
  sessionPath: string;
  agentId: string;
  sessionId: string;
  sourcePath: string;
}): Promise<string | undefined> => {
  const localSourcePath = resolveSessionAssetPathToLocalPath(
    sourcePath,
    sessionPath,
    agentId,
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
  const fileName = `non-image-proof-${hash}.png`;
  const sourceExt = path.extname(localSourcePath).toLowerCase();
  const resolvedFileName = VIDEO_PROOF_EXTENSIONS.has(sourceExt)
    ? `video-proof-frame-${hash}.png`
    : fileName;
  const outputPath = path.join(sessionPath, 'proofs', resolvedFileName);

  try {
    const existing = await fsPromises.stat(outputPath);
    if (existing.isFile() && existing.size > 0) {
      return sessionProofAssetPath(sessionPath, agentId, sessionId, resolvedFileName);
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
      return sessionProofAssetPath(sessionPath, agentId, sessionId, resolvedFileName);
    }
    const previewLines = await getNonImagePreviewLines(localSourcePath);
    const svg = buildNonImageProofSvg(
      agentId,
      sessionId,
      path.basename(localSourcePath),
      sourceExt,
      stats.size,
      previewLines
    );
    const sharp = require('sharp') as typeof import('sharp').default;
    const png = await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toBuffer();
    await fsPromises.writeFile(outputPath, png);
    if (fs.existsSync(outputPath)) {
      return sessionProofAssetPath(sessionPath, agentId, sessionId, resolvedFileName);
    }
  } catch (error) {
    console.warn('[PTYProofImage] Failed to create synthetic non-image proof image:', error);
  }

  return undefined;
};
