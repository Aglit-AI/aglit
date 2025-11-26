import { spawn } from 'child_process';
import { Request, Response, Router } from 'express';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { container } from 'tsyringe';
import { TerminalService } from '../services/core/terminal-service';
import { ThirdPartyMcpToolsProviderService } from '../services/tool/third-party-mcp-tools-provider-service';
import { ProviderDescriptor, normalizeProviderId } from '../services/tool/tool-provider-types';
import { ToolsProviderService } from '../services/tool/tools-provider-service';
import { PathManager } from '../utils/path-manager';
import { RouteRegistry } from '../utils/route-registry';

export interface SetupRouterConfig {
  enableSetupAPI?: boolean;
}

// System dependencies management
function resolveInstallerScript(scriptName: string): string | null {
  const dir = __dirname;
  const candidates = [
    // Runtime/dist paths (for built/packaged application)
    path.resolve(dir, '../../scripts', scriptName),
    path.resolve(dir, '../../../scripts', scriptName),
    path.resolve(dir, '../../../../scripts', scriptName),
    path.resolve(dir, '../scripts', scriptName),
    // Development paths
    path.resolve(process.cwd(), 'scripts', scriptName),
    path.resolve(process.cwd(), '../../../scripts', scriptName),
  ];

  const appRootCandidates = new Set<string>();
  try {
    const installPath = PathManager.getAppInstallationPath();
    if (installPath) {
      appRootCandidates.add(installPath);
    }
  } catch {
    // Ignore and fall back to the default candidates above
  }
  if (process.resourcesPath) {
    appRootCandidates.add(process.resourcesPath);
  }

  for (const root of appRootCandidates) {
    [
      path.join(root, 'dist-electron', 'desktop-app', 'scripts', scriptName),
      path.join(root, 'dist-electron', 'scripts', scriptName),
      path.join(root, 'desktop-app', 'scripts', scriptName),
      path.join(
        root,
        'packages',
        'desktop-app',
        'dist-electron',
        'desktop-app',
        'scripts',
        scriptName
      ),
      path.join(root, 'app.asar', 'dist-electron', 'desktop-app', 'scripts', scriptName),
      path.join(root, 'app.asar.unpacked', 'dist-electron', 'desktop-app', 'scripts', scriptName),
    ].forEach(candidate => candidates.push(candidate));
  }

  const seen = new Set<string>();

  for (const candidate of candidates) {
    if (candidate && !seen.has(candidate)) {
      seen.add(candidate);
      try {
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      } catch {
        // Continue scanning additional candidates
      }
    }
  }

  return null;
}

function resolveBundledNodeExecutable(): string | null {
  const executableName = process.platform === 'win32' ? 'node.exe' : 'node';
  const appPath = PathManager.getAppInstallationPath();
  const unpackedPath = path.join(appPath, 'app.asar.unpacked');
  const roots = [appPath, unpackedPath, process.cwd(), path.join(process.cwd(), '..')];

  const candidatePaths = Array.from(
    new Set(
      roots
        .filter(Boolean)
        .flatMap(root => [
          path.resolve(root, 'dist-electron', 'runtime', executableName),
          path.resolve(root, 'packages', 'desktop-app', 'dist-electron', 'runtime', executableName),
          path.resolve(root, 'desktop-app', 'dist-electron', 'runtime', executableName),
          path.resolve(root, 'runtime', 'dist-electron', 'runtime', executableName),
        ])
    )
  );

  for (const candidate of candidatePaths) {
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // ignore fs errors and continue
    }
  }

  return null;
}

const DEFAULT_BIN_CANDIDATES = [
  '/usr/local/bin',
  path.join(os.homedir(), '.aglit-ai', 'bin'),
  path.join(os.homedir(), '.local', 'bin'),
];
const USER_BIN_DIR = path.join(os.homedir(), '.aglit-ai', 'bin');

const buildExecutableCandidates = (binaryName: string, extras: string[] = []): string[] => {
  const candidates = new Set<string>();
  for (const prefix of DEFAULT_BIN_CANDIDATES) {
    candidates.add(path.join(prefix, binaryName));
  }
  extras.forEach(extra => {
    if (extra) {
      candidates.add(extra);
    }
  });
  return Array.from(candidates);
};

const SYSTEM_DEPENDENCY_DEFINITIONS: SystemDependencyDefinition[] = [
  {
    id: 'chrome',
    name: 'Google Chrome',
    description: 'Primary browser runtime for agent sessions',
    checkCommand:
      '[ -d "/Applications/Google Chrome.app" ] || [ -d "$HOME/Applications/Google Chrome.app" ]',
    installerScript: null,
    required: true,
  },
  {
    id: 'podman',
    name: 'Podman',
    description: 'Required virtualization runtime for managed macOS workspaces',
    checkCommand: 'podman --version',
    installerScript: 'install-podman.js',
    required: true,
    fallbackPaths: buildExecutableCandidates(
      process.platform === 'win32' ? 'podman.exe' : 'podman'
    ),
  },
  {
    id: 'cloudflared',
    name: 'Cloudflared',
    description: 'TryCloudflare tunnel support for Anywhere Access and remote chats',
    checkCommand: 'cloudflared --version',
    installerScript: 'install-cloudflared.js',
    required: true,
    fallbackPaths: buildExecutableCandidates(
      process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'
    ),
  },
  {
    id: 'ffmpeg',
    name: 'FFmpeg',
    description: 'Audio/video processing for desktop capture and transcription',
    checkCommand: 'ffmpeg -version',
    installerScript: 'install-ffmpeg.js',
    required: true,
    fallbackPaths: buildExecutableCandidates(
      process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
    ),
  },
  {
    id: 'python',
    name: 'Python 3.8+',
    description: 'Required for speech-to-text and AI features',
    checkCommand: 'python3 --version || python --version',
    installerScript: 'install-python.js',
    required: true,
  },
  {
    id: 'whisper',
    name: 'OpenAI Whisper',
    description: 'Speech-to-text transcription',
    checkCommand: `[ -f "${path.join(
      os.homedir(),
      '.aglit-ai',
      'status',
      'whisper-installed.json'
    )}" ] || [ -x "${path.join(os.homedir(), '.aglit-ai', 'python-venvs', 'whisper', 'bin', 'python3')}" ]`,
    installerScript: 'install-whisper.js',
    required: true,
  },
  {
    id: 'piper',
    name: 'Piper TTS',
    description: 'Text-to-speech voices for Speak tool',
    checkCommand: `[ -f "${path.join(os.homedir(), '.aglit-ai', 'status', 'piper-tts-installed.json')}" ]`,
    installerScript: 'setup-python-deps.js',
    required: true,
  },
  {
    id: 'vision',
    name: 'Screen Vision',
    description: 'YOLO + OCR for UI element detection in screenshots',
    checkCommand: `[ -f "${path.join(os.homedir(), '.aglit-ai', 'status', 'vision-installed.json')}" ] && [ -x "${path.join(os.homedir(), '.aglit-ai', 'python-venvs', 'vision', 'bin', 'python3')}" ]`,
    installerScript: 'setup-python-deps.js',
    required: true,
  },
];

async function checkSystemDependency(
  id: string,
  checkCommand: string,
  fallbackPaths?: string[] | null
): Promise<boolean> {
  const additionalPaths = new Set<string>();
  const appendPath = (candidate?: string | null) => {
    if (candidate && candidate.trim()) {
      additionalPaths.add(candidate.trim());
    }
  };

  DEFAULT_BIN_CANDIDATES.forEach(candidate => appendPath(candidate));

  try {
    const nodeRuntimeDir = path.dirname(PathManager.getNodeExecutablePath());
    appendPath(nodeRuntimeDir);
  } catch (error) {
    console.warn(
      `⚠️ [Setup] Failed to resolve Node runtime path for dependency check (${id}):`,
      error
    );
  }

  const mergedPathEntries = Array.from(
    new Set([
      ...(process.env.PATH ? process.env.PATH.split(path.delimiter) : []),
      ...Array.from(additionalPaths),
    ])
  ).filter(Boolean);

  const mergedPath = mergedPathEntries.join(path.delimiter);

  const commandSucceeded = await new Promise<boolean>(resolve => {
    const child = spawn('sh', ['-c', checkCommand], {
      stdio: 'ignore',
      env: {
        ...process.env,
        PATH: mergedPath,
      },
    });
    child.on('close', code => {
      resolve(code === 0);
    });
    child.on('error', () => {
      resolve(false);
    });
  });

  if (commandSucceeded) {
    return true;
  }

  if (Array.isArray(fallbackPaths)) {
    for (const candidate of fallbackPaths) {
      if (!candidate) {
        continue;
      }
      try {
        const stats = fs.statSync(candidate);
        if (!stats.isFile() && !stats.isSymbolicLink()) {
          continue;
        }
        fs.accessSync(candidate, fs.constants.X_OK);
        return true;
      } catch {
        // Ignore missing candidate path and continue checking
      }
    }
  }

  return false;
}

interface SystemDependency {
  id: string;
  name: string;
  description: string;
  checkCommand: string;
  installerScript?: string | null;
  required: boolean;
  isInstalled: boolean;
  installerAvailable: boolean;
  fallbackPaths?: string[];
}

type SystemDependencyDefinition = Omit<SystemDependency, 'isInstalled' | 'installerAvailable'>;

function buildDependencyBootstrapScript(options: {
  nodeExecutable: string | null;
  bundledNodeExecutable: string | null;
  pythonInstaller: string | null;
  whisperInstaller: string | null;
  piperInstaller: string | null;
  podmanInstaller: string | null;
  cloudflaredInstaller: string | null;
  ffmpegInstaller: string | null;
  runtimeInstaller: string | null;
}): string {
  const nodeExecEscaped = options.nodeExecutable?.replace(/"/g, '\\"') ?? '';
  const bundledNodeEscaped = options.bundledNodeExecutable?.replace(/"/g, '\\"') ?? '';
  const pythonInstallerEscaped = options.pythonInstaller?.replace(/"/g, '\\"') ?? '';
  const whisperInstallerEscaped = options.whisperInstaller?.replace(/"/g, '\\"') ?? '';
  const piperInstallerEscaped = options.piperInstaller?.replace(/"/g, '\\"') ?? '';
  const podmanInstallerEscaped = options.podmanInstaller?.replace(/"/g, '\\"') ?? '';
  const cloudflaredInstallerEscaped = options.cloudflaredInstaller?.replace(/"/g, '\\"') ?? '';
  const ffmpegInstallerEscaped = options.ffmpegInstaller?.replace(/"/g, '\\"') ?? '';
  const runtimeInstallerEscaped = options.runtimeInstaller?.replace(/"/g, '\\"') ?? '';
  const dependencySections = buildBootstrapSections();

  return `#!/usr/bin/env bash

set -euo pipefail
IFS=$'\n\t'

LOG_PREFIX="[Setup]"
OS_NAME="$(uname -s)"
ARCH_NAME="$(uname -m)"
PREFERRED_NODE_BIN="${nodeExecEscaped}"
NODE_BIN="$PREFERRED_NODE_BIN"
BUNDLED_NODE_BIN="${bundledNodeEscaped}"
PYTHON_INSTALLER="${pythonInstallerEscaped}"
WHISPER_INSTALLER="${whisperInstallerEscaped}"
PIPER_INSTALLER="${piperInstallerEscaped}"
PODMAN_INSTALLER="${podmanInstallerEscaped}"
CLOUDFLARED_INSTALLER="${cloudflaredInstallerEscaped}"
FFMPEG_INSTALLER="${ffmpegInstallerEscaped}"
RUNTIME_INSTALLER="${runtimeInstallerEscaped}"

function section() {
  printf "\n%s %s\n" "$LOG_PREFIX" "$1"
}

function info() {
  printf "%s    %s\n" "$LOG_PREFIX" "$1"
}

function info() {
  printf "%s    %s\n" "$LOG_PREFIX" "$1"
}

function warn() {
  printf "%s ⚠️  %s\n" "$LOG_PREFIX" "$1"
}

function success() {
  printf "%s ✅ %s\n" "$LOG_PREFIX" "$1"
}

function run_command() {
  local description="$1"
  shift
  section "$description"
  "$@"
}

function ensure_path() {
  local target="$1"
  if [[ -d "$target" ]]; then
    return
  fi
  mkdir -p "$target"
}

ensure_path "$HOME/.aglit-ai/logs"

echo

function select_node() {
  if [[ -n "$NODE_BIN" && -x "$NODE_BIN" ]]; then
    return
  fi

  if [[ -n "$BUNDLED_NODE_BIN" && -x "$BUNDLED_NODE_BIN" ]]; then
    NODE_BIN="$BUNDLED_NODE_BIN"
    return
  fi

  local system_node
  system_node="$(command -v node || true)"
  if [[ -n "$system_node" ]]; then
    NODE_BIN="$system_node"
    return
  fi

  NODE_BIN=""
}

select_node

if [[ -z "$NODE_BIN" ]]; then
  warn "Node executable not available; Whisper/Piper installers may need to be run manually."
else
  if [[ -n "$RUNTIME_INSTALLER" ]]; then
    if [[ ! -f "$RUNTIME_INSTALLER" ]]; then
      warn "Runtime installer missing at $RUNTIME_INSTALLER; skipping runtime copy."
    else
      run_command "Ensuring Aglit runtime distribution" "$NODE_BIN" "$RUNTIME_INSTALLER" || warn "Runtime distribution installer exited with non-zero status."
    fi
  else
    warn "Runtime installer unavailable; skipping runtime distribution copy."
  fi
fi

if [[ -n "$PREFERRED_NODE_BIN" && -x "$PREFERRED_NODE_BIN" ]]; then
  NODE_BIN="$PREFERRED_NODE_BIN"
else
  select_node
fi

function ensure_binary() {
  local label="$1"
  local binary="$2"
  if command -v "$binary" >/dev/null 2>&1; then
    info "$label already available ($binary)"
    return 0
  fi
  return 1
}

function run_node_installer() {
  local label="$1"
  local installer="$2"
  if [[ -z "$NODE_BIN" ]]; then
    warn "$label installer requires Node, but Node was not found."
    return 1
  fi
  if [[ -z "$installer" || ! -f "$installer" ]]; then
    warn "$label installer unavailable; run it manually from Settings → Dependencies."
    return 1
  fi
  run_command "Installing $label" "$NODE_BIN" "$installer"
}

function python_available() {
  if command -v python3 >/dev/null 2>&1; then
    return 0
  fi
  if command -v python >/dev/null 2>&1; then
    return 0
  fi
  return 1
}

section "Ensuring command line tools"
if ! xcode-select -p >/dev/null 2>&1; then
  xcode-select --install || warn "Command line tools installer launched. Complete the macOS dialog, then re-run this script."
else
  info "Command line tools already installed"
fi

${dependencySections}

section "Dependency bootstrap complete"
success "All dependency checks finished. Review any warnings above."

echo
echo "You can now close this terminal or continue exploring."
exec "$SHELL" -l
`;
}

function buildBootstrapSections(): string {
  return SYSTEM_DEPENDENCY_DEFINITIONS.map(buildBootstrapSection).filter(Boolean).join('\n\n');
}

function buildBootstrapSection(dep: SystemDependencyDefinition): string {
  switch (dep.id) {
    case 'chrome':
      return `section "Ensuring ${dep.name}"
if [[ -d "/Applications/Google Chrome.app" || -d "$HOME/Applications/Google Chrome.app" ]]; then
  success "Google Chrome already installed"
else
  warn "Google Chrome missing. Download from https://www.google.com/chrome/ and install it."
fi`;
    case 'podman':
      return `section "Ensuring Podman"
if ensure_binary "Podman" "podman"; then
  success "Podman already available"
else
  if run_node_installer "Podman" "$PODMAN_INSTALLER"; then
    if ensure_binary "Podman" "podman"; then
      success "Podman installed"
    else
      warn "Podman installer ran but command still missing. Install manually from Settings → Dependencies."
    fi
  else
    warn "Podman installer unavailable; install manually from Settings → Dependencies."
  fi
fi`;
    case 'cloudflared':
      return `section "Ensuring Cloudflared"
if ensure_binary "Cloudflared" "cloudflared"; then
  success "Cloudflared already available"
else
  if run_node_installer "Cloudflared" "$CLOUDFLARED_INSTALLER"; then
    if ensure_binary "Cloudflared" "cloudflared"; then
      success "Cloudflared installed"
    else
      warn "Cloudflared installer ran but command still missing. Install manually from Settings → Dependencies."
    fi
  else
    warn "Cloudflared installer unavailable; install manually from Settings → Dependencies."
  fi
fi`;
    case 'ffmpeg':
      return `section "Ensuring FFmpeg"
if ensure_binary "FFmpeg" "ffmpeg"; then
  success "FFmpeg already available"
else
  if run_node_installer "FFmpeg" "$FFMPEG_INSTALLER"; then
    if ensure_binary "FFmpeg" "ffmpeg"; then
      success "FFmpeg installed"
    else
      warn "FFmpeg installer ran but command still missing. Install manually from Settings → Dependencies."
    fi
  else
    warn "FFmpeg installer unavailable; install manually from Settings → Dependencies."
  fi
fi`;
    case 'python':
      return `section "Ensuring Python 3"
if python_available; then
  success "Python already available"
else
  if run_node_installer "Python 3" "$PYTHON_INSTALLER"; then
    if python_available; then
      success "Python installed"
    else
      warn "Python installer ran but command still missing. Download the macOS installer from https://www.python.org/downloads/."
    fi
  else
    warn "Install Python manually from https://www.python.org/downloads/."
  fi
fi`;
    case 'whisper':
      return `section "Ensuring OpenAI Whisper"
WHISPER_BIN="$HOME/.aglit-ai/python-venvs/whisper/bin/python3"
WHISPER_ARGS=("--model" "base")

verify_whisper() {
  [[ -x "$WHISPER_BIN" ]] && "$WHISPER_BIN" -c "import whisper" >/dev/null 2>&1
}

install_whisper() {
  if [[ -n "$WHISPER_INSTALLER" && -f "$WHISPER_INSTALLER" && -n "$NODE_BIN" ]]; then
    run_command "Installing OpenAI Whisper" "$NODE_BIN" "$WHISPER_INSTALLER" "\${WHISPER_ARGS[@]}"
    if verify_whisper; then
      success "OpenAI Whisper installed"
    else
      warn "Whisper install finished but validation failed. Try running the installer manually from Settings → Dependencies."
    fi
  else
    warn "Whisper installer unavailable; install manually from Settings → Dependencies."
  fi
}

if verify_whisper; then
  success "OpenAI Whisper already installed"
else
  install_whisper
fi`;
    case 'piper':
      return `section "Ensuring Piper TTS"
if [[ -n "$PIPER_INSTALLER" && -f "$PIPER_INSTALLER" && -n "$NODE_BIN" ]]; then
  run_command "Installing Piper TTS environment" "$NODE_BIN" "$PIPER_INSTALLER" "--env" "piper-tts"
  if [[ -x "$HOME/.aglit-ai/python-venvs/piper-tts/bin/python3" ]]; then
    success "Piper TTS environment ready"
  else
    warn "Piper installation may have failed. Run Settings → Dependencies → Piper."
  fi
else
  warn "Piper installer unavailable; install manually from Settings → Dependencies."
fi`;
    case 'vision':
      return `section "Ensuring Screen Vision (YOLO + OCR)"
VISION_BIN="$HOME/.aglit-ai/python-venvs/vision/bin/python3"
VISION_MARKER="$HOME/.aglit-ai/status/vision-installed.json"

verify_vision() {
  [[ -x "$VISION_BIN" ]] && "$VISION_BIN" -c "from ultralytics import YOLO; import easyocr" >/dev/null 2>&1
}

mark_vision_installed() {
  mkdir -p "$HOME/.aglit-ai/status"
  echo "{\\"installedAt\\":\\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\\"}" > "$VISION_MARKER"
}

if verify_vision; then
  mark_vision_installed
  success "Screen Vision already installed"
else
  if [[ -n "$PIPER_INSTALLER" && -f "$PIPER_INSTALLER" && -n "$NODE_BIN" ]]; then
    run_command "Installing Screen Vision environment" "$NODE_BIN" "$PIPER_INSTALLER" "--env" "vision"
    if verify_vision; then
      mark_vision_installed
      success "Screen Vision installed"
    else
      warn "Screen Vision installation may have failed. Run Settings → Dependencies → Vision."
    fi
  else
    warn "Vision installer unavailable; install manually from Settings → Dependencies."
  fi
fi`;
    default:
      return '';
  }
}

async function getSystemDependenciesStatus(): Promise<SystemDependency[]> {
  const results = await Promise.allSettled(
    SYSTEM_DEPENDENCY_DEFINITIONS.map(async dep => {
      const { fallbackPaths, ...rest } = dep;
      const isInstalled = await checkSystemDependency(dep.id, dep.checkCommand, fallbackPaths);
      const installerAvailable =
        dep.installerScript != null && resolveInstallerScript(dep.installerScript) !== null;

      return {
        ...rest,
        isInstalled,
        installerAvailable,
      };
    })
  );

  return results.map(result => {
    if (result.status === 'fulfilled') {
      return result.value;
    } else {
      return {
        id: 'unknown',
        name: 'Unknown dependency',
        description: 'Failed to evaluate dependency status.',
        checkCommand: '',
        installerScript: null,
        isInstalled: false,
        installerAvailable: false,
        required: false,
      };
    }
  });
}

function ensureBootstrapScript(): string {
  const userDataPath = PathManager.getUserDataPath();
  const setupDir = path.join(userDataPath, 'setup');
  if (!fs.existsSync(setupDir)) {
    fs.mkdirSync(setupDir, { recursive: true });
  }

  const scriptPath = path.join(setupDir, 'bootstrap-deps.sh');
  let nodeExecutable: string | null = null;
  try {
    nodeExecutable = PathManager.getNodeExecutablePath();
  } catch (error) {
    console.warn('⚠️ [Setup] Failed to resolve bundled node executable:', error);
    nodeExecutable = process.execPath ?? null;
  }

  const scriptContent = buildDependencyBootstrapScript({
    nodeExecutable,
    bundledNodeExecutable: resolveBundledNodeExecutable(),
    pythonInstaller: resolveInstallerScript('install-python.js'),
    whisperInstaller: resolveInstallerScript('install-whisper.js'),
    piperInstaller: resolveInstallerScript('setup-python-deps.js'),
    podmanInstaller: resolveInstallerScript('install-podman.js'),
    cloudflaredInstaller: resolveInstallerScript('install-cloudflared.js'),
    ffmpegInstaller: resolveInstallerScript('install-ffmpeg.js'),
    runtimeInstaller: null,
  });

  try {
    fs.writeFileSync(scriptPath, scriptContent, { mode: 0o755 });
  } catch (error) {
    console.error('❌ [Setup] Failed to write dependency bootstrap script:', error);
    throw error;
  }

  try {
    fs.chmodSync(scriptPath, 0o755);
  } catch (error) {
    console.warn('⚠️ [Setup] Failed to update bootstrap script permissions:', error);
  }

  return scriptPath;
}

async function startSetupTerminalSession(params: {
  terminalService?: TerminalService;
  command?: string;
  workingDirectory?: string;
  environment?: Record<string, string>;
  prefaceLines?: string[];
}): Promise<{ sessionId: string; terminalId: string; streamId: string }> {
  const { command, workingDirectory, environment, prefaceLines } = params;

  let activeTerminalService = params.terminalService;
  if (!activeTerminalService) {
    try {
      activeTerminalService = container.resolve<TerminalService>('TerminalService');
    } catch (stringResolveError) {
      try {
        activeTerminalService = container.resolve(TerminalService);
      } catch (classResolveError) {
        console.error('❌ [Setup] TerminalService unavailable for setup terminal session.', {
          stringResolveError,
          classResolveError,
        });
        throw new Error('Terminal service not available');
      }
    }
  }

  if (!activeTerminalService) {
    throw new Error('Terminal service not available');
  }

  const cwd =
    typeof workingDirectory === 'string' && workingDirectory.trim().length > 0
      ? workingDirectory
      : os.homedir();

  const env = {
    PATH: process.env.PATH ?? '',
    ...environment,
  };

  // Use the new standalone terminal method
  const { terminalId, streamId } = activeTerminalService.createStandaloneTerminal({
    command,
    workingDirectory: cwd,
    environment: env,
  });

  const sessionId = terminalId; // Same as terminalId for standalone terminals

  // Handle preface lines if provided
  if (Array.isArray(prefaceLines) && prefaceLines.length > 0) {
    try {
      const hereDoc = [
        "cat <<'__AGLIT_SETUP_PREFACE__'",
        ...prefaceLines,
        '__AGLIT_SETUP_PREFACE__',
      ].join('\n');
      activeTerminalService.writeToTerminal(terminalId, `${hereDoc}\n`);
    } catch (error) {
      console.warn('⚠️ [Setup] Failed to write setup preface to terminal:', error);
    }
  }

  return {
    sessionId,
    terminalId,
    streamId,
  };
}

export function createSetupRouter(_config: SetupRouterConfig = {}) {
  const router = Router();
  const routeRegistry = RouteRegistry.getInstance();

  let toolsProviderService: ToolsProviderService;
  let thirdPartyService: ThirdPartyMcpToolsProviderService;
  let terminalService: TerminalService | undefined;

  const ensureTerminalService = (): TerminalService => {
    if (!terminalService) {
      try {
        terminalService = container.resolve<TerminalService>('TerminalService');
      } catch (stringResolveError) {
        try {
          terminalService = container.resolve(TerminalService);
        } catch (classResolveError) {
          console.error('❌ [Setup] Failed to resolve TerminalService from container.', {
            stringResolveError,
            classResolveError,
          });
          throw classResolveError;
        }
      }
    }

    return terminalService!;
  };

  const getTerminalServiceOrRespond = (res: Response): TerminalService | null => {
    try {
      return ensureTerminalService();
    } catch (error) {
      console.error('Setup router dependency initialization failed:', error);
      if (!res.headersSent) {
        res.status(500).json({ success: false, error: 'Terminal service not available' });
      }
      return null;
    }
  };

  const registerRoute = (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    pathSegment: string,
    handler: (req: Request, res: Response) => Promise<any>
  ) => {
    const normalized =
      pathSegment === '/' ? '' : pathSegment.startsWith('/') ? pathSegment : `/${pathSegment}`;
    const prefixes = ['/system/setup', '/setup'];

    for (const prefix of prefixes) {
      const fullPath = `${prefix}${normalized}`;
      routeRegistry.register(method, fullPath, {
        path: fullPath,
        method,
        handler,
      });
    }
  };

  router.use((_, res, next) => {
    try {
      if (!toolsProviderService) {
        toolsProviderService = container.resolve(ToolsProviderService);
      }
      if (!thirdPartyService) {
        thirdPartyService = container.resolve(ThirdPartyMcpToolsProviderService);
      }
      ensureTerminalService();
      next();
    } catch (error) {
      console.error('Setup router dependency initialization failed:', error);
      res.status(500).json({ success: false, error: 'Setup service not available' });
    }
  });

  // System dependencies routes
  const getDependenciesHandler = async (_req: Request, res: Response) => {
    try {
      const dependencies = await getSystemDependenciesStatus();
      const installedCount = dependencies.filter(d => d.isInstalled).length;
      const requiredCount = dependencies.filter(d => d.required).length;
      const requiredInstalledCount = dependencies.filter(d => d.required && d.isInstalled).length;

      res.json({
        success: true,
        data: {
          dependencies,
          summary: {
            total: dependencies.length,
            installed: installedCount,
            required: requiredCount,
            requiredInstalled: requiredInstalledCount,
            allRequiredInstalled: requiredInstalledCount === requiredCount,
          },
        },
      });
    } catch (error) {
      console.error('Failed to get system dependencies status:', error);
      res.status(500).json({ success: false, error: 'Failed to check system dependencies' });
    }
  };
  router.get('/dependencies', getDependenciesHandler);
  registerRoute('GET', '/dependencies', getDependenciesHandler);

  const installDependencyHandler = async (req: Request, res: Response) => {
    try {
      const { dependencyId } = req.params;
      const dependencies = await getSystemDependenciesStatus();
      const dependency = dependencies.find(d => d.id === dependencyId);

      if (!dependency) {
        res.status(404).json({ success: false, error: `Dependency '${dependencyId}' not found` });
        return;
      }

      if (!dependency.installerScript) {
        res.status(400).json({
          success: false,
          error: `Automatic installer not available for '${dependencyId}'. Please follow manual instructions.`,
        });
        return;
      }

      if (!dependency.installerAvailable) {
        res.status(400).json({
          success: false,
          error: `Installer for '${dependencyId}' is not available`,
        });
        return;
      }

      const installerPath = resolveInstallerScript(dependency.installerScript);
      if (!installerPath) {
        res.status(500).json({
          success: false,
          error: `Installer script not found for '${dependencyId}'`,
        });
        return;
      }

      console.log(`🚀 Installing ${dependency.name} using ${installerPath}`);

      // Run installer in background
      const child = spawn('node', [installerPath], {
        stdio: 'pipe',
        detached: false,
      });

      let output = '';
      let errorOutput = '';

      child.stdout?.on('data', data => {
        output += data.toString();
      });

      child.stderr?.on('data', data => {
        errorOutput += data.toString();
      });

      child.on('close', async code => {
        if (code === 0) {
          console.log(`✅ ${dependency.name} installation completed successfully`);
          // Re-check installation status
          const isNowInstalled = await checkSystemDependency(
            dependency.id,
            dependency.checkCommand
          );
          console.log(`📋 ${dependency.name} installation verified: ${isNowInstalled}`);
        } else {
          console.error(`❌ ${dependency.name} installation failed with code ${code}`);
          console.error('Error output:', errorOutput);
        }
      });

      // Don't wait for completion, return immediately
      res.json({
        success: true,
        data: {
          message: `Installation of ${dependency.name} started`,
          dependencyId,
          installerPath,
        },
      });
    } catch (error) {
      console.error(`Failed to install dependency ${req.params.dependencyId}:`, error);
      res.status(500).json({ success: false, error: 'Failed to start installation' });
    }
  };
  router.post('/dependencies/:dependencyId/install', installDependencyHandler);
  registerRoute('POST', '/dependencies/:dependencyId/install', installDependencyHandler);

  const runBootstrapHandler = async (_req: Request, res: Response) => {
    try {
      const scriptPath = ensureBootstrapScript();
      const { sessionId, terminalId, streamId } = await startSetupTerminalSession({
        terminalService,
        command: `bash "${scriptPath}"`,
        workingDirectory: path.dirname(scriptPath),
        environment: {
          PATH: [
            path.join(os.homedir(), '.aglit-ai', 'bin'),
            path.join(os.homedir(), '.local', 'bin'),
            '/usr/local/bin',
            process.env.PATH ?? '',
          ].join(path.delimiter),
        },
        prefaceLines: [],
      });

      res.json({
        success: true,
        data: {
          sessionId,
          terminalId,
          streamId,
          scriptPath,
        },
      });
    } catch (error) {
      console.error('❌ [Setup] Failed to launch dependency bootstrap:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to run dependency bootstrap',
      });
    }
  };
  router.post('/dependencies/bootstrap', runBootstrapHandler);
  registerRoute('POST', '/dependencies/bootstrap', runBootstrapHandler);

  const createTerminalHandler = async (req: Request, res: Response) => {
    try {
      const command =
        typeof req.body?.command === 'string' && req.body.command.trim().length > 0
          ? req.body.command
          : undefined;
      const workingDirectory =
        typeof req.body?.cwd === 'string' && req.body.cwd.trim().length > 0
          ? req.body.cwd
          : undefined;
      let environment: Record<string, string> | undefined;
      if (req.body?.environment && typeof req.body.environment === 'object') {
        const entries = Object.entries(req.body.environment)
          .filter(([, value]) => typeof value === 'string')
          .map(([key, value]) => [key, String(value)] as [string, string]);
        if (entries.length > 0) {
          environment = Object.fromEntries(entries);
        }
      }

      const { sessionId, terminalId, streamId } = await startSetupTerminalSession({
        terminalService,
        command,
        workingDirectory,
        environment,
      });

      res.json({
        success: true,
        data: {
          sessionId,
          terminalId,
          streamId,
        },
      });
    } catch (error) {
      console.error('❌ [Setup] Failed to create setup terminal session:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to create setup terminal session',
      });
    }
  };
  router.post('/terminal', createTerminalHandler);
  registerRoute('POST', '/terminal', createTerminalHandler);

  // SSE stream endpoint for standalone terminals
  const terminalStreamHandler = async (req: Request, res: Response) => {
    console.log(
      `🔍 [Setup] terminalStreamHandler called for path: ${req.path}, params:`,
      req.params
    );
    const { terminalId } = req.params;

    if (!terminalId) {
      console.log(`❌ [Setup] No terminalId in params`);
      res.status(400).json({ error: 'terminalId is required' });
      return;
    }

    const activeTerminalService = getTerminalServiceOrRespond(res);
    if (!activeTerminalService) {
      return;
    }

    // Set SSE headers
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no'); // Disable nginx buffering

    console.log(`📺 [Setup] Client connected to terminal stream: ${terminalId}`);

    // Subscribe to terminal output
    const encodeChunk = (value: string): string => Buffer.from(value, 'utf8').toString('base64');

    let rawSequence = 0;
    const unsubscribe = activeTerminalService.addRawStreamSubscriber(
      terminalId,
      chunk => {
        try {
          const data = chunk && chunk.length > 0 ? encodeChunk(chunk) : '';
          rawSequence += 1;
          res.write(
            `data: ${JSON.stringify({
              type: 'data',
              data,
              encoding: 'base64',
              sequence: rawSequence,
            })}\n\n`
          );
        } catch (error) {
          console.warn(`⚠️ [Setup] Failed to write terminal chunk to SSE stream:`, error);
        }
      },
      { replayBacklog: true }
    );

    // Handle client disconnect
    req.on('close', () => {
      console.log(`📺 [Setup] Client disconnected from terminal stream: ${terminalId}`);
      unsubscribe();
    });

    // Send initial connection event
    res.write(`data: ${JSON.stringify({ type: 'connected', terminalId })}\n\n`);
  };
  console.log('🔧 [Setup] Registering terminal stream route: GET /terminal/:terminalId/stream');
  router.get('/terminal/:terminalId/stream', terminalStreamHandler);
  registerRoute('GET', '/terminal/:terminalId/stream', terminalStreamHandler);

  const getTerminalHistoryHandler = async (req: Request, res: Response) => {
    const { terminalId } = req.params;
    if (!terminalId) {
      res.status(400).json({ success: false, error: 'terminalId is required' });
      return;
    }

    const activeTerminalService = getTerminalServiceOrRespond(res);
    if (!activeTerminalService) {
      return;
    }

    try {
      const record = await activeTerminalService.getTerminalHistoryRecord(
        terminalId,
        typeof req.query.sessionId === 'string' ? req.query.sessionId : terminalId
      );
      res.json({ success: true, data: record });
    } catch (error) {
      console.error('❌ [Setup] Failed to load terminal history:', error);
      res.status(500).json({ success: false, error: 'Failed to load terminal history' });
    }
  };
  router.get('/terminal/:terminalId/history', getTerminalHistoryHandler);
  registerRoute('GET', '/terminal/:terminalId/history', getTerminalHistoryHandler);

  // Terminal input endpoint
  const terminalInputHandler = async (req: Request, res: Response) => {
    const { terminalId } = req.params;
    const { data } = req.body;

    if (!terminalId || typeof data !== 'string') {
      res.status(400).json({ error: 'terminalId and data are required' });
      return;
    }

    const activeTerminalService = getTerminalServiceOrRespond(res);
    if (!activeTerminalService) {
      return;
    }

    try {
      await activeTerminalService.writeToTerminal(terminalId, data);
      res.json({ success: true });
    } catch (error) {
      console.error(`❌ [Setup] Failed to send input to terminal ${terminalId}:`, error);
      res.status(500).json({ error: 'Failed to send input' });
    }
  };
  console.log('🔧 [Setup] Registering terminal input route: POST /terminal/:terminalId/input');
  router.post('/terminal/:terminalId/input', terminalInputHandler);
  registerRoute('POST', '/terminal/:terminalId/input', terminalInputHandler);

  // Terminal resize endpoint
  const terminalResizeHandler = async (req: Request, res: Response) => {
    const { terminalId } = req.params;
    const { cols, rows } = req.body;

    if (!terminalId || typeof cols !== 'number' || typeof rows !== 'number') {
      res.status(400).json({ error: 'terminalId, cols, and rows are required' });
      return;
    }

    const activeTerminalService = getTerminalServiceOrRespond(res);
    if (!activeTerminalService) {
      return;
    }

    try {
      const session = activeTerminalService.getSession(terminalId);
      if (session?.pty) {
        session.pty.resize(cols, rows);
      }
      res.json({ success: true });
    } catch (error) {
      console.error(`❌ [Setup] Failed to resize terminal ${terminalId}:`, error);
      res.status(500).json({ error: 'Failed to resize terminal' });
    }
  };
  console.log('🔧 [Setup] Registering terminal resize route: POST /terminal/:terminalId/resize');
  router.post('/terminal/:terminalId/resize', terminalResizeHandler);
  registerRoute('POST', '/terminal/:terminalId/resize', terminalResizeHandler);

  const launchProviderLoginHandler = async (req: Request, res: Response) => {
    try {
      const activeTerminalService = getTerminalServiceOrRespond(res);
      if (!activeTerminalService) {
        return;
      }

      const providerId = normalizeProviderId(req.params.providerId);
      if (!providerId) {
        res.status(400).json({ success: false, error: 'Invalid provider id' });
        return;
      }

      const nodeExecutable = PathManager.getNodeExecutablePath();
      const nodeBinaryDir = path.dirname(nodeExecutable);
      const wrapWithNode = (cliPath: string): string => {
        const quotedNode = `"${nodeExecutable}"`;
        const quotedCli = `"${cliPath}"`;
        return `${quotedNode} ${quotedCli}`;
      };

      let command: string;
      let providerLabel: string;

      if (providerId === 'anthropic' || providerId === 'claude') {
        providerLabel = 'Claude Code';
        const cliPath = PathManager.getClaudeCliPath();
        command = wrapWithNode(cliPath);
      } else if (providerId === 'openai' || providerId === 'codex') {
        providerLabel = 'Codex';
        const cliPath = PathManager.getCodexCliPath();
        command = wrapWithNode(cliPath);
      } else if (providerId === 'google' || providerId === 'gemini') {
        providerLabel = 'Gemini';
        const cliPath = PathManager.getGeminiCliPath();
        command = wrapWithNode(cliPath);
      } else if (providerId === 'qwen') {
        providerLabel = 'Qwen';
        const cliPath = PathManager.getQwenCliPath();
        command = wrapWithNode(cliPath);
      } else {
        res.status(400).json({
          success: false,
          error: `Provider '${providerId}' is not supported by the setup helper`,
        });
        return;
      }

      const envPath = [
        nodeBinaryDir,
        path.join(os.homedir(), '.aglit-ai', 'bin'),
        path.join(os.homedir(), '.local', 'bin'),
        '/usr/local/bin',
        process.env.PATH ?? '',
      ].join(path.delimiter);

      const nodePathEntries = new Set<string>();
      const addNodePath = (candidate?: string | null) => {
        if (!candidate) {
          return;
        }
        const trimmed = candidate.trim();
        if (!trimmed) {
          return;
        }
        if (fs.existsSync(trimmed)) {
          nodePathEntries.add(trimmed);
        }
      };

      try {
        const appInstallPath = PathManager.getAppInstallationPath();
        addNodePath(path.join(appInstallPath, 'node_modules'));
      } catch (error) {
        console.warn('⚠️ [Setup] Failed to resolve app installation path for NODE_PATH:', error);
      }

      addNodePath(path.join(process.cwd(), 'node_modules'));
      if (process.env.NODE_PATH) {
        process.env.NODE_PATH.split(path.delimiter)
          .filter(Boolean)
          .forEach(entry => addNodePath(entry));
      }

      const environmentVars: Record<string, string> = {
        PATH: envPath,
      };
      if (nodePathEntries.size > 0) {
        environmentVars.NODE_PATH = Array.from(nodePathEntries).join(path.delimiter);
      }

      // Don't pass the command - let it start an interactive shell
      // Then we'll write the command to the terminal
      const { sessionId, terminalId, streamId } = await startSetupTerminalSession({
        terminalService: activeTerminalService,
        workingDirectory: os.homedir(),
        environment: environmentVars,
      });

      // Write the command to the terminal after a brief delay
      setTimeout(() => {
        try {
          activeTerminalService.writeToTerminal(terminalId, `${command}\n`);
        } catch (writeError) {
          console.warn('⚠️ [Setup] Failed to send provider login command to terminal:', writeError);
        }
      }, 500);

      res.json({
        success: true,
        data: {
          sessionId,
          terminalId,
          streamId,
          command,
          provider: providerId,
        },
      });
    } catch (error) {
      console.error('❌ [Setup] Failed to start provider login terminal:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to start provider login',
      });
    }
  };
  router.post('/providers/:providerId/login-terminal', launchProviderLoginHandler);
  registerRoute('POST', '/providers/:providerId/login-terminal', launchProviderLoginHandler);

  function buildSummary(descriptors: ProviderDescriptor[], thirdPartyConfigs: any[]) {
    const configMap = new Map<string, any>();
    thirdPartyConfigs.forEach(provider => {
      configMap.set(normalizeProviderId(provider.id), provider);
    });

    const providers = descriptors.map(descriptor => {
      if (descriptor.type === 'third-party') {
        const providerConfig = configMap.get(descriptor.id);
        const status = providerConfig?.status ?? 'disconnected';
        const isConnected = status === 'connected';
        return {
          providerId: descriptor.id,
          providerName: descriptor.displayName,
          type: descriptor.type,
          requiresAuth: true,
          status: {
            isConfigured: isConnected,
            isAuthenticated: isConnected,
            lastChecked: providerConfig?.updatedAt
              ? new Date(providerConfig.updatedAt)
              : new Date(),
            details: {
              status,
              url: providerConfig?.url,
              connectionType: providerConfig?.connectionType,
            },
          },
        };
      }

      return {
        providerId: descriptor.id,
        providerName: descriptor.displayName,
        type: descriptor.type,
        requiresAuth: descriptor.requiresAuth ?? false,
        status: {
          isConfigured: true,
          isAuthenticated: true,
          lastChecked: new Date(),
          details: {
            status: 'Available',
          },
        },
      };
    });

    const configuredProviders = providers.filter(p => p.status.isConfigured).length;
    const authenticatedProviders = providers.filter(p => p.status.isAuthenticated).length;

    return {
      totalProviders: providers.length,
      configuredProviders,
      authenticatedProviders,
      failedProviders: providers.filter(p => p.status.details.status === 'error').length,
      lastChecked: new Date(),
      providers,
    };
  }

  async function getDescriptors(): Promise<ProviderDescriptor[]> {
    return toolsProviderService.listProviders();
  }

  const getProvidersSummaryHandler = async (_req: Request, res: Response) => {
    try {
      const [descriptors, thirdPartyConfigs] = await Promise.all([
        getDescriptors(),
        thirdPartyService.listProviders(),
      ]);

      const summary = buildSummary(descriptors, thirdPartyConfigs);
      res.json({ success: true, data: summary });
    } catch (error) {
      console.error('Failed to get provider setup status:', error);
      res.status(500).json({ success: false, error: 'Failed to retrieve provider setup status' });
    }
  };
  router.get('/providers', getProvidersSummaryHandler);
  registerRoute('GET', '/providers', getProvidersSummaryHandler);

  const listAvailableProvidersHandler = async (_req: Request, res: Response) => {
    try {
      const descriptors = await getDescriptors();
      res.json({
        success: true,
        data: {
          providers: descriptors.map(descriptor => ({
            id: descriptor.id,
            name: descriptor.displayName,
            type: descriptor.type,
            requiresAuth: descriptor.requiresAuth ?? false,
          })),
          total: descriptors.length,
        },
      });
    } catch (error) {
      console.error('Failed to get available providers:', error);
      res.status(500).json({ success: false, error: 'Failed to retrieve available providers' });
    }
  };
  router.get('/providers/available', listAvailableProvidersHandler);
  registerRoute('GET', '/providers/available', listAvailableProvidersHandler);

  const getProviderHandler = async (req: Request, res: Response) => {
    try {
      const { providerId } = req.params;
      const descriptors = await getDescriptors();
      const descriptor = descriptors.find(d => d.id === normalizeProviderId(providerId));

      if (!descriptor) {
        res.status(404).json({ success: false, error: `Provider '${providerId}' not found` });
        return;
      }

      const thirdPartyConfigs = await thirdPartyService.listProviders();
      const summary = buildSummary([descriptor], thirdPartyConfigs);
      res.json({ success: true, data: summary.providers[0] });
    } catch (error) {
      console.error(`Failed to get setup status for provider ${req.params.providerId}:`, error);
      res.status(500).json({ success: false, error: 'Failed to retrieve provider setup status' });
    }
  };
  router.get('/providers/:providerId', getProviderHandler);
  registerRoute('GET', '/providers/:providerId', getProviderHandler);

  const initiateProviderHandler = async (req: Request, res: Response) => {
    try {
      const { providerId } = req.params;
      const result = await toolsProviderService.initiateOAuth(providerId);
      res.json({ success: true, data: result });
    } catch (error) {
      console.error(`Failed to initiate setup for provider ${req.params.providerId}:`, error);
      res.status(500).json({ success: false, error: 'Failed to initiate provider setup' });
    }
  };
  router.post('/providers/:providerId/initiate', initiateProviderHandler);
  registerRoute('POST', '/providers/:providerId/initiate', initiateProviderHandler);

  const completeProviderHandler = async (req: Request, res: Response) => {
    try {
      const { code, state } = req.body;
      if (typeof code !== 'string' || typeof state !== 'string') {
        res.status(400).json({ success: false, error: 'code and state are required' });
        return;
      }

      const result = await toolsProviderService.completeOAuth(code, state);
      res.json({ success: true, data: result });
    } catch (error) {
      console.error(`Failed to complete setup for provider ${req.params.providerId}:`, error);
      res.status(500).json({ success: false, error: 'Failed to complete provider setup' });
    }
  };
  router.post('/providers/:providerId/complete', completeProviderHandler);
  registerRoute('POST', '/providers/:providerId/complete', completeProviderHandler);

  const resetProviderHandler = async (req: Request, res: Response) => {
    try {
      const { providerId } = req.params;
      await toolsProviderService.removeProvider(providerId);
      res.json({ success: true });
    } catch (error) {
      console.error(`Failed to reset setup for provider ${req.params.providerId}:`, error);
      res.status(500).json({ success: false, error: 'Failed to reset provider setup' });
    }
  };
  router.post('/providers/:providerId/reset', resetProviderHandler);
  registerRoute('POST', '/providers/:providerId/reset', resetProviderHandler);

  const getProviderWizardHandler = async (req: Request, res: Response) => {
    try {
      const { providerId } = req.params;
      const descriptor = (await getDescriptors()).find(
        d => d.id === normalizeProviderId(providerId)
      );
      if (!descriptor) {
        res.status(404).json({ success: false, error: `Provider '${providerId}' not found` });
        return;
      }

      res.json({
        success: true,
        data: {
          providerId: descriptor.id,
          steps: [
            {
              id: 'authorize',
              title: 'Authorize Provider',
              description: 'Connect your account to enable tools.',
            },
            {
              id: 'verify',
              title: 'Verify Connection',
              description: 'Confirm the provider is reachable.',
            },
          ],
        },
      });
    } catch (error) {
      console.error(`Failed to get setup wizard for provider ${req.params.providerId}:`, error);
      res.status(500).json({ success: false, error: 'Failed to retrieve setup wizard flow' });
    }
  };
  router.get('/providers/:providerId/wizard', getProviderWizardHandler);
  registerRoute('GET', '/providers/:providerId/wizard', getProviderWizardHandler);

  const validateWizardStepHandler = async (_req: Request, res: Response) => {
    res.json({ success: true, data: { isValid: true } });
  };
  router.post('/providers/:providerId/wizard/:stepId/validate', validateWizardStepHandler);
  registerRoute(
    'POST',
    '/providers/:providerId/wizard/:stepId/validate',
    validateWizardStepHandler
  );

  const guidedInstructionsHandler = async (req: Request, res: Response) => {
    try {
      const { providerId } = req.params;
      const descriptor = (await getDescriptors()).find(
        d => d.id === normalizeProviderId(providerId)
      );
      if (!descriptor) {
        res.status(404).json({ success: false, error: `Provider '${providerId}' not found` });
        return;
      }

      res.json({
        success: true,
        data: {
          instructions: `Connect ${descriptor.displayName} by authorizing the integration and verifying access.`,
          context: req.body || {},
        },
      });
    } catch (error) {
      console.error(
        `Failed to generate guided instructions for provider ${req.params.providerId}:`,
        error
      );
      res.status(500).json({ success: false, error: 'Failed to generate guided instructions' });
    }
  };
  router.post('/providers/:providerId/guided-instructions', guidedInstructionsHandler);
  registerRoute('POST', '/providers/:providerId/guided-instructions', guidedInstructionsHandler);

  console.log('✅ [Setup] Setup router created with all routes registered');
  console.log(`📋 [Setup] Router stack length: ${(router as any).stack?.length || 'unknown'}`);

  return router;
}
