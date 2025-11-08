# Claude Code Notes

## Important Development Guidelines

### DO NOT RUN `npm run build` DURING DEVELOPMENT

**CRITICAL**: The app uses Hot Module Reloading (HMR) for development. Running `npm run build` during development will crash the running application.

- Code changes are automatically picked up by HMR
- Only build when explicitly requested by the user
- Building is only needed for production deployments or testing production builds

### Development Workflow

1. Make code changes
2. Changes are automatically reloaded via HMR
3. Test changes in the running app
4. User will explicitly ask for build if needed

---

## End-to-end Tests Use Real Servers

- Playwright/Jest suites in `tests/e2e` launch the full Electron app and HTTP/remote-access servers.
- **Never mock** the backend or tool providers inside those tests. They must exercise the same network flows users see (e.g. remote chat at `http://localhost:<REMOTE_ACCESS_PORT>`).
- If you need the app to behave differently for a test, gate it behind an environment variable (set in the test harness) rather than stubbing code paths. For example, the remote-chat e2e enables `AGLIT_ALLOW_LOCAL_REMOTE_CHAT=1` so localhost runs can bypass the Cloudflare security checks without affecting production builds.
- Keep this in mind when adding remote chat scenarios: the tests depend on the real SSE streams and persisted snapshots coming from the running desktop app.
- Remote chat terminal coverage lives in `tests/e2e/remote-chat-terminal-stream.spec.ts`; run it with `npx playwright test tests/e2e/remote-chat-terminal-stream.spec.ts`. The harness sets `APP_DOMAIN=localhost` and `AGLIT_ALLOW_LOCAL_REMOTE_CHAT=1` so the page can load without Cloudflare.

---

## MCP Stdio Server Architecture

The MCP stdio server (`packages/desktop-app/api/src/standalone/mcp-stdio-server.ts`) acts as a bridge between Claude Desktop and the desktop app's HTTP API.

### Architecture Decision: HTTP-Only Mode

**The MCP stdio server ALWAYS uses HTTP endpoints** - it does NOT initialize services locally.

**Previous Architecture (Removed):**
- Had `USE_LOCAL_SERVICES` mode that initialized all services via `initializeCliEnvironment()`
- Duplicated service initialization (AgentManagementService, ToolsProviderService, etc.)
- Caused confusion about which instance of services was being used

**Current Architecture:**
```
Claude Desktop (stdio MCP protocol)
    ↓
MCP Stdio Server (mcp-stdio-server.ts)
    ↓ HTTP requests
Desktop App Backend (http://localhost:49117)
    ↓ Service calls
Services (AgentManagementService, ToolsProviderService, etc.)
    ↓ IPC bridge (for desktop capture)
Electron Main Process (desktopCapturer API)
```

**Key Points:**
- MCP stdio server is a thin HTTP client - NO service initialization
- All business logic handled by the desktop app's HTTP endpoints
- IPC-only functionality (like `desktopCapturer`) is accessed via HTTP → backend uses IPC internally
- Desktop capture streaming uses SSE (Server-Sent Events) from provider-invocation-router

**Benefits:**
- Single source of truth for service instances
- Simpler debugging (only one set of services running)
- Desktop app controls all state and lifecycle
- IPC functionality automatically available via existing HTTP/IPC bridge

---

## Desktop Streaming Implementation

The desktop streaming feature uses Electron's desktopCapturer API to stream native macOS application windows.

### Key Components

- **DesktopCapturerService**: Core service for window capture (uses `desktopCapturer.getSources()` with thumbnails)
- **Pattern-based app detection**: Tool names are mapped to app names via patterns
- **SSE streaming**: Desktop frames sent via Server-Sent Events

### Supported Apps

- Calendar
- Messages
- Mail
- Contacts
- Notes
- Reminders
- Photos

### Adding New Apps

Add patterns to `TOOL_APP_MAPPING` in `provider-invocation-router.ts`:

```typescript
{ patterns: ['_your_tool_pattern'], appName: 'YourApp' }
```

---

## Terminal Service Implementation

### Terminal Session Management

Terminal sessions track operations with a `pendingOperations` counter to prevent race conditions.

**Key Implementation (terminal-service.ts):**
- `pendingOperations` counter incremented when operations start
- Decremented when operations complete (success or error)
- `closeSession()` throws error if `pendingOperations > 0`
- Prevents closing sessions while commands are running

**Session Liveness:**
- `hasLiveSession()` verifies actual backend (PTY/container/process) is running
- Automatically marks sessions as inactive if backend is dead
- Prevents showing "active" sessions that can't receive events

**Files:**
- `packages/desktop-app/api/src/services/core/terminal-service.ts` (line 2912: hasLiveSession)
- `packages/desktop-app/api/src/services/tool/first-party-providers/terminal/tools/close-terminal.ts`

### PTY Terminal Input

**Headless vs Visible Sessions:**
- Both headless and visible sessions use PTY backends for command execution
- "Headless" means no visible terminal window, but PTY still runs in background
- All unrestricted sessions get a PTY initialized at creation (line 1014)

**CRITICAL**: PTY (Pseudo-Terminal) terminals require `\r` (carriage return) to execute commands, NOT `\n` (newline).

- When you press Enter in a terminal, it sends `\r` (ASCII 13)
- `\n` (newline, ASCII 10) only moves the cursor to the next line but doesn't execute
- The `terminal_type` tool descriptions specify to use `\r` for command execution

**Output Capture:**
- `terminal_file_write` overwrites entire files with new content (UTF-8)
- `terminal_file_update` replaces specific line ranges with new content
- Use `terminal_type` to send commands/keystrokes (include `\n` for Enter)
- `terminal_type` waits 1 second for output after `\r`
- For long-running commands (find, grep on large dirs), use `view_terminal` after a delay
- The tool response guides users to use `view_terminal` for commands with no immediate output

**Escape sequences:**
- `\r` - Execute command (press Enter)
- `\n` - Newline (doesn't execute)
- `\t` - Tab
- `\x03` - Ctrl+C
- `\x04` - Ctrl+D

**Files:**
- `packages/desktop-app/api/src/services/tool/first-party-providers/terminal/tools/type-tool.ts`
- `packages/desktop-app/api/src/services/core/terminal-service.ts` (line 2461: wait time)

---

## macOS Notarization and Code Signing

### Debugging Notarization Failures

When a notarization fails with "Invalid" status, use Apple's `notarytool` to retrieve detailed rejection logs:

```bash
xcrun notarytool log <NOTARIZATION_ID> \
  --apple-id developers@aglit.ai \
  --team-id 8DVJD3J343 \
  --password <APP_SPECIFIC_PASSWORD>
```

The app-specific password is stored in `packages/desktop-app/.env.local` as `APPLE_APP_SPECIFIC_PASSWORD`.

**Common Notarization Issues:**

1. **Unsigned vendor binaries** - Native libraries in `node_modules/**/vendor/` must be signed
   - Solution: Add signing logic to `after-pack.js` for vendor binaries
   - Platform filter to only sign macOS binaries (check for `darwin` in path)

2. **Non-macOS executables in package** - Apple rejects packages containing Linux/Windows binaries
   - Solution: Add exclusion patterns to `package.json` `files` array:
   ```json
   "!node_modules/**/vendor/*-linux-*/**",
   "!node_modules/**/vendor/*-win32-*/**",
   "!node_modules/**/vendor/ripgrep/*-linux/**",
   "!node_modules/**/vendor/ripgrep/*-win32/**"
   ```

3. **Unsigned native libraries in JAR files** - JNI libraries inside JAR files must be signed or excluded
   - Example: `jansi-2.4.1.jar` containing `libjansi.jnilib` for multiple architectures
   - Solution: Exclude unnecessary vendor directories like JetBrains plugins:
   ```json
   "!node_modules/**/vendor/claude-code-jetbrains-plugin/**"
   ```

### Vendor Binary Signing

The `after-pack.js` hook signs all vendor binaries with hardened runtime:

```javascript
// Sign each executable with hardened runtime
const signResult = spawnSync('codesign', [
  '--force',
  '--sign', 'Developer ID Application: Aglit AI, Inc. (8DVJD3J343)',
  '--options', 'runtime',
  '--timestamp',
  executable
]);
```

**Platform Filtering:**
- Only sign macOS binaries (filter by `darwin` in path or absence of `linux`/`win32`)
- This prevents signing errors for Linux/Windows binaries that shouldn't be in the package

**Verification:**
```bash
# Check if binary is signed
codesign -dv /path/to/binary

# Expected output includes:
# - TeamIdentifier=8DVJD3J343
# - Runtime Version=14.5.0
# - flags=0x10000(runtime)
```

**Files:**
- `packages/desktop-app/scripts/after-pack.js` (vendor signing logic)
- `packages/desktop-app/package.json` (vendor exclusion patterns)
- `packages/desktop-app/.env.local` (signing credentials)
