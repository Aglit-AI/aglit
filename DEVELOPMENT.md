# Development Watch System

## Overview

The Enterprise Desktop application now includes a comprehensive development watch system that ensures all packages stay in sync automatically. The system manages dependencies between packages and rebuilds/restarts services when code changes.

## Quick Start

```bash
# Start comprehensive development with all watchers
pnpm run dev
```

## Canonical development entry

Use `https://dev.aglit.ai/` through the existing private development gateway and
normal Console sign-in. See [private development access](docs/development/private-tailscale-dev-client.md)
for the original services, source/HMR transport and installed native-client limits.
Do not create another endpoint or change an existing device identity for validation.

## Legacy Windows-local hosted compatibility

Use the existing checkout and the approved `.env.development`, with device-specific overrides
in `.env.development.windows`. Do not copy production credentials, signing keys, or another
device's identity. Node and pnpm must be on `PATH`. The canonical `dev`, `dev:web`, and `dev:all`
commands use Node-based presets instead of POSIX environment assignments, so they work in PowerShell.

One-time setup, from elevated PowerShell **as the same Windows development user**:

```powershell
winget install --id FiloSottile.mkcert --exact --source winget
# Reopen PowerShell after installation so mkcert is on PATH.
pnpm run dev:setup-aglit-dev
```

Confirm the Windows trust prompt for the local mkcert authority created by this command.
Setup updates only the marked Aglit block in the Windows hosts file, installs the development
CA, generates a local certificate, and installs a persistent **loopback-only** portproxy from
`127.0.0.1:443` to `127.0.0.1:8788`. It starts Windows IP Helper, which owns this forwarding.
It does not alter production application ports, application identity, or signing configuration.
Repeated setup preserves a valid certificate/key pair belonging to the current local CA;
certificates missing required SANs or expiring within 30 days are regenerated. Conflicting
hosts entries, malformed managed markers, and unrelated HTTPS listeners fail explicitly.

Start the existing launcher from ordinary PowerShell:

```powershell
pnpm run dev:web
# Equivalent platform-dispatch entry, useful when diagnosing package script execution:
node scripts/dev/dev.js
```

The Windows launcher starts the runtime API, shared renderer, hosted web renderer, and local
Public API workers/HTTPS proxy. Reuse requires the expected executable and service entrypoint,
runtime port pairing or Vite configuration, and service-specific HTTP readiness. Workerd listeners
must descend from the same local hosted supervisor that owns the HTTPS proxy. Merely mentioning
the checkout in a command line or accepting a TCP connection is not sufficient. The launcher
refuses partial or unrelated listeners and never performs blanket port cleanup. It does not
open Windows Terminal panes, boot a simulator, or restart the packaged production application.
Ctrl+C stops only child process trees created by that launcher; reused services remain running.
Runtime port overrides use `AGLIT_LOCAL_DESKTOP_RUNTIME_PORT` and
`AGLIT_LOCAL_REMOTE_ACCESS_PORT`; otherwise approved file values and then 55217/55218 apply.
Ambient application `SERVER_PORT`/`PORT` values inherited from the packaged bridge do not select
the development runtime. Production-reserved ports 49117–49119 are rejected.

```mermaid
flowchart LR
  Browser[Chrome: https://console.aglit.app] --> Hosts[Windows hosts: 127.0.0.1]
  Hosts --> Forward[IP Helper loopback 443]
  Forward --> Proxy[Local TLS host proxy 8788]
  Proxy --> Worker[Local hosted workers 8787 / 8789]
  Worker --> Auth[Shared authentication and authorization]
  Auth --> Runtime[Development runtime 55217 / 55218]
  Proxy --> Web[Hosted web Vite 6173]
  Proxy --> Shared[Shared renderer Vite 5174]
```

The legacy Windows-local setup uses `https://console.aglit.app/` with its configured Google
account. Current product validation uses `https://dev.aglit.ai/` as described above.
These are distinct routing setups; replacing the hostname in a loopback hosts entry
does not migrate the private gateway. Neither setup bypasses authentication.
The app and device endpoints are the env values `AGLIT_APP_ORIGIN` and
`AGLIT_DEVICE_API_ORIGIN` (`https://{deviceId}-api.aglit.app` locally,
`https://{deviceId}-api.aglit.ai` in production). Code does not insert an `api-dev` hostname.
Windows hosts entries cover the fixed names in the setup script; they do **not** implement
wildcard DNS for arbitrary workspace/device subdomains. Use canonical scoped app routes rather
than assuming every `*.aglit.app` name resolves locally.

Recovery:

- If Chrome reaches a public host, rerun setup and check for a conflicting hosts entry or DNS
  policy. The setup flushes Windows DNS and requires console.aglit.app to resolve only to loopback.
- If TLS is rejected, rerun setup as the same user and inspect the local CA trust prompt. Never
  disable certificate checking or copy another machine's CA private key.
- If port 443 is absent, rerun elevated setup to check the existing portproxy and start IP Helper.
  Do not replace an unrelated mapping or stop another service to acquire the port.
- If startup reports a partial stack, inspect that owner's logs and let it recover. No existing
  runtime is killed automatically. Missing hosted services must be healthy before UI proof counts.
- Keep the packaged application and existing development API running during recovery. A blank
  renderer, sign-in screen alone, or a listening port does not prove authenticated product readiness.

## Runtime Environment Defaults

Environment defaults now live in `.env.development` (watch mode) and `.env.production` (bundled build, offset by +100 to avoid collisions). The Vite renderer build and the Electron main process automatically load the appropriate file, so update those when you need to change ports for either mode.

Packaged builds now keep the MCP standalone server inside the app bundle (`dist-electron/desktop-app/standalone/mcp-stdio-server.js`), and `PathManager.getMCPStandalonePath()` resolves it directly without copying anything into the user data directory.

## Architecture

### Dependency Chain

The watch system respects package dependencies:

1. **Types Package** (`@aglit-ai/types`) - Foundation
   - Contains shared TypeScript definitions and utilities
   - **Dependencies**: None
   - **Watch**: TypeScript compiler in watch mode
   - **Dependents**: All other packages

3. **Desktop App** (`@aglit-ai/desktop-app`) - Electron Application
   - Contains Electron main process and packaging
   - **Dependencies**:  `@aglit-ai/types`
   - **Watch**: Nodemon with TypeScript compilation and Electron restart

4. **Web App** (`@aglit-ai/web-app`) - React Frontend
   - Contains React frontend for web deployment
   - **Dependencies**: `@aglit-ai/types`
   - **Watch**: Vite development server with HMR


### Build Sequence

The development watch script (`scripts/dev/dev-watch.js`) follows this sequence:

1. **Initial Build Phase**:
   ```
   📦 Build @aglit-ai/types (foundation)
   ```

2. **Watch Phase**:
   ```
   🔍 Start @aglit-ai/types watcher
   ⏱️  Wait 2 seconds for stability
   ⏱️  Wait 2 seconds for stability
   🚀 Start @aglit-ai/desktop-app
   🌐 Start @aglit-ai/web-app
   📱 Start @aglit-ai/cli
   ```

## Features

### ✅ Automatic Dependency Management
- Types package builds first before dependents
- API package builds after types are ready
- Applications start only after dependencies are built

### ✅ Real-time Synchronization
- File changes in types trigger rebuilds in API and apps
- TypeScript compilation errors appear immediately
- No stale compiled code issues

### ✅ Graceful Shutdown
- `Ctrl+C` stops all watchers cleanly
- Proper process cleanup prevents orphaned processes
- Colored output for easy monitoring

### ✅ Intelligent Filtering
- Reduces verbose TypeScript watch output
- Shows only errors and important status messages
- Labeled output for each package/service

## Usage Examples

### Standard Development
```bash
# Start everything with comprehensive watching
pnpm run dev

# Output:
# 🚀 Starting Development Watch with Dependency Management
# 📦 Step 1: Building types package...
# 🔧 Step 2: Building API package...
# 🎯 Step 3: Starting watchers...
# ✅ All watchers started successfully!
```

### Package-Specific Development
```bash
# Work on specific packages
pnpm run dev:desktop-only # Desktop app only
pnpm run dev:web        # Web app only
```

### Build Commands
```bash
# Build the desktop app
pnpm run build

# Build specific packages
pnpm --dir packages/types run build
pnpm run build
pnpm --dir packages/web-app run build
pnpm --dir packages/cli run build
```

## Troubleshooting

### TypeScript Compilation Errors

**Problem**: "Property 'X' does not exist on type 'Y'"
**Solution**:
1. Check if types package built successfully
2. Run `pnpm run build --workspace=@aglit-ai/types`
3. Restart development watch: `pnpm run dev`

### Port Conflicts

**Problem**: "Port 8081 is already in use"
**Solution**:
1. Identify the exact listener, process tree, and owning task before taking action.
2. Reuse a healthy compatible service. Preserve another task's services and coordinate with its owner when incompatible.
3. Stop only a process tree you started, preferably with `Ctrl+C` in its owning terminal. Retry the existing launcher after that specific conflict is resolved.

### Stale Build Artifacts

**Problem**: Changes not reflected despite watching
**Solution**:
1. Inspect the affected package's watcher output and determine which generated artifact is stale.
2. Run the smallest documented rebuild for that package, preserving concurrent source changes and generated outputs owned by other tasks.
3. If cleanup is genuinely necessary, coordinate ownership first and remove only the confirmed stale artifact. Never delete all package dist directories or perform workspace-wide cleanup to recover one watcher.

### File System Watching Limits

**Problem**: "ENOSPC: System limit for number of file watchers reached"
**Solution** (Linux):
```bash
echo fs.inotify.max_user_watches=524288 | sudo tee -a /etc/sysctl.conf
sudo sysctl -p
```

## Script Details

### Development Watch Script (`scripts/dev/dev-watch.js`)

The core orchestration script that:
- Manages dependency-aware startup sequence
- Provides colored output for easy monitoring
- Handles graceful shutdown of all processes
- Filters verbose TypeScript compiler output
- Ensures proper process cleanup

### Key Features:
- **Colored Output**: Each service has distinct colors
- **Error Handling**: Failed builds stop the process
- **Process Management**: Tracks all child processes
- **Signal Handling**: Responds to `Ctrl+C` properly

## Integration with IDEs

### VS Code
The watch system works seamlessly with VS Code:
- TypeScript errors appear in Problems panel
- File changes trigger immediate rebuilds
- Integrated terminal shows watch output

### WebStorm/IntelliJ
- Enable "Compile TypeScript to JavaScript" in File Watchers
- Disable conflicting watchers to avoid double-compilation
- Use "Run npm script" configurations for `pnpm run dev`

## Best Practices

### Development Workflow
1. **Start Development**: Always use `pnpm run dev` for full watching
2. **Make Changes**: Edit files normally - watchers handle rebuilds
3. **Monitor Output**: Watch for TypeScript errors in terminal
4. **Test Changes**: Use browser/Electron app to verify changes
5. **Commit**: Stop watchers before committing large changes

### Performance Tips
- **Close Unused Apps**: Stop desktop app if only working on web
- **Use Specific Commands**: Use `pnpm run dev:web` for frontend-only work
- **Monitor Resources**: Watch CPU/memory usage with many watchers

### Code Quality
- **Fix TypeScript Errors Immediately**: Don't let them accumulate
- **Use Incremental Builds**: Watchers are optimized for incremental compilation
- **Test Across Packages**: Changes in types affect all dependents

## Migration Notes

### From Old System
The new system replaces:
- Manual package building before development
- Separate terminal windows for each service
- Inconsistent startup sequences
- Missing dependency management

### Benefits
- **Reduced Setup Time**: Single command starts everything
- **Eliminated Sync Issues**: Automatic dependency management
- **Better Developer Experience**: Clear, colored output
- **Fewer Errors**: Proper startup sequence prevents race conditions

This comprehensive watch system ensures that all packages stay synchronized during development, eliminating the common issues of stale builds and missing dependencies.
