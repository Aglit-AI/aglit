import { BrowserWindow, ipcMain, screen, app } from 'electron';
import fs from 'fs';
import os from 'os';
import path from 'path';

type LearningClip = {
  audioPath: string;
  filename: string;
  modifiedAt: number;
  tags: string[];
  expectedText?: string;
  notes?: string;
  updatedAt?: string;
};

type LearningAnnotation = {
  timestamp: number;
  audioPath?: string;
  transcript?: string;
  tags: string[];
  expectedText?: string;
  notes?: string;
  rangeStart?: number;
  rangeEnd?: number;
  mode?: 'live' | 'range';
  updatedAt?: string;
};

type LearningFrame = {
  timestamp: number;
  transcript: string;
  audioPath: string;
  speakers?: Array<{ speaker: string; text: string; start: number; end: number }>;
  source?: string;
  staleAgeMs?: number;
  audioDurationMs?: number;
};

const DEFAULT_LIMIT = 200;
const CSV_HEADERS = [
  'timestamp',
  'audio',
  'transcript',
  'tags',
  'expected',
  'notes',
  'updated_at',
  'range_start',
  'range_end',
  'mode',
];
let interactiveLearningWindow: BrowserWindow | null = null;
let handlersRegistered = false;
let allowClose = false;
let lastAnnotationKey: string | null = null;
let lastAnnotationAt = 0;
const GLOBAL_WINDOW_KEY = '__interactiveLearningWindow__';

export function setupInteractiveLearningHandlers(): void {
  if (handlersRegistered) return;
  handlersRegistered = true;

  app.on('before-quit', () => {
    allowClose = true;
    if (interactiveLearningWindow && !interactiveLearningWindow.isDestroyed()) {
      interactiveLearningWindow.close();
    }
  });

  ipcMain.handle('interactive-learning:open', () => {
    openInteractiveLearningWindow();
    return { success: true };
  });

  ipcMain.handle('interactive-learning:close', () => {
    closeInteractiveLearningWindow();
    return { success: true };
  });

  ipcMain.handle('interactive-learning:get-state', () => {
    return { open: interactiveLearningWindow !== null && !interactiveLearningWindow.isDestroyed() };
  });

  ipcMain.handle('interactive-learning:list-clips', (_event, args?: { limit?: number }) => {
    const limit = typeof args?.limit === 'number' ? args.limit : DEFAULT_LIMIT;
    return listLearningClips(limit);
  });

  ipcMain.handle(
    'interactive-learning:list-frames',
    (_event, args?: { limit?: number; offset?: number; tail?: boolean }) => {
      const limit = typeof args?.limit === 'number' ? args.limit : DEFAULT_LIMIT;
      const offset = typeof args?.offset === 'number' ? args.offset : 0;
      const tail = args?.tail === true;
      return listLearningFrames(limit, offset, tail);
    }
  );

  ipcMain.handle('interactive-learning:get-audio', (_event, args?: { audioPath?: string }) => {
    if (!args?.audioPath) {
      return { success: false, error: 'audioPath required' };
    }
    const audioPath = expandHomeDir(args.audioPath);
    if (!fs.existsSync(audioPath)) {
      return { success: false, error: 'Audio file not found' };
    }
    const buffer = fs.readFileSync(audioPath);
    return { success: true, data: buffer.toString('base64') };
  });

  ipcMain.handle(
    'interactive-learning:save-annotation',
    (
      _event,
      args?: {
        audioPath?: string;
        transcript?: string;
        timestamp?: number;
        tags?: string[];
        expectedText?: string;
        notes?: string;
        rangeStart?: number;
        rangeEnd?: number;
        mode?: 'live' | 'range';
      }
    ) => {
      const tags = Array.isArray(args?.tags) ? args.tags : [];
      const expectedText = args?.expectedText ?? '';
      const dedupeKey = JSON.stringify({
        tags,
        expectedText,
        rangeStart: args?.rangeStart ?? null,
        rangeEnd: args?.rangeEnd ?? null,
        mode: args?.mode ?? null,
        transcript: args?.transcript ?? '',
      });
      const now = Date.now();
      if (lastAnnotationKey === dedupeKey && now - lastAnnotationAt < 3000) {
        return { success: true };
      }
      const updatedAt = new Date().toISOString();
      const annotation: LearningAnnotation = {
        timestamp: typeof args?.timestamp === 'number' ? args.timestamp : Date.now(),
        audioPath: args?.audioPath,
        transcript: args?.transcript,
        tags,
        expectedText,
        notes: args?.notes ?? '',
        rangeStart: typeof args?.rangeStart === 'number' ? args.rangeStart : undefined,
        rangeEnd: typeof args?.rangeEnd === 'number' ? args.rangeEnd : undefined,
        mode: args?.mode === 'range' ? 'range' : args?.mode === 'live' ? 'live' : undefined,
        updatedAt,
      };
      appendAnnotation(annotation);
      lastAnnotationKey = dedupeKey;
      lastAnnotationAt = now;
      return { success: true };
    }
  );
}

function openInteractiveLearningWindow(): void {
  const existing = getExistingInteractiveWindow();
  if (existing) {
    interactiveLearningWindow = existing;
    existing.show();
    existing.focus();
    return;
  }

  const preloadPath = path.join(__dirname, 'preload.js');
  const disableBackgroundThrottling =
    (process.env.AGLIT_DISABLE_BACKGROUND_THROTTLING || '').trim() === '1';
  const { height: screenHeight } = screen.getPrimaryDisplay().workAreaSize;
  const windowWidth = 360;
  const windowHeight = Math.max(240, Math.round(screenHeight / 3));
  interactiveLearningWindow = new BrowserWindow({
    width: windowWidth,
    height: windowHeight,
    frame: false,
    backgroundColor: '#0f172a',
    title: 'Speech to Text Debugging',
    resizable: false,
    minimizable: true,
    maximizable: false,
    closable: true,
    alwaysOnTop: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      backgroundThrottling: !disableBackgroundThrottling,
    },
  });

  // Use path-based detection to match main.ts behavior
  const execPath = process.execPath || process.argv[0] || '';
  const isDev = (() => {
    if (process.env.NODE_ENV === 'production') return false;
    if (process.env.NODE_ENV === 'development') return true;
    // If running from a bundled .app, it's production
    if (execPath.includes('.app/Contents/MacOS/')) return false;
    // If running from dist-electron or node_modules/.bin, it's likely development
    if (execPath.includes('dist-electron') || execPath.includes('node_modules/.bin/electron'))
      return true;
    return true;
  })();

  if (isDev) {
    const devURL =
      process.env.VITE_DEV_SERVER_URL ||
      `http://localhost:${process.env.VITE_DESKTOP_APP_PORT || '5174'}`;
    void interactiveLearningWindow.loadURL(`${devURL}/interactive-learning.html`);
  } else {
    // In production, load from Express server (same as main window)
    const serverPort = parseInt(process.env.SERVER_PORT || '49117');
    void interactiveLearningWindow.loadURL(
      `http://localhost:${serverPort}/interactive-learning.html`
    );
  }

  interactiveLearningWindow.on('close', event => {
    if (!allowClose) {
      event.preventDefault();
      return;
    }
  });

  interactiveLearningWindow.on('closed', () => {
    interactiveLearningWindow = null;
    const globalAny = global as typeof globalThis & Record<string, BrowserWindow | undefined>;
    globalAny[GLOBAL_WINDOW_KEY] = undefined;
  });

  const globalAny = global as typeof globalThis & Record<string, BrowserWindow | undefined>;
  globalAny[GLOBAL_WINDOW_KEY] = interactiveLearningWindow;
}

function closeInteractiveLearningWindow(): void {
  const existing = getExistingInteractiveWindow();
  if (existing && !existing.isDestroyed()) {
    allowClose = true;
    existing.close();
    allowClose = false;
  }
}

function getExistingInteractiveWindow(): BrowserWindow | null {
  const globalAny = global as typeof globalThis & Record<string, BrowserWindow | undefined>;
  const cached = globalAny[GLOBAL_WINDOW_KEY];
  if (cached && !cached.isDestroyed()) {
    return cached;
  }

  const windows = BrowserWindow.getAllWindows().filter(win => {
    if (win.isDestroyed()) return false;
    const url = win.webContents?.getURL?.() ?? '';
    return win.getTitle() === 'Speech to Text Debugging' || url.includes('interactive-learning');
  });

  if (windows.length === 0) {
    return null;
  }

  const [primary, ...duplicates] = windows;
  for (const extra of duplicates) {
    try {
      extra.close();
    } catch {
      // Ignore close failures
    }
  }
  globalAny[GLOBAL_WINDOW_KEY] = primary;
  return primary;
}

function listLearningClips(limit: number): LearningClip[] {
  const audioDir = getVoiceDebugDir();
  if (!fs.existsSync(audioDir)) return [];

  const annotations = readAnnotations();
  const files = fs
    .readdirSync(audioDir)
    .filter(file => file.endsWith('.wav'))
    .map(file => {
      const audioPath = path.join(audioDir, file);
      const stat = fs.statSync(audioPath);
      return { audioPath, filename: file, modifiedAt: stat.mtimeMs };
    })
    .sort((a, b) => b.modifiedAt - a.modifiedAt)
    .slice(0, limit);

  return files.map(file => {
    const annotation = annotations.get(file.audioPath);
    return {
      ...file,
      tags: annotation?.tags ?? [],
      expectedText: annotation?.expectedText ?? '',
      notes: annotation?.notes ?? '',
      updatedAt: annotation?.updatedAt,
    };
  });
}

function readAnnotations(): Map<string, LearningAnnotation> {
  const annotationsPath = getAnnotationsPath();
  if (!fs.existsSync(annotationsPath)) return new Map();

  const raw = fs.readFileSync(annotationsPath, 'utf8');
  const lines = raw.split(/\r?\n/).filter(line => line.trim().length > 0);
  if (lines.length <= 1) return new Map();

  const header = parseCsvLine(lines[0]);
  const columns = header.map(h => h.trim().toLowerCase());
  const idx = {
    timestamp: columns.indexOf('timestamp'),
    audioPath: columns.indexOf('audio'),
    transcript: columns.indexOf('transcript'),
    tags: columns.indexOf('tags'),
    expectedText: columns.indexOf('expected'),
    notes: columns.indexOf('notes'),
    updatedAt: columns.indexOf('updated_at'),
    rangeStart: columns.indexOf('range_start'),
    rangeEnd: columns.indexOf('range_end'),
    mode: columns.indexOf('mode'),
  };

  const map = new Map<string, LearningAnnotation>();
  for (const line of lines.slice(1)) {
    const fields = parseCsvLine(line);
    const audioPath = fields[idx.audioPath];
    const timestamp = Number(fields[idx.timestamp] || 0);
    if (!audioPath) continue;
    const rangeStartValue =
      idx.rangeStart >= 0 && fields[idx.rangeStart] ? Number(fields[idx.rangeStart]) : undefined;
    const rangeEndValue =
      idx.rangeEnd >= 0 && fields[idx.rangeEnd] ? Number(fields[idx.rangeEnd]) : undefined;
    map.set(audioPath, {
      timestamp: Number.isFinite(timestamp) ? timestamp : 0,
      audioPath,
      transcript: idx.transcript >= 0 ? fields[idx.transcript] || '' : '',
      tags: (fields[idx.tags] || '')
        .split('|')
        .map(t => t.trim())
        .filter(Boolean),
      expectedText: fields[idx.expectedText] || '',
      notes: fields[idx.notes] || '',
      rangeStart: Number.isFinite(rangeStartValue) ? rangeStartValue : undefined,
      rangeEnd: Number.isFinite(rangeEndValue) ? rangeEndValue : undefined,
      mode: idx.mode >= 0 ? (fields[idx.mode] as 'live' | 'range') : undefined,
      updatedAt: fields[idx.updatedAt] || '',
    });
  }
  return map;
}

function appendAnnotation(annotation: LearningAnnotation): void {
  const annotationsPath = getAnnotationsPath();
  fs.mkdirSync(path.dirname(annotationsPath), { recursive: true });
  ensureAnnotationsHeader(annotationsPath);
  const row = [
    String(annotation.timestamp),
    annotation.audioPath ?? '',
    annotation.transcript ?? '',
    annotation.tags.join('|'),
    annotation.expectedText ?? '',
    annotation.notes ?? '',
    annotation.updatedAt ?? '',
    annotation.rangeStart !== undefined ? String(annotation.rangeStart) : '',
    annotation.rangeEnd !== undefined ? String(annotation.rangeEnd) : '',
    annotation.mode ?? '',
  ];
  fs.appendFileSync(annotationsPath, row.map(escapeCsv).join(',') + '\n', 'utf8');
}

function ensureAnnotationsHeader(annotationsPath: string): void {
  if (!fs.existsSync(annotationsPath)) {
    fs.writeFileSync(annotationsPath, CSV_HEADERS.map(escapeCsv).join(',') + '\n', 'utf8');
    return;
  }

  const raw = fs.readFileSync(annotationsPath, 'utf8');
  const lines = raw.split(/\r?\n/);
  if (lines.length === 0) {
    fs.writeFileSync(annotationsPath, CSV_HEADERS.map(escapeCsv).join(',') + '\n', 'utf8');
    return;
  }

  const header = parseCsvLine(lines[0]).map(h => h.trim().toLowerCase());
  const missing = CSV_HEADERS.some(col => !header.includes(col));
  if (!missing) return;

  const rows = lines.slice(1).filter(line => line.trim().length > 0);
  const nextLines: string[] = [CSV_HEADERS.map(escapeCsv).join(',')];
  for (const line of rows) {
    const fields = parseCsvLine(line);
    const record: Record<string, string> = {};
    for (let i = 0; i < header.length; i += 1) {
      record[header[i]] = fields[i] ?? '';
    }
    const rebuilt = CSV_HEADERS.map(col => record[col] ?? '');
    nextLines.push(rebuilt.map(escapeCsv).join(','));
  }
  fs.writeFileSync(annotationsPath, `${nextLines.join('\n')}\n`, 'utf8');
}

function getVoiceDebugDir(): string {
  const logsDir = resolveLogsRoot();
  return path.join(logsDir, 'voice-debug');
}

function getAnnotationsPath(): string {
  const logsDir = resolveLogsRoot();
  return path.join(logsDir, 'voice-learning', 'annotations.csv');
}

function listLearningFrames(
  limit: number,
  offset: number,
  tail: boolean
): { total: number; frames: LearningFrame[] } {
  const framesPath = getFramesPath();
  if (!fs.existsSync(framesPath)) return { total: 0, frames: [] };
  const raw = fs.readFileSync(framesPath, 'utf8');
  const frames: LearningFrame[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (typeof parsed.timestamp !== 'number') continue;
      if (typeof parsed.audioPath !== 'string') continue;
      const speakers = Array.isArray(parsed.speakers)
        ? parsed.speakers
            .map((seg: any) => ({
              speaker: typeof seg?.speaker === 'string' ? seg.speaker : 'SPEAKER_00',
              text: typeof seg?.text === 'string' ? seg.text : '',
              start: typeof seg?.start === 'number' ? seg.start : 0,
              end: typeof seg?.end === 'number' ? seg.end : 0,
            }))
            .filter(
              (seg: { speaker: string; text: string; start: number; end: number }) =>
                seg.text.trim().length > 0
            )
        : undefined;
      frames.push({
        timestamp: parsed.timestamp,
        transcript: typeof parsed.transcript === 'string' ? parsed.transcript : '',
        audioPath: parsed.audioPath,
        speakers: speakers && speakers.length > 0 ? speakers : undefined,
        source: typeof parsed.source === 'string' ? parsed.source : undefined,
        staleAgeMs: typeof parsed.staleAgeMs === 'number' ? parsed.staleAgeMs : undefined,
        audioDurationMs:
          typeof parsed.audioDurationMs === 'number' ? parsed.audioDurationMs : undefined,
      });
    } catch {
      // Ignore malformed entries
    }
  }
  const sorted = frames.sort((a, b) => a.timestamp - b.timestamp);
  const total = sorted.length;
  if (total === 0) return { total: 0, frames: [] };
  if (tail) {
    const start = Math.max(0, total - limit);
    return { total, frames: sorted.slice(start) };
  }
  const safeOffset = Math.max(0, Math.min(offset, total));
  return { total, frames: sorted.slice(safeOffset, safeOffset + limit) };
}

function getFramesPath(): string {
  const logsDir = resolveLogsRoot();
  return path.join(logsDir, 'voice-learning', 'frames.jsonl');
}

function isDevMode(): boolean {
  const execPath = process.execPath || process.argv[0] || '';
  if (process.env.NODE_ENV === 'production') return false;
  if (process.env.NODE_ENV === 'development') return true;
  if (execPath.includes('.app/Contents/MacOS/')) return false;
  if (execPath.includes('dist-electron') || execPath.includes('node_modules/.bin/electron'))
    return true;
  return true;
}

function resolveUserDataRoot(): string {
  // Use AGLIT_USER_DATA_PATH if set (for consistency with API server)
  // Otherwise fall back to Electron's app.getPath
  if (process.env.AGLIT_USER_DATA_PATH) {
    return expandHomeDir(process.env.AGLIT_USER_DATA_PATH);
  }
  return app.getPath('userData');
}

function resolveLogsRoot(): string {
  const baseDir = resolveUserDataRoot();
  if (path.basename(baseDir) === 'logs') {
    return baseDir;
  }
  return path.join(baseDir, 'logs');
}

function expandHomeDir(inputPath: string): string {
  if (inputPath.startsWith('~/')) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (char === ',' && !inQuotes) {
      result.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  result.push(current);
  return result;
}

function escapeCsv(value: string): string {
  if (value.includes('"') || value.includes(',') || value.includes('\n')) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}
