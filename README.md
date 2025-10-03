# Aglit AI Desktop App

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

# Start the app (in another terminal)
npm run dev
```

## 🔄 Development & Hot Module Replacement (HMR)

The app supports Hot Module Replacement for both the React frontend and Electron main process:

### Available Development Scripts

```bash
# Standard development (recommended)
npm run dev

# Enhanced HMR for Electron main process
npm run dev:hmr

# Separate Vite and Electron processes (for debugging)
npm run dev:separate

# Electron-only development (for main process changes)
npm run dev:electron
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
3. **Restart processes**: Use `Ctrl+C` to stop all processes and restart with `npm run dev`
4. **Clear cache**: Delete `dist-electron/` and restart

## 🔐 Security

- OAuth credentials are embedded in the app (standard for desktop apps)
- PKCE prevents authorization code interception
- Scopes are limited to necessary permissions only
- No credentials stored on external servers
- Secure terminal profiles now default to container execution whenever read/write scopes are restricted. Inside the container we restrict `PATH` to the whitelisted command allowlist, so interactive terminals and agent-executed commands can only invoke the approved binaries. This replaces the previous macOS `sandbox-exec` approach, which proved unreliable on recent macOS builds. If Docker (or another configured container backend) is unavailable, launching a restricted profile will return a 503 so you can address the environment before continuing.

## 📱 Features

- **Email**: Send emails via Gmail
- **Calendar**: Create calendar events
- **Files**: Access Google Drive files
- **Chat**: AI-powered conversation with tool execution
- **OAuth**: Seamless authentication flow
- **Remote MCP**: Secure remote hosting for AI platform testing
- **Browser Automation**: Control web browsers remotely
- **Terminal Access**: Execute system commands securely

## 🌐 Remote MCP Server Architecture

Aglit AI supports secure remote hosting of MCP servers, enabling AI platforms like Claude Desktop and ChatGPT to test your local agents through OAuth-protected subdomains.

### Architecture Overview

```
┌─────────────────────────────────────────────────────────────────────────────────┐
│                           Remote MCP Server Architecture                        │
└─────────────────────────────────────────────────────────────────────────────────┘

User's Local Computer                 aglit.ai Cloud Service              AI Platforms
┌─────────────────────┐              ┌─────────────────────────┐         ┌──────────────┐
│  Aglit AI Desktop    │              │    OAuth Proxy Service   │         │ Claude       │
│  ┌─────────────────┐ │              │  ┌─────────────────────┐ │         │ Desktop      │
│  │ MCP Server      │ │◄─── tunnel ──┤  │ user123.aglit.ai    │ │◄── OAuth │              │
│  │ :49117          │ │              │  │ /agent-456/mcp      │ │         │ - Tests      │
│  └─────────────────┘ │              │  └─────────────────────┘ │         │   agents     │
│  ┌─────────────────┐ │              │  ┌─────────────────────┐ │         │ - Validates  │
│  │ Browser Tools   │ │              │  │ OAuth Server        │ │         │   with tools │
│  │ Terminal Tools  │ │              │  │ - Token validation  │ │         └──────────────┘
│  │ System Tools    │ │              │  │ - User consent      │ │         ┌──────────────┐
│  └─────────────────┘ │              │  │ - Agent routing     │ │         │ ChatGPT      │
│  ┌─────────────────┐ │              │  └─────────────────────┘ │         │ (OpenAI)     │
│  │ Tunnel Service  │ │              │                         │         │              │
│  │ - Cloudflare    │ │              │  Routes by agent_id:    │         │ - Custom     │
│  │ - OAuth client  │ │              │  /agent-456 → tunnel_1  │         │   Actions    │
│  └─────────────────┘ │              │  /agent-789 → tunnel_1  │         │ - OAuth flow │
└─────────────────────┘              │  /other-user → tunnel_2 │         │ - API calls  │
                                     └─────────────────────────┘         └──────────────┘

Flow:
1. User runs Aglit AI Desktop locally
2. App creates tunnel to aglit.ai subdomain
3. User shares: https://user123.aglit.ai/agent-456/mcp
4. AI platform initiates OAuth flow
5. User grants permission in browser
6. AI platform gets OAuth token
7. Requests routed: aglit.ai → tunnel → local MCP server
8. Tools execute locally, results returned via same path
```

### How It Works

1. **Local MCP Server**: Your Aglit AI Desktop runs MCP servers locally on port 49117
2. **Secure Tunnel**: Creates encrypted tunnel to your personal subdomain (e.g., `user123.aglit.ai`)
3. **OAuth Protection**: AI platforms must authenticate via OAuth to access your agents
4. **Agent Isolation**: Each agent gets its own URL path (`/agent-456/mcp`)
5. **Tool Execution**: Browser automation, terminal commands, and system tools execute on your local machine
6. **Secure Results**: All data stays on your machine, only results are returned through the tunnel

### Platform Integration

#### Claude Desktop Configuration
```json
{
  "mcpServers": {
    "remote-browser-agent": {
      "command": "node",
      "args": ["-e", "/* OAuth bridge script */"],
      "env": {
        "AGLIT_OAUTH_TOKEN": "your-oauth-token",
        "AGLIT_SUBDOMAIN": "https://user123.aglit.ai/agent-456/mcp"
      }
    }
  }
}
```

#### OpenAI Custom Actions
```yaml
openapi: 3.0.1
info:
  title: "Remote Browser Agent"
  version: 1.0.0
servers:
  - url: https://user123.aglit.ai/agent-456
security:
  - oauth2: ['read:agents', 'execute:tools']
components:
  securitySchemes:
    oauth2:
      type: oauth2
      flows:
        authorizationCode:
          authorizationUrl: https://api.aglit.ai/oauth/authorize
          tokenUrl: https://api.aglit.ai/oauth/token
```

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
    if (!this.validateAgentOwnership(userContext.userId, params.agentId)) {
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
npm run build
npm run package
```

This is how desktop applications should work - no complex setup, just install and use!
