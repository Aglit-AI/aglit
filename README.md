# Aglit AI Desktop App ![Coverage](https://img.shields.io/badge/coverage-7.58%25-red.svg) ![Tests](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/Aglit-AI/monorepo/master/.github/badges/tests.json)

A desktop application with MCP (Model Context Protocol) tools that integrates with Google APIs for real email, calendar, and file management. Supports both local and secure remote MCP server hosting for AI platform testing.

## 🚀 How It Works

This is a **proper desktop application** that ships with built-in OAuth credentials. Users don't need to create their own Google Cloud projects - the app includes everything needed for API access.

### OAuth Architecture

- **Single OAuth Client**: Ships with built-in Desktop OAuth credentials for all users
- **PKCE Security**: Uses Proof Key for Code Exchange for secure authentication  
- **Localhost Redirects**: Desktop apps automatically support localhost redirects
- **Real APIs**: Actual Gmail, Calendar, and Drive API integration (not demo mode)

### User Experience

1. User opens the app
2. Tries to send an email: "send email to john@example.com"
3. OAuth popup appears with real Google consent screen
4. User grants permission to "aglit"
5. Email is actually sent via Gmail API
6. Success! No setup required.

## 🔧 Technical Stack

- **Frontend**: React + TypeScript + Electron
- **Backend**: Node.js MCP server with Express
- **LLM**: Ollama (Gemma 3 model) 
- **APIs**: Google Gmail/Calendar/Drive APIs
- **Auth**: OAuth 2.0 Desktop flow with PKCE

## 📦 Setup & Run

```bash
# Install dependencies
npm install

# Start MCP server (in one terminal)
node simple-mcp-server.js

## 🧪 Testing

- **IPC Harness (fast unit-level checks)**  
  ```
  pnpm run test --workspace=@aglit-ai/desktop-app -- --runTestsByPath tests/ipc/tools-provider.test.ts tests/ipc/agent-management.test.ts
  ```

- **Automation toolchain**
  Use the first-party browser and desktop tools to steer the packaged desktop app:
  1. `p1_desktop_app` – launch and focus desktop applications.
  2. `p1_browser_execute_javascript`, `p1_desktop_input` (action=click/type) – drive the renderer UI.
  3. `p1_browser_view_logs` – view browser console logs.

# Start the app (in another terminal)
pnpm run dev
```

### Native Windows hosted development

Use `https://dev.aglit.ai/` for current product validation, through its existing private gateway and normal Console sign-in. See [private development access](docs/development/private-tailscale-dev-client.md). The Windows-local setup below is legacy compatibility guidance for existing installations; do not create a new legacy browser entry point for a development task.

From an elevated PowerShell, run `pnpm run dev:setup-aglit-dev` once to install the local CA, certificate, hosts records, and HTTPS forwarding. Configure Windows-specific overrides in `.env.development.windows` (for example `AGLIT_LOCAL_APP_HOSTNAME=console.aglit.app` and `AGLIT_LOCAL_DEV_DOMAIN_ROOT=aglit.app`), then run `pnpm run dev` and open `https://console.aglit.app/`. The Windows launcher keeps the dev profile and device identity separate from the packaged app even when started from an Aglit terminal. If packaged or another dev runtime owns the default ports, set `AGLIT_LOCAL_DESKTOP_RUNTIME_PORT`, `AGLIT_LOCAL_REMOTE_ACCESS_PORT`, `VITE_DESKTOP_APP_PORT`, and `AGLIT_LOCAL_APP_VITE_PORT` to free ports in the Windows override file; the launcher reuses healthy owned services and does not stop unrelated owners.

### Windows prerequisites (WSL)

Windows builds need to run inside WSL so native Node modules can compile:

1. From an elevated PowerShell prompt run `wsl --install` (enables WSL + installs Ubuntu) and reboot if asked.
2. Open Ubuntu, create your Linux user, then run `sudo apt update && sudo apt install -y build-essential python3 make g++ pkg-config` to get the toolchain (`node-pty` and similar packages call `make` during `npm install`).
3. Keep this repo inside the Linux filesystem (e.g., `/home/<you>/projects/monorepo`), then install Node via `nvm` and run `npm install` from the WSL terminal.

With those prerequisites in place the standard dependency/install steps work the same as on macOS/Linux.

### Linux prerequisites

Desktop automation and native modules rely on a few system packages:

1. Install build tools so `better-sqlite3`, `node-pty`, and RobotJS can compile:
   ```bash
   sudo apt update && sudo apt install -y build-essential python3 make g++ pkg-config
   # or the equivalent groupinstall on Fedora (`dnf groupinstall "Development Tools"`)
   ```
2. Add the RobotJS runtime dependencies plus window-control utilities (RobotJS is an optional dependency that pnpm installs automatically once these libs are available):
   ```bash
   sudo apt install -y libxtst-dev libpng++-dev wmctrl x11-xserver-utils
   # Fedora: sudo dnf install -y libXtst-devel libpng-devel wmctrl xrandr
   ```
   `wmctrl` enables window focusing/bounds control, and `xrandr` provides multi-display metadata.
3. Ensure Podman (or your chosen container backend) is installed; `pnpm run predev` now attempts to install Podman automatically via `apt`, `dnf`, `pacman`, or `zypper`, but you may install it manually if you prefer.

## 🔄 Development & Hot Module Replacement (HMR)

The app supports Hot Module Replacement for both the React frontend and Electron main process:

### Available Development Scripts

```bash
# Standard development (recommended)
pnpm run dev

# Enhanced HMR for Electron main process
pnpm run dev:hmr

# Separate Vite and Electron processes (for debugging)
pnpm run dev:separate

# Electron-only development (for main process changes)
pnpm run dev:electron
```

### HMR Behavior

- **React Components**: Changes to `src/` files trigger instant HMR
- **Electron Main Process**: Changes to `electron/` files trigger automatic restart
- **TypeScript Compilation**: Automatic compilation with `--watch` mode
- **Nodemon**: Watches `dist-electron/` for changes and restarts Electron

### Troubleshooting HMR

If HMR isn't working:

1. **Check TypeScript compilation**: Ensure `tsc -p tsconfig.electron.json --watch` is running
2. **Verify nodemon**: Check that nodemon is watching the correct directories
3. **Restart processes**: Use `Ctrl+C` to stop all processes and restart with `pnpm run dev`
4. **Clear cache**: Delete `dist-electron/` and restart

## 🔐 Security

- OAuth credentials are embedded in the app (standard for desktop apps)
- PKCE prevents authorization code interception
- Scopes are limited to necessary permissions only
- No credentials stored on external servers
- Datadog telemetry is production-only by default and redacts sensitive fields (emails, file paths, tokens/secrets) before upload
- Secure terminal profiles now default to container execution whenever read/write scopes are restricted. Inside the container we restrict `PATH` to the whitelisted command allowlist, so interactive terminals and agent-executed commands can only invoke the approved binaries. This replaces the previous macOS `sandbox-exec` approach, which proved unreliable on recent macOS builds. If Podman (or another configured container backend) is unavailable, launching a restricted profile will return a 503 so you can address the environment before continuing.

## 📱 Features

- **Email**: Send emails via Gmail
- **Calendar**: Create calendar events
- **Files**: Access Google Drive files
- **Chat**: AI-powered conversation with tool execution
- **OAuth**: Seamless authentication flow
- **Remote MCP**: Secure remote hosting for AI platform testing
- **Browser Automation**: Control web browsers remotely
- **Terminal Access**: Execute system commands securely

## 🌐 Remote Access Overview

Aglit AI supports secure remote access for both public chat experiences and authenticated Anywhere Access sessions (remote user chat). The architecture combines the desktop app, Cloudflare Workers, and OAuth verification to ensure only authorized users reach your agents.

### Remote Access Configuration

Remote access metadata lives in per-agent configuration files that track tunneling state, domains, and feature flags.

```
remote-access/
├── subdomain-mappings.json               # Global subdomain mapping template
├── source-verifier-agent.json            # Source verification agent config
├── executive-assistant.json                   # Executive assistant agent config
├── software-engineer-agent.json          # Software engineer (default) agent config
└── software-engineer-agent-claude.json   # Software engineer (Claude) agent config
```

Each agent configuration follows the `RemoteAccessMapping` interface:

```typescript
{
  "employeeId": string,
  "subdomainHash": string,
  "tunnelUrl": string,
  "tunnelPid": number | null,
  "tunnelStatus": 'starting' | 'running' | 'stopped' | 'failed',
  "domain": string,
  "enabled": boolean,
  "isActive": boolean,
  "createdAt": string,
  "updatedAt": string,
  "lastUsed": string | null,
  "userTier": 'free' | 'pro' | 'business' | 'enterprise'
}
```

These files live under `{userDataPath}/remote-access-{employeeId}.json` at runtime and are created automatically when remote access is enabled.

#### Infrastructure Provider Configuration

Remote networking is now driven by provider-agnostic configuration. Set the following environment variables (locally via `.env`, in production via your deployment system or CDK stacks) to match your infrastructure:

- `AGLIT_REMOTE_PROVIDER`: Logical provider identifier (`cloudflare`, `aws`, `gcp`, `custom`). Defaults to `cloudflare`.
- `AGLIT_REMOTE_DOMAIN`: Primary domain used for stable subdomains (e.g., `aglit.ai`).
- `DOMAIN`: Optional fallback domain (used when the specific remote variables are not set).
- `AGLIT_REMOTE_APP_HOST`: OAuth/UI host (defaults to `console.${AGLIT_REMOTE_DOMAIN}`).
- `AGLIT_REMOTE_MANAGEMENT_URL`: Base URL for the management API (defaults to `https://{appHost}/api`).
- `AGLIT_TUNNEL_PROVIDER`: Tunnel implementation (`trycloudflare`, `aws`, `gcp`, `custom`, `disabled`). Defaults to `trycloudflare` when tunnels are enabled.
- `AGLIT_TUNNEL_AUTO_INSTALL`: Set to `0` to skip automatic dependency installation for the tunnel binary.
- Feature toggles (all default to `true`):  
  - `AGLIT_REMOTE_ACCESS_ENABLED`  
  - `AGLIT_REMOTE_TUNNELS_ENABLED`  
  - `AGLIT_REMOTE_PUBLIC_CHAT_ENABLED`  
  - `AGLIT_REMOTE_USER_CHAT_ENABLED`  
  - `AGLIT_REMOTE_MCP_ENABLED`

Disabling a feature removes the associated routes/endpoints (for example, setting `AGLIT_REMOTE_PUBLIC_CHAT_ENABLED=0` returns a 503 response from the public chat router instead of attempting to proxy via a tunnel).

### Remote Access Agent Types

- **Browser Explorer** – Web automation and data extraction
- **Executive Assistant** – Email/calendar/document tooling
- **Web Development (Claude/Codex/Gemini)** – Full-stack coding assistants

### Anywhere Access (Remote User Chat)

```mermaid
sequenceDiagram
    participant Browser as Web App (console.aglit.ai)
    participant Worker as Cloudflare Remote Chat Worker
    participant KV as Worker KV
    participant Desktop as Desktop Remote Access Server
    participant Google as Google OAuth
    participant Agent as Agent Runtime

    Browser->>Browser: Read Google access token from local storage
    Browser->>Worker: GET /remote-access/user?employeeId=…\nHeaders: Authorization & X-Aglit-Authorization
    Worker->>Google: verifyGoogleToken(token)
    Google-->>Worker: Validated email + subject id
    Worker->>KV: Lookup user tunnel mapping
    KV-->>Worker: Tunnel URL + agent metadata
    Worker->>Desktop: Proxy GET /remote-access/user\nHeaders: cf-access-email + x-aglit-user-token
    Desktop->>Google: GET /userinfo (token)
    Google-->>Desktop: Verified user identity
    Desktop->>Desktop: Enforce user-level enableAnywhereAccess + email match
    Desktop-->>Worker: Rendered chat HTML
    Worker->>Browser: HTML + bootstrap script (stores __AGLIT_REMOTE_USER_TOKEN__)
    Browser->>Desktop: Subsequent REST/SSE calls to /remote-access/user/api/... (token headers forwarded automatically)
    Desktop->>Agent: Execute chat session/tool calls
    Agent-->>Desktop: Responses streamed back to browser via worker
```

Anywhere Access relies on Google OAuth tokens stored in the web app. Tokens are validated first at the worker, then re-verified by the desktop server before any agent interaction occurs. The bootstrap script ensures subsequent requests (API, SSE) include the bearer automatically.

### Public Chat Flow

```mermaid
sequenceDiagram
    participant Visitor as Browser (hash.aglit.ai)
    participant Desktop as Desktop Remote Access Server
    participant ApiKeys as API Key Service
    participant Agent as Agent Runtime

    Visitor->>Desktop: GET /chat on {agent}.aglit.ai
    Desktop->>Desktop: Verify remotePublicChatEnabled for agent
    alt API key required
        Visitor->>Desktop: POST /chat/session { apiKey }
        Desktop->>ApiKeys: Validate API key
        ApiKeys-->>Desktop: Key valid/invalid
        Desktop-->>Visitor: Session cookie or 401 prompt
    end
    Desktop-->>Visitor: Chat HTML (with injected agent config)
    Visitor->>Desktop: POST /provider-invocations/current/stream (optional)
    Desktop->>Agent: Execute chat/tool requests
    Agent-->>Desktop: Streaming events / responses
    Desktop-->>Visitor: SSE + updated chat UI
```

Public chats optionally require API keys and do not rely on Google OAuth. The desktop server handles session cookies and API key validation before rendering the chat bundle.

### Remote Access Security Highlights

- **RSA Keys** – Each desktop instance owns an RSA keypair used for deterministic subdomain generation and verification.
- **Cloudflare Tunnels** – The desktop app manages tunnel lifecycles and registers them with Cloudflare Workers.
- **MCP/Public Chat Isolation** – MCP requests and chat sessions are routed through separate security middleware.
- **Auditability** – All remote requests are logged with user context, agent ID, and purpose for monitoring.

Aglit’s remote access design keeps execution on the user’s machine while exposing agents through hardened, OAuth-protected entry points.

## 🔐 Security Architecture

### Multi-Layer Security Model

#### 1. OAuth 2.0 Authorization
- **Authorization Code Flow**: Standard OAuth flow with PKCE for security
- **User Consent**: Explicit permission required for each AI platform
- **Scoped Access**: Tokens limited to specific agents and tools
- **Revocable**: Users can revoke access at any time

#### 2. Agent Isolation
```typescript
// Each agent gets isolated URL namespace
https://user123.aglit.ai/agent-456/mcp  // Browser automation agent
https://user123.aglit.ai/agent-789/mcp  // Terminal access agent

// OAuth tokens scoped to specific agents
{
  "scope": "read:agent-456 execute:agent-456",
  "sub": "user123",
  "aud": "claude-desktop"
}
```

#### 3. Network Security
- **HTTPS Everywhere**: All communication encrypted with TLS 1.3
- **Certificate Pinning**: Tunnel validates SSL certificates
- **IP Allowlisting**: Optional restriction to known AI platform IPs
- **Rate Limiting**: Prevents abuse and DoS attacks

#### 4. Local Execution Safeguards
```typescript
// Tool execution security
class SecureToolExecution {
  async executeBrowserTool(params: any, userContext: UserContext) {
    // Validate user owns this agent
    if (!this.validateAgentOwnership(userContext.userId, params.employeeId)) {
      throw new Error('Unauthorized agent access');
    }

    // Sandbox browser sessions
    const session = await this.createIsolatedBrowserSession(userContext.userId);

    // Block dangerous URLs
    if (this.isDangerousUrl(params.url)) {
      throw new Error('URL blocked for security');
    }

    // Execute with resource limits
    return await session.navigate(params.url, {
      timeout: 30000,
      maxMemory: '512MB'
    });
  }
}
```

#### 5. Audit and Monitoring
- **Request Logging**: All API calls logged with timestamps and user context
- **Anomaly Detection**: Unusual patterns trigger alerts
- **Tool Usage Tracking**: Monitor which tools are executed and by whom
- **OAuth Event Logging**: Track authorization grants, revocations, and token usage

### Security Best Practices

#### For Users
1. **Review OAuth Permissions**: Carefully check what access you're granting
2. **Use Specific Agents**: Create separate agents for different use cases
3. **Regular Token Rotation**: Refresh OAuth tokens periodically
4. **Monitor Usage**: Check audit logs for unexpected activity
5. **Revoke Unused Access**: Remove AI platform access when not needed

#### For Developers
1. **Principle of Least Privilege**: Agents only get necessary tool access
2. **Input Validation**: All tool parameters validated before execution
3. **Resource Limits**: Tools execute with CPU/memory/time constraints
4. **Secure Defaults**: New agents start with minimal permissions
5. **Regular Security Updates**: Keep dependencies and tunnel service updated

### Threat Model and Mitigations

| Threat | Mitigation |
|--------|------------|
| **OAuth Token Theft** | Short-lived tokens, PKCE, secure storage |
| **Unauthorized Tool Access** | Agent-scoped tokens, ownership validation |
| **Malicious AI Platform** | User consent required, audit logging |
| **Network Interception** | End-to-end TLS encryption |
| **Local Privilege Escalation** | Sandboxed tool execution, resource limits |
| **Denial of Service** | Rate limiting, circuit breakers |
| **Data Exfiltration** | Tool output validation, size limits |

### Privacy Guarantees

- **Local Execution**: All tool operations happen on your local machine
- **No Data Storage**: aglit.ai proxy doesn't store tool results or user data
- **Encrypted Transit**: All communication encrypted in transit
- **User Control**: You control what tools are exposed and to whom
- **Transparent Logging**: Full audit trail of all remote access

## 🛠️ Build

```bash
pnpm run build
pnpm run package
```

This is how desktop applications should work - no complex setup, just install and use!

## 📝 Commit Message Conventions

All commits should follow these conventions to maintain a clear and consistent history:

### Format

```
<type>: <subject>

<body (optional)>

Co-Authored-By: aglit-assistant <244052252+aglit-assistant@users.noreply.github.com>
```

### Commit Types

- **feat**: New feature or capability
- **fix**: Bug fix
- **refactor**: Code restructuring without changing behavior
- **perf**: Performance improvements
- **test**: Adding or updating tests
- **docs**: Documentation changes
- **chore**: Maintenance tasks, dependencies, tooling
- **style**: Code style changes (formatting, etc.)
- **ci**: CI/CD pipeline changes

### Guidelines

1. **Subject line**: Clear, concise description (50 chars or less)
2. **Body**: Detailed explanation with bullet points for multiple changes
3. **Co-author**: Always include aglit-assistant as co-author (not Claude)
4. **Present tense**: Use "add feature" not "added feature"
5. **Be specific**: Avoid vague messages like "Checkpoint" or "Fixes"

### Examples

**Good:**
```
feat: add desktop capture streaming for macOS apps

- Implement WindowRecordingService using Electron desktopCapturer API
- Add pattern-based app detection for Calendar, Mail, Messages
- Stream frames via SSE to support real-time window monitoring

Co-Authored-By: aglit-assistant <244052252+aglit-assistant@users.noreply.github.com>
```

```
fix: prevent terminal session closure during pending operations

- Add pendingOperations counter to track active commands
- Throw error if closeSession() called with operations in flight
- Prevents race conditions and data loss in terminal service

Co-Authored-By: aglit-assistant <244052252+aglit-assistant@users.noreply.github.com>
```

**Bad:**
```
Checkpoint
```
```
Fixed stuff
```
```
Working streams
```
