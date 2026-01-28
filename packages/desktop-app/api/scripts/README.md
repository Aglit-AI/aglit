# Python Environment Setup

This directory contains scripts for automatically setting up Python virtual environments for Aglit AI tools.

## Overview

Aglit AI tools that require Python dependencies (like Apple Calendar integration and text-to-speech) automatically manage their own isolated Python virtual environments. This ensures:

- **Zero manual setup** - Dependencies are installed automatically on first use
- **Isolation** - Each tool set has its own venv to prevent conflicts
- **Persistence** - Environments are stored in `~/.aglit-ai/python-venvs/<platform>/` and reused across sessions
- **Fast subsequent runs** - After initial setup, tools start immediately

## Environments

### 1. EventKit (`~/.aglit-ai/python-venvs/<platform>/eventkit/`)

**Purpose:** Apple Calendar and Contacts integration

**Dependencies:**
- `pyobjc-framework-EventKit` - Access to macOS EventKit framework
- `pyobjc-framework-Contacts` - Access to macOS Contacts framework

**Used by:**
- `p1_office` (tool: `app`, app: `calendar`, action: `list`) - List calendar events

**Setup:** Automatically created on first calendar tool use

### 2. Piper TTS (`~/.aglit-ai/python-venvs/<platform>/piper-tts/`)

**Purpose:** High-quality neural text-to-speech

**Dependencies:**
- `piper-tts` - Fast neural TTS engine
- Voice models (downloaded on-demand):
  - English: US male/female, GB male/female
  - Spanish: ES male/female
  - French: FR male/female
  - German: DE male/female
  - Default: `en_US-lessac-medium` (60MB)

**Used by:**
- `p1_system_speak` - Convert text to speech and play it

**Parameters:**
- `language`: en, es, fr, de
- `gender`: male, female
- `accent`: US, GB, ES, FR, DE
- `voice`: Direct selection (e.g., 'en-GB-female', 'fr-FR-male')

**Setup:** Automatically created on first TTS tool use

## Manual Setup

To pre-install all Python environments (recommended for bundling):

```bash

# Or directly
node packages/desktop-app/api/scripts/setup-python-deps.js
```

This is automatically run during `pnpm run build` for the @aglit-ai/api package.

## Environment Structure

Each virtual environment contains:

```
~/.aglit-ai/python-venvs/<platform>/<env-name>/
├── bin/               # (Scripts/ on Windows)
│   ├── python3          # Python interpreter
│   ├── pip              # Package installer
│   └── ...
├── lib/
│   └── python3.x/
│       └── site-packages/  # Installed packages
├── models/              # (piper-tts only) Voice models
│   ├── en_GB-alan-low.onnx
│   └── en_GB-alan-low.onnx.json
└── pyvenv.cfg          # Environment configuration
```

## Adding New Environments

To add a new Python-based tool:

1. Add environment definition to `setup-python-deps.js`:

```javascript
{
  name: 'my-tool',
  packages: ['package1', 'package2'],
  testImport: 'import package1',
  description: 'Tool description',
  postInstall: async (venvPython) => {
    // Optional: Additional setup steps
  }
}
```

2. Create a bridge module (e.g., `my-tool-bridge.ts`):

```typescript
import { spawn } from 'child_process';
import * as os from 'os';
import * as path from 'path';

const VENV_PYTHON = path.join(
  os.homedir(),
  '.aglit-ai',
  'python-venvs',
  process.platform,
  'my-tool',
  'bin',
  'python3'
);

async function ensureEnvironment(): Promise<void> {
  // Setup logic (similar to eventkit-bridge.ts or piper-bridge.ts)
}

export async function myToolFunction(args: any): Promise<Result> {
  await ensureEnvironment();
  // Use VENV_PYTHON to run Python code
}
```

3. Create the tool class and register it with the provider

## Troubleshooting

### Environment exists but is invalid

Delete the environment and it will be recreated:

```bash
rm -rf ~/.aglit-ai/python-venvs/<platform>/<env-name>
```

### Python not found

Ensure Python 3.8+ is installed:

```bash
python3 --version
```

On macOS, download the official installer from https://www.python.org/downloads/macos/ and run it (the dependency bootstrapper will also prompt you automatically).

### Permission errors

Ensure `~/.aglit-ai` directory is writable:

```bash
chmod -R u+w ~/.aglit-ai
```

## Performance

- **First run**: 30-60 seconds (venv creation + package installation)
- **Subsequent runs**: ~0.5 seconds (environment validation only)
- **Disk usage**: ~150MB per environment (varies by dependencies)

## Architecture

```
┌─────────────────┐
│   Tool (TS)     │
└────────┬────────┘
         │
         │ calls ensureEnvironment()
         ▼
┌─────────────────┐
│  Bridge (TS)    │ ← Manages Python venv
└────────┬────────┘
         │
         │ spawns
         ▼
┌─────────────────┐
│  Python Script  │ ← Runs in isolated venv
└─────────────────┘
         │
         │ interacts with
         ▼
┌─────────────────┐
│  System APIs    │ (EventKit, piper, etc.)
└─────────────────┘
```

Each bridge module:
1. Checks if venv exists and is valid
2. Creates venv if needed (one-time setup)
3. Installs dependencies (one-time)
4. Validates installation
5. Spawns Python process in venv
6. Handles communication via stdin/stdout/stderr
