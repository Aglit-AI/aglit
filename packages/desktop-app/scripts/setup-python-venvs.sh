#!/bin/bash
#
# Setup Python Virtual Environments
#
# IMPORTANT: All venvs MUST use Python 3.11 to match the bundled
# python-build-standalone version. Do NOT use system default Python.
#
# Usage:
#   ./scripts/setup-python-venvs.sh [venv-name]
#
# Examples:
#   ./scripts/setup-python-venvs.sh           # Setup all venvs
#   ./scripts/setup-python-venvs.sh whisper   # Setup only whisper venv
#

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLATFORM_RAW="$(uname -s | tr '[:upper:]' '[:lower:]')"
case "$PLATFORM_RAW" in
  darwin*) PLATFORM="darwin" ;;
  linux*) PLATFORM="linux" ;;
  msys*|mingw*|cygwin*) PLATFORM="win32" ;;
  *) PLATFORM="$PLATFORM_RAW" ;;
esac
VENVS_DIR="$SCRIPT_DIR/../python-venvs/$PLATFORM"

# CRITICAL: Must match PYTHON_VERSION in bundle-python.js
REQUIRED_PYTHON_VERSION="3.11"

# Find Python 3.11
find_python311() {
  # Try common locations
  for candidate in \
    "/opt/homebrew/bin/python3.11" \
    "/opt/homebrew/opt/python@3.11/bin/python3.11" \
    "/usr/local/bin/python3.11" \
    "python3.11" \
  ; do
    if command -v "$candidate" &>/dev/null; then
      version=$("$candidate" --version 2>&1 | grep -oE '3\.[0-9]+')
      if [[ "$version" == "3.11" ]]; then
        echo "$candidate"
        return 0
      fi
    fi
  done
  return 1
}

PYTHON311=$(find_python311) || {
  echo "ERROR: Python 3.11 not found!"
  echo ""
  echo "Install it with:"
  echo "  brew install python@3.11"
  echo ""
  echo "This is required because bundled Python is 3.11."
  exit 1
}

echo "Using Python: $PYTHON311"
$PYTHON311 --version

# Create venv with Python 3.11
create_venv() {
  local name="$1"
  local venv_path="$VENVS_DIR/$name"
  local bin_dir="bin"
  local python_bin="python"
  local pip_bin="pip"

  if [[ "$PLATFORM" == "win32" ]]; then
    bin_dir="Scripts"
    python_bin="python.exe"
    pip_bin="pip.exe"
  fi

  local python_path="$venv_path/$bin_dir/$python_bin"
  local pip_path="$venv_path/$bin_dir/$pip_bin"

  if [[ -d "$venv_path" ]]; then
    # Check if it's already Python 3.11
    if [[ -f "$venv_path/pyvenv.cfg" ]]; then
      current_version=$(grep "^version" "$venv_path/pyvenv.cfg" | cut -d= -f2 | tr -d ' ')
      if [[ "$current_version" == 3.11.* && -x "$python_path" && -x "$pip_path" ]]; then
        echo "  $name: Already Python 3.11 ($current_version)"
        return 0
      fi
      echo "  $name: Removing invalid venv (Python $current_version)"
      rm -rf "$venv_path"
    else
      echo "  $name: Removing invalid venv (missing pyvenv.cfg)"
      rm -rf "$venv_path"
    fi
  fi

  echo "  $name: Creating with Python 3.11..."
  $PYTHON311 -m venv "$venv_path"

  # Upgrade pip
  if [[ ! -x "$pip_path" ]]; then
    "$python_path" -m ensurepip --upgrade
  fi
  "$pip_path" install --quiet --upgrade pip
}

# Install packages for each venv
setup_whisper() {
  local venv_path="$VENVS_DIR/whisper"
  create_venv "whisper"

  echo "  whisper: Installing packages..."
  # Install mlx-whisper WITHOUT torch (it's declared as a dep but never imported at runtime).
  # We use --no-deps to skip torch (~386MB), then install the actual runtime deps explicitly.
  "$venv_path/bin/pip" install --quiet --no-deps mlx-whisper
  "$venv_path/bin/pip" install --quiet \
    "mlx>=0.11" \
    numba \
    numpy \
    tqdm \
    more-itertools \
    tiktoken \
    huggingface_hub \
    scipy
  echo "  whisper: Done"
}

setup_vision() {
  local venv_path="$VENVS_DIR/vision"
  create_venv "vision"

  echo "  vision: Installing packages..."
  "$venv_path/bin/pip" install --quiet \
    easyocr \
    opencv-python-headless \
    pillow \
    numpy \
    matplotlib \
    polars
  echo "  vision: Done"
}

setup_home_assistant() {
  local venv_path="$VENVS_DIR/home-assistant"
  create_venv "home-assistant"

  echo "  home-assistant: Installing packages (this takes a while)..."
  "$venv_path/bin/pip" install --quiet \
    homeassistant
  echo "  home-assistant: Done"
}

setup_eventkit() {
  local venv_path="$VENVS_DIR/eventkit"
  create_venv "eventkit"

  echo "  eventkit: Installing packages..."
  "$venv_path/bin/pip" install --quiet \
    pyobjc-framework-EventKit \
    pyobjc-framework-Contacts
  echo "  eventkit: Done"
}

# Main
echo "Setting up Python venvs with Python $REQUIRED_PYTHON_VERSION"
echo "Venvs directory: $VENVS_DIR"
echo ""

mkdir -p "$VENVS_DIR"

if [[ -n "$1" ]]; then
  # Setup specific venv
  case "$1" in
    whisper) setup_whisper ;;
    vision) setup_vision ;;
    home-assistant) setup_home_assistant ;;
    eventkit) setup_eventkit ;;
    *) echo "Unknown venv: $1"; exit 1 ;;
  esac
else
  # Setup all venvs
  setup_whisper
  setup_vision
  setup_home_assistant
  setup_eventkit
fi

echo ""
echo "Done! All venvs are now using Python $REQUIRED_PYTHON_VERSION"
