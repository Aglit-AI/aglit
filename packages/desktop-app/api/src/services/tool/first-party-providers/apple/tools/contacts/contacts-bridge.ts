import { spawn } from 'child_process';
import * as os from 'os';
import * as path from 'path';

const VENV_DIR = path.join(os.homedir(), '.aglit-ai', 'python-venvs', 'eventkit');
const VENV_PYTHON = path.join(VENV_DIR, 'bin', 'python3');
const SCRIPT_PATH = resolveScriptPath();

function resolveScriptPath(): string {
  const candidates = [
    path.resolve(__dirname, '../../../../../scripts/eventkit_calendar.py'),
    path.resolve(__dirname, '../../../../../../scripts/eventkit_calendar.py'),
    path.resolve(process.cwd(), 'packages/desktop-app/api/scripts/eventkit_calendar.py'),
    path.resolve(process.cwd(), 'scripts/eventkit_calendar.py'),
  ];

  const fs = require('fs');
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return candidates[0];
}

interface RunCommandResult<T> {
  data?: T;
  error?: string;
}

async function runPythonScript<T>(args: string[]): Promise<RunCommandResult<T>> {
  return new Promise((resolve) => {
    const python = spawn(VENV_PYTHON, [SCRIPT_PATH, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });

    let stdout = '';
    let stderr = '';

    python.stdout.setEncoding('utf8');
    python.stdout.on('data', (chunk) => {
      stdout += chunk;
    });

    python.stderr.setEncoding('utf8');
    python.stderr.on('data', (chunk) => {
      stderr += chunk;
    });

    python.on('close', (code) => {
      if (stderr.trim().length > 0) {
        console.warn('⚠️ [ContactsBridge] Python stderr:', stderr.trim());
      }

      if (code !== 0 && code !== null) {
        console.warn(`⚠️ [ContactsBridge] Python exited with code ${code}`);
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
          console.warn('⚠️ [ContactsBridge] Python error:', errorMessage);
          resolve({ error: errorMessage });
          return;
        }
        resolve({ data: parsed });
      } catch (error) {
        console.error('❌ [ContactsBridge] Failed to parse Python output:', error);
        resolve({ error: 'Failed to parse Contacts helper output' });
      }
    });

    python.on('error', (error) => {
      console.error('❌ [ContactsBridge] Failed to start Python process:', error);
      resolve({ error: String(error) });
    });
  });
}

export interface ContactPhoneNumber {
  label: string;
  number: string;
}

export interface ContactEmailAddress {
  label: string;
  address: string;
}

export interface ContactPostalAddress {
  label: string;
  street: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
}

export interface ContactRecord {
  identifier: string;
  givenName: string;
  familyName: string;
  organizationName: string;
  jobTitle: string;
  phoneNumbers: ContactPhoneNumber[];
  emailAddresses: ContactEmailAddress[];
  postalAddresses: ContactPostalAddress[];
  note: string;
}

export interface ContactsSearchResult {
  contacts: ContactRecord[];
  count: number;
}

export async function searchContacts(options: {
  query?: string;
  limit?: number;
}): Promise<RunCommandResult<ContactsSearchResult>> {
  const args = ['contacts'];

  if (options.query) {
    args.push('--query', options.query);
  }

  if (typeof options.limit === 'number' && options.limit > 0) {
    args.push('--limit', String(options.limit));
  }

  return runPythonScript<ContactsSearchResult>(args);
}

export async function getMeContact(): Promise<RunCommandResult<ContactRecord | null>> {
  const response = await runPythonScript<ContactsSearchResult & { is_me?: boolean }>(['contacts', '--me']);
  if (response.error) {
    return { error: response.error };
  }

  const contact = response.data?.contacts?.[0] ?? null;
  return { data: contact };
}
