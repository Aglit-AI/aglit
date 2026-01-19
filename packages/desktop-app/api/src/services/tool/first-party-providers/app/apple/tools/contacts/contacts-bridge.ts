import { spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { resolveEventkitScriptPath } from '../eventkit-script';
import { PathManager } from '../../../../../../../utils/path-manager';
import { getPythonEnv } from '../../../../../../../utils/python-env';

function getVenvDir(): string {
  return path.join(PathManager.getPythonVenvsPath(), 'eventkit');
}
function getVenvPython(): string {
  return path.join(getVenvDir(), 'bin', 'python3');
}
const SCRIPT_PATH = resolveEventkitScriptPath();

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
      console.log('🔧 Setting up Python environment for Contacts...');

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
        ['-c', 'import objc; from Contacts import CNContactStore'],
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

interface RunCommandResult<T> {
  data?: T;
  error?: string;
}

async function runPythonScript<T>(args: string[]): Promise<RunCommandResult<T>> {
  // Ensure Python environment is set up before running
  try {
    await ensurePythonEnvironment();
  } catch (error: any) {
    return { error: `Failed to set up Python environment: ${error.message}` };
  }

  return new Promise(resolve => {
    const python = spawn(getVenvPython(), [SCRIPT_PATH, ...args], {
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

    python.on('error', error => {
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
  const response = await runPythonScript<ContactsSearchResult & { is_me?: boolean }>([
    'contacts',
    '--me',
  ]);
  if (response.error) {
    return { error: response.error };
  }

  const contact = response.data?.contacts?.[0] ?? null;
  return { data: contact };
}
