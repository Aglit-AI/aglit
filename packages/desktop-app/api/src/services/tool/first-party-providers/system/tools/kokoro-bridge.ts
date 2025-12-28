import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PathManager } from '../../../../../utils/path-manager';

function getVenvDir(): string {
  return path.join(PathManager.getUserDataPath(), 'python-venvs', 'kokoro-tts');
}
function getVenvPython(): string {
  return path.join(getVenvDir(), 'bin', 'python3');
}
function getModelDir(): string {
  return path.join(getVenvDir(), 'models');
}

// Kokoro voices: https://huggingface.co/hexgrad/Kokoro-82M
export const AVAILABLE_VOICES: Record<string, string> = {
  // American English
  'en-US-female': 'af_nicole',
  'en-US-male': 'am_adam',
  // British English
  'en-GB-female': 'bf_emma',
  'en-GB-male': 'bm_george',
  // Default
  default: 'af_nicole',
};

const DEFAULT_VOICE = 'af_nicole:0.8+am_adam:0.2'; // Blended voice: less airy
const DEFAULT_SPEED = 1.2;

// Language-specific voice mappings
// Note: Chinese uses 'cmn' (Mandarin) for espeak-ng, Japanese uses 'ja'
// Blended voices reduce breathiness and add depth (format: "voice1:weight1+voice2:weight2")
const LANGUAGE_VOICES: Record<string, { voice: string; lang: string }> = {
  // English variants
  en: { voice: 'af_nicole:0.8+am_adam:0.2', lang: 'en-us' },
  'en-us': { voice: 'af_nicole:0.8+am_adam:0.2', lang: 'en-us' },
  'en-gb': { voice: 'bf_emma:0.8+bm_george:0.2', lang: 'en-gb' },
  // Asian languages
  zh: { voice: 'zf_xiaoni:0.8+zm_yunxi:0.2', lang: 'cmn' },
  ja: { voice: 'jf_alpha:0.8+jm_kumo:0.2', lang: 'ja' },
  ko: { voice: 'hf_alpha:0.8+hm_omega:0.2', lang: 'ko' },
  hi: { voice: 'hf_alpha:0.8+hm_omega:0.2', lang: 'hi' }, // Hindi
  yue: { voice: 'zf_xiaoni:0.8+zm_yunxi:0.2', lang: 'yue' }, // Cantonese
  // European languages
  es: { voice: 'ef_dora:0.8+em_alex:0.2', lang: 'es' },
  fr: { voice: 'ff_siwis', lang: 'fr-fr' }, // Only female voice available
  de: { voice: 'af_nicole:0.8+am_adam:0.2', lang: 'de' }, // Uses English voice
  it: { voice: 'if_sara:0.8+im_nicola:0.2', lang: 'it' },
  pt: { voice: 'pf_dora:0.8+pm_alex:0.2', lang: 'pt-br' },
  ru: { voice: 'af_nicole:0.8+am_adam:0.2', lang: 'ru' }, // Uses English voice
  pl: { voice: 'af_nicole:0.8+am_adam:0.2', lang: 'pl' }, // Uses English voice
  nl: { voice: 'af_nicole:0.8+am_adam:0.2', lang: 'nl' }, // Uses English voice
};

export const SUPPORTED_LANGUAGES = Object.keys(LANGUAGE_VOICES);

export function getVoiceForLanguage(langCode: string): { voice: string; lang: string } {
  const normalized = langCode.toLowerCase().split('-')[0]; // 'en-US' -> 'en'
  return LANGUAGE_VOICES[normalized] || LANGUAGE_VOICES['en'];
}

/**
 * Preprocess text to sound more natural when spoken
 */
function preprocessText(text: string): string {
  let processed = text;

  // Expand only non-technical abbreviations to sound natural
  const abbreviations: Record<string, string> = {
    'e.g.': 'for example',
    'i.e.': 'that is',
    'etc.': 'et cetera',
    'vs.': 'versus',
    'Dr.': 'Doctor',
    'Mr.': 'Mister',
    'Mrs.': 'Misses',
    'Ms.': 'Mizz',
    'Jr.': 'Junior',
    'Sr.': 'Senior',
    OK: 'okay',
    ok: 'okay',
  };

  for (const [abbr, expansion] of Object.entries(abbreviations)) {
    processed = processed.replace(new RegExp(`\\b${abbr.replace('.', '\\.')}\\b`, 'g'), expansion);
  }

  // Handle numbers with commas (e.g., 1,000 -> one thousand)
  processed = processed.replace(/(\d),(\d)/g, '$1$2');

  return processed;
}

let setupPromise: Promise<void> | null = null;
let pythonEnsurePromise: Promise<boolean> | null = null;
let backgroundWarmupScheduled = false;

interface PythonCommand {
  executable: string;
  prefixArgs: string[];
}

function resolvePythonInstallerPath(): string | null {
  const candidates: string[] = [];

  try {
    const appPath = PathManager.getAppInstallationPath();
    candidates.push(path.join(appPath, 'scripts/install-python.js'));
    candidates.push(path.join(appPath, '../scripts/install-python.js'));
  } catch (error) {
    // ignore
  }

  candidates.push(path.resolve(__dirname, '../../../../../../../../scripts/install-python.js'));
  candidates.push(path.join(process.cwd(), 'scripts/install-python.js'));

  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate)) {
        return candidate;
      }
    } catch (error) {
      // ignore and try next
    }
  }

  return null;
}

async function ensurePythonAvailable(): Promise<boolean> {
  if (pythonEnsurePromise) {
    return pythonEnsurePromise;
  }

  pythonEnsurePromise = (async () => {
    try {
      const installerPath = resolvePythonInstallerPath();
      if (!installerPath) {
        console.warn(
          '⚠️ [KokoroBridge] Python installer script not found; continuing without auto-install.'
        );
        return false;
      }

      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const installerModule = require(installerPath) as {
        ensurePython?: (options?: Record<string, unknown>) => Promise<boolean>;
      };
      if (typeof installerModule.ensurePython !== 'function') {
        console.warn('⚠️ [KokoroBridge] Python installer module missing ensurePython export.');
        return false;
      }

      const success = await installerModule.ensurePython({ logPrefix: '[PythonInstaller:Kokoro]' });
      if (!success) {
        console.warn(
          '⚠️ [KokoroBridge] Python installer reported failure; Python may still be unavailable.'
        );
      }
      return success;
    } catch (error) {
      console.warn(
        '⚠️ [KokoroBridge] Failed to ensure Python dependency:',
        error instanceof Error ? error.message : error
      );
      return false;
    }
  })();

  try {
    return await pythonEnsurePromise;
  } finally {
    pythonEnsurePromise = null;
  }
}

async function findPythonCommand(): Promise<PythonCommand | null> {
  const candidates: PythonCommand[] = [];

  if (process.env.PYTHON3) {
    candidates.push({ executable: process.env.PYTHON3, prefixArgs: [] });
  }

  candidates.push({ executable: 'python3', prefixArgs: [] });
  candidates.push({ executable: 'python', prefixArgs: [] });

  if (process.platform === 'win32') {
    candidates.push({ executable: 'py', prefixArgs: ['-3'] });
  }

  const seen = new Set<string>();

  for (const candidate of candidates) {
    if (seen.has(`${candidate.executable} ${candidate.prefixArgs.join(' ')}`)) {
      continue;
    }
    seen.add(`${candidate.executable} ${candidate.prefixArgs.join(' ')}`);

    const result = await runCommand(
      candidate.executable,
      [...candidate.prefixArgs, '--version'],
      15000
    );
    if (result.success) {
      return candidate;
    }
  }

  return null;
}

async function ensureKokoroEnvironment(): Promise<void> {
  // Return existing setup promise if already in progress
  if (setupPromise) {
    return setupPromise;
  }

  // Check if environment already exists and is ready
  if (fs.existsSync(getVenvPython())) {
    const checkResult = await runCommand(getVenvPython(), ['-c', 'import kokoro_onnx']);
    if (checkResult.success) {
      return; // Environment is ready
    }
  }

  // Create the setup promise
  setupPromise = (async () => {
    try {
      console.log('🔧 Setting up Kokoro TTS environment...');

      let pythonCommand = await findPythonCommand();
      if (!pythonCommand) {
        await ensurePythonAvailable();
        pythonCommand = await findPythonCommand();
      }

      if (!pythonCommand) {
        throw new Error(
          'Python not found. Please install Python 3.8+ or enable automatic installation.'
        );
      }

      // Create venv directory
      fs.mkdirSync(getVenvDir(), { recursive: true });

      // Create virtual environment
      console.log('📦 Creating virtual environment...');
      const venvResult = await runCommand(
        pythonCommand.executable,
        [...pythonCommand.prefixArgs, '-m', 'venv', getVenvDir()],
        120000
      );
      if (!venvResult.success) {
        throw new Error(`Failed to create virtual environment: ${venvResult.stderr}`);
      }

      // Install kokoro-onnx, soundfile, and espeakng-loader (for multilingual support)
      console.log('📥 Installing kokoro-onnx (this may take a minute)...');
      const installResult = await runCommand(
        getVenvPython(),
        ['-m', 'pip', 'install', '--quiet', 'kokoro-onnx', 'soundfile', 'espeakng-loader'],
        180000
      );

      if (!installResult.success) {
        throw new Error(`Failed to install kokoro-onnx: ${installResult.stderr}`);
      }

      // Verify installation
      const verifyResult = await runCommand(getVenvPython(), ['-c', 'import kokoro_onnx']);
      if (!verifyResult.success) {
        throw new Error(`Failed to verify kokoro installation: ${verifyResult.stderr}`);
      }

      // Download Kokoro model files
      await downloadKokoroModels();

      // Install espeak-ng for multilingual support
      await ensureEspeakNg();

      console.log('✅ Kokoro TTS environment ready');
    } catch (error) {
      setupPromise = null; // Reset so it can be retried
      throw error;
    }
  })();

  return setupPromise;
}

async function downloadKokoroModels(): Promise<void> {
  fs.mkdirSync(getModelDir(), { recursive: true });

  const modelPath = path.join(getModelDir(), 'kokoro-v1.0.onnx');
  const voicesPath = path.join(getModelDir(), 'voices-v1.0.bin');

  // Download model if not present
  if (!fs.existsSync(modelPath)) {
    console.log('📥 Downloading Kokoro model (kokoro-v1.0.onnx)...');
    const modelUrl =
      'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx';
    const downloadResult = await runCommand('curl', ['-L', '-o', modelPath, modelUrl], 300000);
    if (!downloadResult.success) {
      throw new Error(`Failed to download Kokoro model: ${downloadResult.stderr}`);
    }
  }

  // Download voices if not present
  if (!fs.existsSync(voicesPath)) {
    console.log('📥 Downloading Kokoro voices (voices-v1.0.bin)...');
    const voicesUrl =
      'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin';
    const downloadResult = await runCommand('curl', ['-L', '-o', voicesPath, voicesUrl], 300000);
    if (!downloadResult.success) {
      throw new Error(`Failed to download Kokoro voices: ${downloadResult.stderr}`);
    }
  }
}

let espeakNgAvailable: boolean | null = null;

async function ensureEspeakNg(): Promise<void> {
  // Check if espeakng-loader is available in the venv (bundled espeak-ng)
  const loaderCheck = await runCommand(
    getVenvPython(),
    ['-c', 'import espeakng_loader; print(espeakng_loader.get_library_path())'],
    10000
  );
  espeakNgAvailable = loaderCheck.success;

  if (espeakNgAvailable) {
    console.log('✅ espeakng-loader available for multilingual TTS');
  } else {
    console.warn(
      '⚠️ espeakng-loader not available. Multilingual TTS (Chinese/Japanese/Korean) may not work.'
    );
    console.warn('   English and European languages will still work.');
  }
}

export function isLanguageSupported(langCode: string): boolean {
  const normalized = langCode.toLowerCase().split('-')[0];

  // All languages are supported when espeakng-loader is available (bundled espeak-ng)
  // Languages that require espeak-ng for phonemization
  const requiresEspeakNg = ['zh', 'ja', 'ko'];

  if (requiresEspeakNg.includes(normalized)) {
    return espeakNgAvailable === true;
  }

  // English and European languages work with default espeak
  return true;
}

interface RunCommandResult {
  success: boolean;
  stdout: string;
  stderr: string;
}

function runCommand(command: string, args: string[], timeoutMs = 30000): Promise<RunCommandResult> {
  return new Promise(resolve => {
    const proc = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', chunk => {
      stdout += chunk.toString();
    });

    proc.stderr.on('data', chunk => {
      stderr += chunk.toString();
    });

    const timeout = setTimeout(() => {
      proc.kill();
      resolve({ success: false, stdout, stderr: 'Command timed out' });
    }, timeoutMs);

    proc.on('close', code => {
      clearTimeout(timeout);
      resolve({
        success: code === 0,
        stdout,
        stderr,
      });
    });

    proc.on('error', error => {
      clearTimeout(timeout);
      resolve({
        success: false,
        stdout,
        stderr: error.message,
      });
    });
  });
}

export interface SpeakOptions {
  text: string;
  outputPath?: string;
  voice?: string;
  speed?: number;
  lang?: string;
}

export function getVoiceKey(language?: string, gender?: string, accent?: string): string {
  // Default values
  const lang = language || 'en';
  const genderVal = gender || 'female';
  const accentVal = accent || (lang === 'en' ? 'US' : 'GB');

  // Build voice key: lang-accent-gender
  const key = `${lang}-${accentVal}-${genderVal}`;

  // Return the voice name if key exists, otherwise default
  return AVAILABLE_VOICES[key] || DEFAULT_VOICE;
}

export async function speak(
  options: SpeakOptions
): Promise<{ outputPath: string; error?: string }> {
  try {
    await ensureKokoroEnvironment();

    const { text: rawText, speed = DEFAULT_SPEED, lang = 'en-us' } = options;
    const text = preprocessText(rawText);
    const voice = options.voice || DEFAULT_VOICE;

    const modelPath = path.join(getModelDir(), 'kokoro-v1.0.onnx');
    const voicesPath = path.join(getModelDir(), 'voices-v1.0.bin');

    if (!fs.existsSync(modelPath) || !fs.existsSync(voicesPath)) {
      return { outputPath: '', error: 'Kokoro model files not found' };
    }

    // Generate output path
    const outputPath = options.outputPath || path.join(os.tmpdir(), `kokoro-${Date.now()}.wav`);

    // Create Python script to generate speech
    const pythonScript = `
import sys
import os
sys.path.insert(0, '${getVenvDir()}/lib/python3.11/site-packages')
sys.path.insert(0, '${getVenvDir()}/lib/python3.12/site-packages')
sys.path.insert(0, '${getVenvDir()}/lib/python3.13/site-packages')

# Set up espeakng-loader environment BEFORE importing kokoro (for multilingual support)
try:
    import espeakng_loader
    os.environ['PHONEMIZER_ESPEAK_LIBRARY'] = espeakng_loader.get_library_path()
    os.environ['PHONEMIZER_ESPEAK_DATA_PATH'] = espeakng_loader.get_data_path()
except ImportError:
    pass  # espeakng-loader not available, will use system espeak-ng if present

from kokoro_onnx import Kokoro
import soundfile as sf

kokoro = Kokoro('${modelPath}', '${voicesPath}')

# Handle blended voices (format: "voice1:weight1+voice2:weight2")
voice_spec = '${voice}'
if '+' in voice_spec:
    # Parse blended voice
    parts = voice_spec.split('+')
    blended = None
    for part in parts:
        name, weight = part.split(':')
        emb = kokoro.get_voice_style(name.strip())
        if blended is None:
            blended = emb * float(weight)
        else:
            blended = blended + emb * float(weight)
    voice = blended
else:
    voice = voice_spec

samples, sr = kokoro.create('''${text.replace(/'/g, "\\'")}''', voice=voice, speed=${speed}, lang='${lang}')
sf.write('${outputPath}', samples, sr)
print('OK')
`;

    const proc = spawn(getVenvPython(), ['-c', pythonScript], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });

    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', chunk => {
      stdout += chunk.toString();
    });
    proc.stderr.on('data', chunk => {
      stderr += chunk.toString();
    });

    return new Promise(resolve => {
      const timeout = setTimeout(() => {
        proc.kill();
        resolve({ outputPath: '', error: 'Kokoro TTS timed out' });
      }, 60000);

      proc.on('close', code => {
        clearTimeout(timeout);
        if (code !== 0) {
          resolve({
            outputPath: '',
            error: `Kokoro failed: ${stderr || `exit code ${code}`}`,
          });
          return;
        }

        if (!fs.existsSync(outputPath)) {
          resolve({
            outputPath: '',
            error: 'Output file was not created',
          });
          return;
        }

        resolve({ outputPath });
      });

      proc.on('error', error => {
        clearTimeout(timeout);
        resolve({
          outputPath: '',
          error: `Failed to run Kokoro: ${error.message}`,
        });
      });
    });
  } catch (error: any) {
    return {
      outputPath: '',
      error: `Setup failed: ${error.message}`,
    };
  }
}

export async function speakAndPlay(options: SpeakOptions): Promise<{ error?: string }> {
  const result = await speak(options);

  if (result.error) {
    return { error: result.error };
  }

  // Play using afplay (macOS) or other system player
  const playResult = await runCommand('afplay', [result.outputPath], 60000);

  // Clean up temp file
  try {
    fs.unlinkSync(result.outputPath);
  } catch (err) {
    console.warn('Failed to clean up temp audio file:', err);
  }

  if (!playResult.success) {
    return { error: `Failed to play audio: ${playResult.stderr}` };
  }

  return {};
}

export async function playAudioFile(filePath: string): Promise<{ error?: string }> {
  const playResult = await runCommand('afplay', [filePath], 60000);
  if (!playResult.success) {
    return { error: `Failed to play audio: ${playResult.stderr}` };
  }
  return {};
}

export function warmupKokoroEnvironment(): void {
  if (backgroundWarmupScheduled) {
    return;
  }

  backgroundWarmupScheduled = true;

  const kickOff = async () => {
    try {
      await ensureKokoroEnvironment();
    } catch (error) {
      backgroundWarmupScheduled = false;
      const message =
        error instanceof Error
          ? error.message
          : typeof error === 'string'
            ? error
            : 'Unknown error';
      console.warn(`⚠️ [KokoroBridge] Background warmup failed: ${message}`);
    }
  };

  setTimeout(() => {
    void kickOff();
  }, 0);
}
