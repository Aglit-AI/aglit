# Development Watch System

## Overview

The Enterprise Desktop application now includes a comprehensive development watch system that ensures all packages stay in sync automatically. The system manages dependencies between packages and rebuilds/restarts services when code changes.

## Quick Start

```bash
# Start comprehensive development with all watchers
npm run dev

# Alternative: Legacy development mode (less comprehensive)
npm run dev:legacy
```

## Bundled Runtime Ports

The packaged desktop build now reads bundled-specific port overrides from `.env` so it can run alongside the watch mode without collisions. By default each bundled port is offset by +100:

- `SERVER_PORT_BUNDLED`
- `VITE_API_PORT_BUNDLED`
- `VITE_API_BASE_URL_BUNDLED`
- `VITE_WEB_APP_PORT_BUNDLED`
- `VITE_DESKTOP_APP_PORT_BUNDLED`

Adjust these values if your local environment already uses the defaults.

Packaged builds also stage the MCP standalone server to `~/.aglit-ai/runtime/mcp-stdio-server.js` so the app can find it even when macOS translocates the `.app` bundle.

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

The development watch script (`scripts/dev-watch.js`) follows this sequence:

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
npm run dev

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
npm run dev:desktop    # Desktop app only
npm run dev:web        # Web app only
npm run dev:cli        # CLI only
```

### Build Commands
```bash
# Build all packages
npm run build

# Build specific packages
npm run build:types
npm run build:api
npm run build:desktop
npm run build:web
npm run build:cli
```

## Troubleshooting

### TypeScript Compilation Errors

**Problem**: "Property 'X' does not exist on type 'Y'"
**Solution**:
1. Check if types package built successfully
2. Run `npm run build --workspace=@aglit-ai/types`
3. Restart development watch: `npm run dev`

### Port Conflicts

**Problem**: "Port 8081 is already in use"
**Solution**:
1. Stop all development processes: `Ctrl+C`
2. Kill any orphaned processes: `pkill -f "electron\|vite\|nodemon"`
3. Restart: `npm run dev`

### Stale Build Artifacts

**Problem**: Changes not reflected despite watching
**Solution**:
1. Clean all build outputs: `npm run clean` (if available)
2. Force rebuild: `rm -rf packages/*/dist*`
3. Restart development: `npm run dev`

### File System Watching Limits

**Problem**: "ENOSPC: System limit for number of file watchers reached"
**Solution** (Linux):
```bash
echo fs.inotify.max_user_watches=524288 | sudo tee -a /etc/sysctl.conf
sudo sysctl -p
```

## Script Details

### Development Watch Script (`scripts/dev-watch.js`)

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
- Use "Run npm script" configurations for `npm run dev`

## Best Practices

### Development Workflow
1. **Start Development**: Always use `npm run dev` for full watching
2. **Make Changes**: Edit files normally - watchers handle rebuilds
3. **Monitor Output**: Watch for TypeScript errors in terminal
4. **Test Changes**: Use browser/Electron app to verify changes
5. **Commit**: Stop watchers before committing large changes

### Performance Tips
- **Close Unused Apps**: Stop desktop app if only working on web
- **Use Specific Commands**: Use `npm run dev:web` for frontend-only work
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
