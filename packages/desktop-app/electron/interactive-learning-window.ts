import { BrowserWindow, ipcMain } from 'electron';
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
  updatedAt?: string;
};

type LearningFrame = {
  timestamp: number;
  transcript: string;
  audioPath: string;
  source?: string;
};

const DEFAULT_LIMIT = 200;
const CSV_HEADERS = ['timestamp', 'audio', 'transcript', 'tags', 'expected', 'notes', 'updated_at'];
const FRAME_WINDOW_SECONDS = Number(process.env.AGLIT_LEARNING_FRAME_WINDOW_S) || 30;

let interactiveLearningWindow: BrowserWindow | null = null;
let handlersRegistered = false;

export function setupInteractiveLearningHandlers(): void {
  if (handlersRegistered) return;
  handlersRegistered = true;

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

  ipcMain.handle(
    'interactive-learning:list-clips',
    (_event, args?: { limit?: number }) => {
      const limit = typeof args?.limit === 'number' ? args.limit : DEFAULT_LIMIT;
      return listLearningClips(limit);
    }
  );

  ipcMain.handle('interactive-learning:list-frames', () => {
    return {
      windowSeconds: FRAME_WINDOW_SECONDS,
      frames: listLearningFrames(FRAME_WINDOW_SECONDS),
    };
  });

  ipcMain.handle(
    'interactive-learning:get-audio',
    (_event, args?: { audioPath?: string }) => {
      if (!args?.audioPath) {
        return { success: false, error: 'audioPath required' };
      }
      const audioPath = expandHomeDir(args.audioPath);
      if (!fs.existsSync(audioPath)) {
        return { success: false, error: 'Audio file not found' };
      }
      const buffer = fs.readFileSync(audioPath);
      return { success: true, data: buffer.toString('base64') };
    }
  );

  ipcMain.handle(
    'interactive-learning:save-annotation',
    (_event, args?: {
      audioPath?: string;
      transcript?: string;
      timestamp?: number;
      tags?: string[];
      expectedText?: string;
      notes?: string;
    }) => {
      const updatedAt = new Date().toISOString();
      const annotation: LearningAnnotation = {
        timestamp: typeof args?.timestamp === 'number' ? args.timestamp : Date.now(),
        audioPath: args?.audioPath,
        transcript: args?.transcript,
        tags: Array.isArray(args.tags) ? args.tags : [],
        expectedText: args.expectedText ?? '',
        notes: args.notes ?? '',
        updatedAt,
      };
      appendAnnotation(annotation);
      return { success: true };
    }
  );
}

function openInteractiveLearningWindow(): void {
  if (interactiveLearningWindow && !interactiveLearningWindow.isDestroyed()) {
    interactiveLearningWindow.show();
    interactiveLearningWindow.focus();
    return;
  }

  const preloadPath = path.join(__dirname, 'preload.js');
  interactiveLearningWindow = new BrowserWindow({
    width: 520,
    height: 720,
    backgroundColor: '#0f172a',
    title: 'Interactive Learning',
    resizable: true,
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
      backgroundThrottling: false,
    },
  });

  const isDev =
    process.env.NODE_ENV !== 'production' && process.env.AGLIT_IS_PACKAGED !== '1';

  if (isDev) {
    const devURL =
      process.env.VITE_DEV_SERVER_URL ||
      `http://localhost:${process.env.VITE_DESKTOP_APP_PORT || '5174'}`;
    void interactiveLearningWindow.loadURL(`${devURL}/interactive-learning.html`);
  } else {
    const htmlPath = path.join(__dirname, '..', 'interactive-learning.html');
    void interactiveLearningWindow.loadFile(htmlPath);
  }

  interactiveLearningWindow.on('closed', () => {
    interactiveLearningWindow = null;
  });
}

function closeInteractiveLearningWindow(): void {
  if (interactiveLearningWindow && !interactiveLearningWindow.isDestroyed()) {
    interactiveLearningWindow.close();
  }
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
  };

  const map = new Map<string, LearningAnnotation>();
  for (const line of lines.slice(1)) {
    const fields = parseCsvLine(line);
    const audioPath = fields[idx.audioPath];
    const timestamp = Number(fields[idx.timestamp] || 0);
    if (!audioPath) continue;
    map.set(audioPath, {
      timestamp: Number.isFinite(timestamp) ? timestamp : 0,
      audioPath,
      transcript: idx.transcript >= 0 ? fields[idx.transcript] || '' : '',
      tags: (fields[idx.tags] || '').split('|').map(t => t.trim()).filter(Boolean),
      expectedText: fields[idx.expectedText] || '',
      notes: fields[idx.notes] || '',
      updatedAt: fields[idx.updatedAt] || '',
    });
  }
  return map;
}

function appendAnnotation(annotation: LearningAnnotation): void {
  const annotationsPath = getAnnotationsPath();
  fs.mkdirSync(path.dirname(annotationsPath), { recursive: true });
  const exists = fs.existsSync(annotationsPath);
  if (!exists) {
    fs.writeFileSync(annotationsPath, CSV_HEADERS.map(escapeCsv).join(',') + '\n', 'utf8');
  }
  const row = [
    String(annotation.timestamp),
    annotation.audioPath ?? '',
    annotation.transcript ?? '',
    annotation.tags.join('|'),
    annotation.expectedText ?? '',
    annotation.notes ?? '',
    annotation.updatedAt ?? '',
  ];
  fs.appendFileSync(annotationsPath, row.map(escapeCsv).join(',') + '\n', 'utf8');
}

function getVoiceDebugDir(): string {
  const baseDir = isDevMode() ? '.aglit-ai-dev' : '.aglit-ai';
  return path.join(os.homedir(), baseDir, 'logs', 'voice-debug');
}

function getAnnotationsPath(): string {
  const baseDir = isDevMode() ? '.aglit-ai-dev' : '.aglit-ai';
  return path.join(os.homedir(), baseDir, 'logs', 'voice-learning', 'annotations.csv');
}

function listLearningFrames(windowSeconds: number): LearningFrame[] {
  const framesPath = getFramesPath();
  if (!fs.existsSync(framesPath)) return [];
  const raw = fs.readFileSync(framesPath, 'utf8');
  const cutoff = Date.now() - windowSeconds * 1000;
  const frames: LearningFrame[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (typeof parsed.timestamp !== 'number') continue;
      if (parsed.timestamp < cutoff) continue;
      if (typeof parsed.audioPath !== 'string') continue;
      frames.push({
        timestamp: parsed.timestamp,
        transcript: typeof parsed.transcript === 'string' ? parsed.transcript : '',
        audioPath: parsed.audioPath,
        source: typeof parsed.source === 'string' ? parsed.source : undefined,
      });
    } catch {
      // Ignore malformed entries
    }
  }
  return frames.sort((a, b) => b.timestamp - a.timestamp).slice(0, DEFAULT_LIMIT);
}

function getFramesPath(): string {
  const baseDir = isDevMode() ? '.aglit-ai-dev' : '.aglit-ai';
  return path.join(os.homedir(), baseDir, 'logs', 'voice-learning', 'frames.jsonl');
}

function isDevMode(): boolean {
  return process.env.NODE_ENV !== 'production' && process.env.AGLIT_IS_PACKAGED !== '1';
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
