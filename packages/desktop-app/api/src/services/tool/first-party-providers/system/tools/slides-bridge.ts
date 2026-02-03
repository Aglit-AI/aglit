import { spawn, ChildProcess, execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';
import { randomUUID } from 'crypto';
import { PathManager } from '../../../../../utils/path-manager';
import { getPythonEnv } from '../../../../../utils/python-env';
import { withWindowsHideSpawn } from '../../../../../utils/subprocess';

// ============================================================================
// Configuration
// ============================================================================

function getVenvDir(): string {
  return path.join(PathManager.getPythonVenvsPath(), 'slides');
}

function getVenvPython(): string {
  return path.join(getVenvDir(), 'bin', 'python3');
}

function resolveSlidesServerPath(): string {
  const dir = __dirname;
  const candidates: string[] = [];

  // Development paths
  const cwd = process.cwd();
  if (cwd.endsWith('packages/desktop-app')) {
    candidates.push(path.resolve(cwd, 'api/scripts/slides_server.py'));
  } else {
    candidates.push(path.resolve(cwd, 'packages/desktop-app/api/scripts/slides_server.py'));
  }

  // Try PathManager.getAppInstallationPath() for packaged app
  try {
    const appPath = PathManager.getAppInstallationPath();
    candidates.push(path.join(appPath, 'api/scripts/slides_server.py'));
    candidates.push(path.join(appPath, 'scripts/slides_server.py'));
  } catch {
    // PathManager may not be available yet
  }

  // Runtime/dist paths (from __dirname)
  candidates.push(
    path.resolve(dir, '../../../../../../scripts/slides_server.py'),
    path.resolve(dir, '../../../../../../../scripts/slides_server.py'),
    path.resolve(dir, '../../../../../../../../scripts/slides_server.py')
  );

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return candidates[0];
}

// ============================================================================
// Types
// ============================================================================

export interface SlidesResult {
  success: boolean;
  data?: any;
  message?: string;
  error?: string;
}

interface SlidesRequest {
  id: string;
  cmd: string;
  [key: string]: any;
}

interface SlidesResponse {
  id: string;
  success: boolean;
  data?: any;
  message?: string;
  error?: string;
  ready?: boolean;
  fatal?: boolean;
}

// ============================================================================
// Persistent Slides Server
// ============================================================================

class SlidesServer {
  private process: ChildProcess | null = null;
  private rl: readline.Interface | null = null;
  private pendingRequests: Map<
    string,
    {
      resolve: (response: SlidesResponse) => void;
      timeout: NodeJS.Timeout;
    }
  > = new Map();
  private startPromise: Promise<void> | null = null;
  private isReady = false;
  private restartCount = 0;
  private maxRestarts = 3;

  async start(): Promise<void> {
    if (this.startPromise) {
      return this.startPromise;
    }

    this.startPromise = this._start();
    return this.startPromise;
  }

  private async _start(): Promise<void> {
    // Kill any orphaned slides_server.py processes
    try {
      execSync('pkill -f "slides_server.py" 2>/dev/null || true', { stdio: 'ignore' });
    } catch {
      // Ignore errors
    }

    // Ensure Python environment is ready
    await ensureSlidesEnvironment();

    const serverPath = resolveSlidesServerPath();
    if (!fs.existsSync(serverPath)) {
      throw new Error(`Slides server script not found at ${serverPath}`);
    }

    console.log('📊 [SlidesServer] Starting presentation server...');

    return new Promise((resolve, reject) => {
      this.process = spawn(
        getVenvPython(),
        [serverPath],
        withWindowsHideSpawn({
          stdio: ['pipe', 'pipe', 'pipe'],
          env: getPythonEnv(),
        })
      );

      this.rl = readline.createInterface({
        input: this.process.stdout!,
        crlfDelay: Infinity,
      });

      this.rl.on('line', line => {
        try {
          const response: SlidesResponse = JSON.parse(line);

          if (response.ready) {
            console.log('✅ [SlidesServer] Ready');
            this.isReady = true;
            this.restartCount = 0;
            resolve();
            return;
          }

          if (response.fatal) {
            console.error(`❌ [SlidesServer] Fatal error: ${response.error}`);
            this.cleanup();
            reject(new Error(response.error || 'Fatal server error'));
            return;
          }

          const pending = this.pendingRequests.get(response.id);
          if (pending) {
            clearTimeout(pending.timeout);
            this.pendingRequests.delete(response.id);
            pending.resolve(response);
          }
        } catch (e) {
          console.warn(`⚠️ [SlidesServer] Invalid response: ${line}`);
        }
      });

      this.process.stderr?.on('data', data => {
        const msg = data.toString().trim();
        if (msg) {
          console.log(`📊 [SlidesServer] ${msg}`);
        }
      });

      this.process.on('error', err => {
        console.error(`❌ [SlidesServer] Process error: ${err.message}`);
        this.cleanup();
        reject(err);
      });

      this.process.on('exit', (code, signal) => {
        console.log(`📊 [SlidesServer] Process exited (code=${code}, signal=${signal})`);
        this.cleanup();

        // Reject any pending requests
        for (const [id, pending] of this.pendingRequests) {
          clearTimeout(pending.timeout);
          pending.resolve({ id, success: false, error: 'Server process exited' });
        }
        this.pendingRequests.clear();

        // Try to restart if not shutting down
        if (this.restartCount < this.maxRestarts && !signal) {
          this.restartCount++;
          console.log(
            `📊 [SlidesServer] Attempting restart ${this.restartCount}/${this.maxRestarts}...`
          );
          this.startPromise = null;
          this.start().catch(console.error);
        }
      });

      // Timeout for initial startup
      setTimeout(() => {
        if (!this.isReady) {
          console.error('❌ [SlidesServer] Startup timeout');
          this.cleanup();
          reject(new Error('Server startup timeout'));
        }
      }, 60000);
    });
  }

  async sendRequest(request: { cmd: string; [key: string]: any }): Promise<SlidesResponse> {
    if (!this.isReady || !this.process) {
      await this.start();
    }

    const id = randomUUID();
    const fullRequest = { id, ...request };

    return new Promise(resolve => {
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(id);
        resolve({ id, success: false, error: 'Request timeout' });
      }, 30000);

      this.pendingRequests.set(id, { resolve, timeout });

      try {
        this.process!.stdin!.write(JSON.stringify(fullRequest) + '\n');
      } catch (e: any) {
        clearTimeout(timeout);
        this.pendingRequests.delete(id);
        resolve({ id, success: false, error: `Failed to send request: ${e.message}` });
      }
    });
  }

  async shutdown(): Promise<void> {
    if (!this.process) return;

    try {
      const id = randomUUID();
      this.process.stdin!.write(JSON.stringify({ id, cmd: 'shutdown' }) + '\n');
    } catch {
      // Ignore
    }

    this.cleanup();
  }

  private cleanup(): void {
    this.isReady = false;
    this.startPromise = null;

    if (this.rl) {
      this.rl.close();
      this.rl = null;
    }

    if (this.process) {
      try {
        this.process.kill();
      } catch {
        // Ignore
      }
      this.process = null;
    }
  }

  get ready(): boolean {
    return this.isReady;
  }
}

// Singleton instance
declare global {
  // eslint-disable-next-line no-var
  var __slidesServer: SlidesServer | undefined;
}

function getSlidesServer(): SlidesServer {
  if (!global.__slidesServer) {
    global.__slidesServer = new SlidesServer();
  }
  return global.__slidesServer;
}

// ============================================================================
// Environment Setup
// ============================================================================

let setupPromise: Promise<void> | null = null;
let environmentVerified = false;

interface RunCommandResult {
  success: boolean;
  stdout: string;
  stderr: string;
}

function runCommand(command: string, args: string[], timeoutMs = 30000): Promise<RunCommandResult> {
  return new Promise(resolve => {
    const proc = spawn(
      command,
      args,
      withWindowsHideSpawn({
        stdio: ['ignore', 'pipe', 'pipe'],
        env: getPythonEnv(),
      })
    );

    let stdout = '';
    let stderr = '';
    const stdoutStream = proc.stdout;
    const stderrStream = proc.stderr;
    if (!stdoutStream || !stderrStream) {
      resolve({ success: false, stdout, stderr: 'Process streams unavailable' });
      return;
    }

    stdoutStream.on('data', chunk => {
      stdout += chunk.toString();
    });

    stderrStream.on('data', chunk => {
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

async function findPythonCommand(): Promise<{ executable: string; prefixArgs: string[] } | null> {
  const candidates: { executable: string; prefixArgs: string[] }[] = [];

  if (process.env.PYTHON3) {
    candidates.push({ executable: process.env.PYTHON3, prefixArgs: [] });
  }

  // Prefer Python 3.11/3.12 for compatibility
  if (process.platform === 'darwin') {
    candidates.push(
      {
        executable: '/Library/Frameworks/Python.framework/Versions/3.11/bin/python3.11',
        prefixArgs: [],
      },
      {
        executable: '/Library/Frameworks/Python.framework/Versions/3.12/bin/python3.12',
        prefixArgs: [],
      },
      { executable: '/opt/homebrew/bin/python3.11', prefixArgs: [] },
      { executable: '/opt/homebrew/bin/python3.12', prefixArgs: [] },
      { executable: '/usr/local/bin/python3.11', prefixArgs: [] },
      { executable: '/usr/local/bin/python3.12', prefixArgs: [] }
    );
  }

  candidates.push(
    { executable: 'python3.11', prefixArgs: [] },
    { executable: 'python3.12', prefixArgs: [] },
    { executable: 'python3', prefixArgs: [] }
  );

  for (const candidate of candidates) {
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

async function checkSlidesEnvironment(): Promise<boolean> {
  if (!fs.existsSync(getVenvPython())) {
    return false;
  }

  const checkResult = await runCommand(getVenvPython(), ['-c', 'import pptx']);
  return checkResult.success;
}

export async function ensureSlidesEnvironment(): Promise<void> {
  if (environmentVerified) {
    return;
  }

  if (setupPromise) {
    return setupPromise;
  }

  const isReady = await checkSlidesEnvironment();
  if (isReady) {
    environmentVerified = true;
    return;
  }

  setupPromise = (async () => {
    try {
      console.log('🔧 Setting up Slides environment...');

      const pythonCommand = await findPythonCommand();
      if (!pythonCommand) {
        throw new Error('Python not found. Please install Python 3.8+');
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

      // Install python-pptx
      console.log('📥 Installing python-pptx...');
      const installResult = await runCommand(
        getVenvPython(),
        ['-m', 'pip', 'install', '--quiet', 'python-pptx', 'Pillow'],
        120000
      );

      if (!installResult.success) {
        throw new Error(`Failed to install python-pptx: ${installResult.stderr}`);
      }

      // Verify installation
      const verifyResult = await runCommand(getVenvPython(), ['-c', 'import pptx']);
      if (!verifyResult.success) {
        throw new Error(`Failed to verify pptx installation: ${verifyResult.stderr}`);
      }

      environmentVerified = true;
      console.log('✅ Slides environment ready');
    } catch (error) {
      setupPromise = null;
      throw error;
    }
  })();

  return setupPromise;
}

// ============================================================================
// Public API
// ============================================================================

export async function createPresentation(options: {
  title?: string;
  width?: number;
  height?: number;
}): Promise<SlidesResult> {
  const server = getSlidesServer();
  const response = await server.sendRequest({
    cmd: 'create',
    title: options.title,
    width: options.width ?? 13.333,
    height: options.height ?? 7.5,
  });

  return {
    success: response.success,
    data: response.data,
    message: response.message,
    error: response.error,
  };
}

export async function addSlide(options: {
  presentationId: string;
  layout?: string;
}): Promise<SlidesResult> {
  const server = getSlidesServer();
  const response = await server.sendRequest({
    cmd: 'add_slide',
    presentation_id: options.presentationId,
    layout: options.layout ?? 'blank',
  });

  return {
    success: response.success,
    data: response.data,
    message: response.message,
    error: response.error,
  };
}

export async function addText(options: {
  presentationId: string;
  slideIndex: number;
  text: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  fontSize?: number;
  fontColor?: string;
  fontBold?: boolean;
  alignment?: string;
}): Promise<SlidesResult> {
  const server = getSlidesServer();
  const response = await server.sendRequest({
    cmd: 'add_text',
    presentation_id: options.presentationId,
    slide_index: options.slideIndex,
    text: options.text,
    x: options.x ?? 0.5,
    y: options.y ?? 0.5,
    width: options.width ?? 12,
    height: options.height ?? 1,
    font_size: options.fontSize ?? 24,
    font_color: options.fontColor,
    font_bold: options.fontBold,
    alignment: options.alignment,
  });

  return {
    success: response.success,
    data: response.data,
    message: response.message,
    error: response.error,
  };
}

export async function addImage(options: {
  presentationId: string;
  slideIndex: number;
  imagePath: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  maintainAspectRatio?: boolean;
}): Promise<SlidesResult> {
  const server = getSlidesServer();
  const response = await server.sendRequest({
    cmd: 'add_image',
    presentation_id: options.presentationId,
    slide_index: options.slideIndex,
    image_path: options.imagePath,
    x: options.x ?? 0.5,
    y: options.y ?? 0.5,
    width: options.width,
    height: options.height,
    maintain_aspect_ratio: options.maintainAspectRatio ?? true,
  });

  return {
    success: response.success,
    data: response.data,
    message: response.message,
    error: response.error,
  };
}

export async function addShape(options: {
  presentationId: string;
  slideIndex: number;
  shapeType: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  fillColor?: string;
  lineColor?: string;
  lineWidth?: number;
}): Promise<SlidesResult> {
  const server = getSlidesServer();
  const response = await server.sendRequest({
    cmd: 'add_shape',
    presentation_id: options.presentationId,
    slide_index: options.slideIndex,
    shape_type: options.shapeType,
    x: options.x ?? 0.5,
    y: options.y ?? 0.5,
    width: options.width ?? 2,
    height: options.height ?? 2,
    fill_color: options.fillColor,
    line_color: options.lineColor,
    line_width: options.lineWidth,
  });

  return {
    success: response.success,
    data: response.data,
    message: response.message,
    error: response.error,
  };
}

export async function setBackground(options: {
  presentationId: string;
  slideIndex?: number;
  color?: string;
  imagePath?: string;
  applyToAll?: boolean;
}): Promise<SlidesResult> {
  const server = getSlidesServer();
  const response = await server.sendRequest({
    cmd: 'set_background',
    presentation_id: options.presentationId,
    slide_index: options.slideIndex,
    color: options.color,
    image_path: options.imagePath,
    apply_to_all: options.applyToAll,
  });

  return {
    success: response.success,
    data: response.data,
    message: response.message,
    error: response.error,
  };
}

export async function addTransition(options: {
  presentationId: string;
  slideIndex: number;
  transitionType: string;
  duration?: number;
}): Promise<SlidesResult> {
  const server = getSlidesServer();
  const response = await server.sendRequest({
    cmd: 'add_transition',
    presentation_id: options.presentationId,
    slide_index: options.slideIndex,
    transition_type: options.transitionType,
    duration: options.duration ?? 1.0,
  });

  return {
    success: response.success,
    data: response.data,
    message: response.message,
    error: response.error,
  };
}

export async function addAnimation(options: {
  presentationId: string;
  slideIndex: number;
  elementIndex: number;
  animationType: string;
  duration?: number;
  trigger?: string;
  direction?: string;
}): Promise<SlidesResult> {
  const server = getSlidesServer();
  const response = await server.sendRequest({
    cmd: 'add_animation',
    presentation_id: options.presentationId,
    slide_index: options.slideIndex,
    element_index: options.elementIndex,
    animation_type: options.animationType,
    duration: options.duration ?? 0.5,
    trigger: options.trigger ?? 'on_click',
    direction: options.direction,
  });

  return {
    success: response.success,
    data: response.data,
    message: response.message,
    error: response.error,
  };
}

export async function savePresentation(options: {
  presentationId: string;
  outputPath: string;
}): Promise<SlidesResult> {
  const server = getSlidesServer();
  const response = await server.sendRequest({
    cmd: 'save',
    presentation_id: options.presentationId,
    output_path: options.outputPath,
  });

  return {
    success: response.success,
    data: response.data,
    message: response.message,
    error: response.error,
  };
}

export async function openPresentation(filePath: string): Promise<SlidesResult> {
  try {
    // Use macOS 'open' command to open the presentation
    const result = await runCommand('open', [filePath], 10000);
    if (result.success) {
      return {
        success: true,
        message: `Opened presentation: ${filePath}`,
      };
    } else {
      return {
        success: false,
        error: `Failed to open presentation: ${result.stderr}`,
      };
    }
  } catch (error: any) {
    return {
      success: false,
      error: `Failed to open presentation: ${error.message}`,
    };
  }
}
