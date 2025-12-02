/**
 * Bootstrap script generation for system dependency installation.
 * Extracted from setup-router.ts to reduce file size.
 */

import * as os from 'os';
import * as path from 'path';

interface SystemDependencyDefinition {
  id: string;
  name: string;
  description: string;
  checkCommand: string;
  installerScript?: string | null;
  required: boolean;
  fallbackPaths?: string[];
}

const DEFAULT_BIN_CANDIDATES = [
  '/usr/local/bin',
  '/opt/podman/bin',
  '/opt/homebrew/bin',
  path.join(os.homedir(), '.aglit-ai', 'bin'),
  path.join(os.homedir(), '.local', 'bin'),
];

const buildExecutableCandidates = (binaryName: string, extras: string[] = []): string[] => {
  const candidates = new Set<string>();
  for (const prefix of DEFAULT_BIN_CANDIDATES) {
    candidates.add(path.join(prefix, binaryName));
  }
  extras.forEach(extra => {
    if (extra) candidates.add(extra);
  });
  return Array.from(candidates);
};

export const SYSTEM_DEPENDENCY_DEFINITIONS: SystemDependencyDefinition[] = [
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

export { DEFAULT_BIN_CANDIDATES, buildExecutableCandidates };
export type { SystemDependencyDefinition };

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

function buildBootstrapSections(): string {
  return SYSTEM_DEPENDENCY_DEFINITIONS.map(buildBootstrapSection).filter(Boolean).join('\n\n');
}

export function buildDependencyBootstrapScript(options: {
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
IFS=$'\\n\\t'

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
  printf "\\n%s %s\\n" "$LOG_PREFIX" "$1"
}

function info() {
  printf "%s    %s\\n" "$LOG_PREFIX" "$1"
}

function warn() {
  printf "%s ⚠️  %s\\n" "$LOG_PREFIX" "$1"
}

function success() {
  printf "%s ✅ %s\\n" "$LOG_PREFIX" "$1"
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
