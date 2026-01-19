import { spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { resolveEventkitScriptPath } from '../eventkit-script';
import { PathManager } from '../../../../../../../utils/path-manager';
import { getPythonEnv } from '../../../../../../../utils/python-env';

const SCRIPT_PATH = resolveEventkitScriptPath();
function getVenvDir(): string {
  return path.join(PathManager.getPythonVenvsPath(), 'eventkit');
}
function getVenvPython(): string {
  return path.join(getVenvDir(), 'bin', 'python3');
}

let setupPromise: Promise<void> | null = null;

async function ensurePythonEnvironment(): Promise<void> {
  // Return existing setup promise if already in progress
  if (setupPromise) {
    return setupPromise;
  }

  // Check if environment already exists and is ready
  if (fs.existsSync(getVenvPython())) {
    const checkResult = spawnSync(getVenvPython(), ['-c', 'import objc'], {
      encoding: 'utf8',
      timeout: 5000,
      env: getPythonEnv(),
    });

    if (checkResult.status === 0) {
      return; // Environment is ready
    }
  }

  // Create the setup promise
  setupPromise = (async () => {
    try {
      console.log('🔧 Setting up Python environment for EventKit...');

      // Find system Python
      const systemPython = process.env.PYTHON3 || 'python3';

      // Verify Python is available
      const pythonCheck = spawnSync(systemPython, ['--version'], { encoding: 'utf8' });
      if (pythonCheck.status !== 0) {
        throw new Error(`Python not found. Please install Python 3.8+ (tried: ${systemPython})`);
      }

      // Create venv directory
      fs.mkdirSync(getVenvDir(), { recursive: true });

      // Create virtual environment
      console.log('📦 Creating virtual environment...');
      const venvResult = spawnSync(systemPython, ['-m', 'venv', getVenvDir()], {
        encoding: 'utf8',
        timeout: 30000,
      });

      if (venvResult.status !== 0) {
        throw new Error(`Failed to create virtual environment: ${venvResult.stderr}`);
      }

      // Install pyobjc
      console.log('📥 Installing pyobjc (this may take a minute)...');
      const installResult = spawnSync(
        getVenvPython(),
        [
          '-m',
          'pip',
          'install',
          '--quiet',
          'pyobjc-framework-EventKit',
          'pyobjc-framework-Contacts',
        ],
        {
          encoding: 'utf8',
          timeout: 120000, // 2 minutes for installation
          env: getPythonEnv(),
        }
      );

      if (installResult.status !== 0) {
        throw new Error(`Failed to install pyobjc: ${installResult.stderr}`);
      }

      // Verify installation
      const verifyResult = spawnSync(
        getVenvPython(),
        ['-c', 'import objc; from EventKit import EKEventStore'],
        {
          encoding: 'utf8',
          timeout: 5000,
          env: getPythonEnv(),
        }
      );

      if (verifyResult.status !== 0) {
        throw new Error(`Failed to verify pyobjc installation: ${verifyResult.stderr}`);
      }

      console.log('✅ Python environment ready');
    } catch (error) {
      setupPromise = null; // Reset so it can be retried
      throw error;
    }
  })();

  return setupPromise;
}

interface EventKitInvocationOptions {
  args: string[];
  cwd?: string;
}

interface EventKitInvocationResult<T> {
  data?: T;
  error?: string;
}

async function runPythonScript<T>(
  options: EventKitInvocationOptions
): Promise<EventKitInvocationResult<T>> {
  // Ensure Python environment is set up before running
  try {
    await ensurePythonEnvironment();
  } catch (error: any) {
    return { error: `Failed to set up Python environment: ${error.message}` };
  }

  return new Promise(resolve => {
    if (!fsExists(SCRIPT_PATH)) {
      resolve({ error: `EventKit helper script not found at ${SCRIPT_PATH}` });
      return;
    }

    const python = spawn(getVenvPython(), [SCRIPT_PATH, ...options.args], {
      cwd: options.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: getPythonEnv(),
    });

    let stdout = '';
    let stderr = '';

    python.stdout.setEncoding('utf8');
    python.stdout.on('data', chunk => {
      stdout += chunk;
    });

    python.stderr.setEncoding('utf8');
    python.stderr.on('data', chunk => {
      stderr += chunk;
    });

    python.on('close', code => {
      if (stderr.trim().length > 0) {
        console.warn('⚠️ [EventKitBridge] Python stderr:', stderr.trim());
      }

      if (code !== 0 && code !== null) {
        console.warn(`⚠️ [EventKitBridge] Python exited with code ${code}`);
        const message = stderr.trim() || `Python exited with code ${code}`;
        resolve({ error: message });
        return;
      }

      const trimmed = stdout.trim();
      if (!trimmed) {
        resolve({ error: 'Python helper returned no data' });
        return;
      }

      try {
        const parsed = JSON.parse(trimmed) as T;
        if ((parsed as any)?.error) {
          const errorMessage = String((parsed as any).error);
          console.warn('⚠️ [EventKitBridge] Python error:', errorMessage);
          resolve({ error: errorMessage });
          return;
        }
        resolve({ data: parsed });
      } catch (error) {
        console.error('❌ [EventKitBridge] Failed to parse Python output:', error);
        resolve({ error: 'Failed to parse EventKit helper output' });
      }
    });

    python.on('error', error => {
      console.error('❌ [EventKitBridge] Failed to start Python process:', error);
      resolve({ error: String(error) });
    });
  });
}

function fsExists(targetPath: string): boolean {
  try {
    return fs.existsSync(targetPath);
  } catch {
    return false;
  }
}

export interface EventKitExportedCalendar {
  name: string;
  path: string;
  event_count: number;
  source?: string;
}

export interface EventKitExportResult {
  exported: EventKitExportedCalendar[];
  missing: string[];
}

export async function runEventKitExport(
  outputDir: string,
  calendars?: string[]
): Promise<EventKitInvocationResult<EventKitExportResult>> {
  const args = ['export', '--output-dir', outputDir];
  if (calendars && calendars.length > 0) {
    calendars.forEach(cal => {
      args.push('--calendar', cal);
    });
  }

  return runPythonScript<EventKitExportResult>({ args });
}

export interface EventKitEventRecord {
  title: string;
  calendar: string;
  start: string;
  end: string;
  location: string;
  notes: string;
  url: string;
  allDay: boolean;
  timezone?: string | null;
}

export interface EventKitListResult {
  events: EventKitEventRecord[];
  missing: string[];
}

export async function runEventKitListEvents(options: {
  startIso: string;
  endIso: string;
  calendars?: string[];
  limit?: number;
}): Promise<EventKitInvocationResult<EventKitListResult>> {
  const args = ['list', '--start', options.startIso, '--end', options.endIso];

  if (options.calendars && options.calendars.length > 0) {
    options.calendars.forEach(cal => {
      args.push('--calendar', cal);
    });
  }

  if (typeof options.limit === 'number' && options.limit > 0) {
    args.push('--limit', String(options.limit));
  }

  return runPythonScript<EventKitListResult>({ args });
}

export interface EventKitCreateOptions {
  title: string;
  startIso: string;
  endIso: string;
  calendar?: string;
  allDay?: boolean;
  location?: string;
  notes?: string;
  alarmMinutes?: number;
}

export interface EventKitCreateResult {
  event: EventKitEventRecord;
  calendar_used: string;
}

export async function runEventKitCreate(
  options: EventKitCreateOptions
): Promise<EventKitInvocationResult<EventKitCreateResult>> {
  const args = [
    'create',
    '--title',
    options.title,
    '--start',
    options.startIso,
    '--end',
    options.endIso,
  ];

  if (options.calendar) {
    args.push('--calendar', options.calendar);
  }

  if (options.allDay) {
    args.push('--all-day');
  }

  if (options.location) {
    args.push('--location', options.location);
  }

  if (options.notes) {
    args.push('--notes', options.notes);
  }

  if (typeof options.alarmMinutes === 'number' && options.alarmMinutes > 0) {
    args.push('--alarm-minutes', String(options.alarmMinutes));
  }

  return runPythonScript<EventKitCreateResult>({ args });
}

export interface EventKitReminderRecord {
  title: string;
  list: string;
  notes: string;
  priority: number;
  completed: boolean;
  reminder_id: string;
  due_date?: string;
}

export interface EventKitCreateReminderOptions {
  title: string;
  listName?: string;
  dueDate?: string; // ISO format
  notes?: string;
  priority?: 0 | 1 | 5 | 9; // 0=None, 1=High, 5=Medium, 9=Low
  alarmMinutes?: number;
}

export interface EventKitCreateReminderResult {
  reminder: EventKitReminderRecord;
  list_used: string;
}

export async function runEventKitCreateReminder(
  options: EventKitCreateReminderOptions
): Promise<EventKitInvocationResult<EventKitCreateReminderResult>> {
  const args = ['create-reminder', '--title', options.title];

  if (options.listName) {
    args.push('--list', options.listName);
  }

  if (options.dueDate) {
    args.push('--due-date', options.dueDate);
  }

  if (options.notes) {
    args.push('--notes', options.notes);
  }

  if (typeof options.priority === 'number') {
    args.push('--priority', String(options.priority));
  }

  if (typeof options.alarmMinutes === 'number' && options.alarmMinutes > 0) {
    args.push('--alarm-minutes', String(options.alarmMinutes));
  }

  return runPythonScript<EventKitCreateReminderResult>({ args });
}
