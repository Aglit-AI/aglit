# Enterprise Desktop - Claude Code Environment

## Overview

This is a monorepo containing the Enterprise Desktop application with multiple packages that work together to provide a unified AI development environment.

## Architecture

The application implements several key architectural patterns:

- **Unified API System**: Environment-agnostic communication layer
- **Package-Based Organization**: Modular architecture with clear separation of concerns
- **Persistent Development Environment**: Stable processes for efficient development
- **Secure OAuth Integration**: Production-ready OAuth flow with Cloudflare Worker backend

## Recent Architecture Refactoring

### Component Reorganization (January 2025)

The codebase underwent a major reorganization to improve component locality and reduce complexity:

#### Component Location Changes
- **Agent Components**: Moved from `src/components/agents/` to `src/pages/agent/components/tabs/shared/`
  - Improves component locality (components live near where they're used)
  - Better organization for page-specific shared components
  - Affected components:
    - AgentCreateModal, AgentSecurity, AgentToolSelection, AgentVersions
    - ApiKeyGenerator, ApiKeysPanel, BackupRestoreButton, CategoryFilter
    - EnableAgentModal, EnableLocallyModal, McpConfigManager
    - OnlineStatusIndicator, PublishModal, RemoteSdkSnippets
    - SettingsModal, ToolCard, ToolConfigureDialog, ToolsPagination
    - Provider tabs (AnthropicProviderTab)

- **Agent Feedback**: Moved from `src/components/agents/` to `src/pages/agent/components/tabs/`
  - Now tab-level component rather than global component

#### Removed Components
- **Background Execution System**: Completely removed as no longer needed
  - BackgroundExecutionNotification
  - BackgroundTaskMonitor
  - BackgroundTaskStatusBar

- **Evaluation Tab**: Removed EvaluationTab component

- **Legacy Tool Providers**: Removed from desktop-app package
  - browser-builder provider and base tool
  - terminal-builder provider

#### State Management Simplification
Removed 7 legacy Zustand stores (~2,600 lines) and their utilities:
- `actionPreferencesStore.ts` - Action preference management
- `agentUiStore.ts` - Agent UI state
- `chatStateStore.ts` - Chat state management
- `executionStore.ts` - Execution tracking
- `messageStore.ts` - Message handling
- `toolStore.ts` - Tool state management
- `toolsStore.ts` - Tools collection management

Removed store utility modules:
- `messageStreamHandler.ts` - Message streaming logic
- `messageValidation.ts` - Message validation utilities
- `streamRouter.ts` - Stream routing logic
- `streamUtils.ts` - Stream utility functions

Added simplified state management:
- `pageStore.ts` - Lightweight page state management

#### Removed Hooks
- `useToolExecution.ts` - Legacy tool execution hook (replaced by unified API system)

#### Impact Summary
- **Deleted**: ~10,666 lines of legacy code
- **Added**: ~639 lines of simplified, reorganized code
- **Net Reduction**: ~10,000 lines (significant complexity reduction)
- **Files Changed**: 95 files across api and desktop-app packages

This refactoring aligns with the unified API architecture and eliminates unnecessary abstraction layers, making the codebase more maintainable and easier to understand.

## OAuth Authentication Architecture

### Overview
The application implements a secure OAuth 2.0 authorization code flow that separates sensitive operations from the desktop client while maintaining seamless user experience.

### Key Architectural Decisions

#### 1. Cloudflare Worker as OAuth Backend
- **Problem**: Desktop apps cannot securely store OAuth client secrets
- **Solution**: Cloudflare Worker handles token exchange with Google's servers
- **Benefits**:
  - Client secrets remain secure in production environment
  - No credential exposure in desktop application
  - Consistent OAuth implementation across all clients

#### 2. IPC/HTTP Cookie Boundary Handling
- **Problem**: Electron IPC doesn't carry HTTP cookies, breaking authentication after OAuth
- **Solution**: Dual authentication check in `/oauth/user` endpoint
- **Implementation**:
  ```typescript
  // Check cookies first (REST calls)
  if (sessionId) {
    user = this.authenticatedUsers.get(sessionId);
  }

  // Fallback for IPC calls (desktop app context)
  if (!user && this.authenticatedUsers.size > 0) {
    const users = Array.from(this.authenticatedUsers.values());
    user = users[users.length - 1]; // Most recent user
  }
  ```
- **Insight**: Desktop apps need special handling for session persistence across different communication channels

#### 3. OAuth Flow Security
- **Authorization Code Flow**: Desktop app never handles access tokens directly
- **Server-Side Exchange**: Cloudflare Worker exchanges authorization code for tokens
- **Secure Redirect**: OAuth callback returns branded HTML success page, not sensitive data
- **Session Management**: In-memory sessions for desktop app context

### OAuth Flow Sequence

```mermaid
sequenceDiagram
    participant D as Desktop App
    participant G as Google OAuth
    participant C as Cloudflare Worker
    participant U as User

    D->>G: Redirect to OAuth (authorization code flow)
    G->>U: User consent & authentication
    G->>D: Redirect with authorization code
    D->>C: POST /api/users/create-with-oauth (code + redirectUri)
    C->>G: Exchange code for access token (with client secret)
    G->>C: Return access token + user info
    C->>D: Return user data (no token exposure)
    D->>D: Create local session + show success page
    D->>D: Frontend polls /oauth/user via IPC
    D->>U: Authentication complete
```

### Critical Insights Discovered

#### 1. Environment Variable Management
- **Issue**: OAuth credentials missing in development environment
- **Root Cause**: Google client secrets only exist in production Cloudflare Worker
- **Solution**: Never run Cloudflare Worker in dev mode - always use production for OAuth
- **Learning**: SaaS authentication backends should always use production secrets

#### 2. BaseRouter IPC Limitations
- **Issue**: IPC mock requests don't include cookies (`headers: {}`, no `cookies` property)
- **Impact**: Session-based authentication fails across IPC boundary
- **Workaround**: Modified authentication logic to handle cookieless IPC calls
- **Architecture Lesson**: IPC and REST contexts require different session management strategies

#### 3. OAuth Success UX Patterns
- **Problem**: Plain JSON responses provide poor user experience
- **Solution**: Branded HTML success page with animations and auto-close
- **Implementation**: Server-side template rendering in OAuth callback
- **UX Insight**: OAuth success pages should feel like part of the application, not a technical endpoint

### Development Guidelines

#### OAuth Testing
```bash
# Never test OAuth with local Cloudflare Worker
# ❌ Wrong: wrangler dev (missing secrets)
# ✅ Correct: Use production worker at https://aglit.ai/api/users/create-with-oauth

# Test OAuth flow end-to-end
curl -X POST https://aglit.ai/api/users/create-with-oauth \
  -H "Content-Type: application/json" \
  -d '{"authorizationCode":"...", "redirectUri":"http://localhost:49117/oauth/google/callback"}'
```

#### Environment Configuration
- **Production Secrets**: Stored in Cloudflare Worker environment
- **Development**: Desktop app uses production OAuth backend
- **Local Testing**: OAuth callbacks redirect to localhost:49117

### Security Best Practices Implemented

1. **No Client Secret Exposure**: Secrets never leave Cloudflare Worker
2. **Authorization Code Flow**: More secure than implicit flow
3. **State Parameter Validation**: Prevents CSRF attacks
4. **Secure Cookie Settings**: HttpOnly, Secure in production
5. **Session Cleanup**: Automatic cleanup of expired OAuth sessions
6. **Error Handling**: Generic error messages prevent information disclosure

This architecture ensures OAuth security while maintaining seamless desktop app integration.

## Subscription Plans

The application supports three subscription tiers configured in Stripe:

### Plan Configuration

- **Pro Plan**: $10/month
  - Product ID: `prod_T7GfvVkL5IYQAs`
  - Price ID: `price_1SB2ADEwtBHbiQVim5mSjw81`

- **Business Plan**: $20/month
  - Product ID: `prod_T7Gi6ecvGSxeLM`
  - Price ID: `price_1SB2BhEwtBHbiQViN2io2SHr`

- **Enterprise Plan**: $100/month base (customizable)
  - Product ID: `prod_T7GjKWD9st78qh`
  - Price ID: `price_1SB2FGEwtBHbiQViTiWibAcW`

### Stripe CLI Management

Plans were created using the Stripe CLI:

```bash
# Authenticate with Stripe
stripe login

# Create products and prices
stripe products create --name="Pro Plan" --description="Pro plan for AI desktop application"
stripe prices create --currency=usd --unit-amount=1000 --recurring.interval=month --product=prod_ID

# View all products and prices
stripe products list
stripe prices list
```

### Type Definitions

Subscription types are defined in `packages/types/src/subscription-types.ts` and `packages/types/src/user-types.ts`:

```typescript
export enum Plan {
  Pro = 'Pro',
  Business = 'Business',
  Enterprise = 'Enterprise'
}
```

## Package Structure

```
packages/
├── api/           # Backend services, routers, and business logic
├── desktop-app/   # Electron main process and packaging
├── web-app/       # React frontend application
├── types/         # Shared TypeScript definitions
├── shared-ui/     # Reusable UI components
├── cli/           # Command-line tools
```

## Development Workflow

### Prerequisites
- Node.js 18+
- npm workspaces support

### Setup
```bash
npm install
npm run build
```

### Development Commands
```bash
# Build all packages
npm run build

# Type checking across packages
npm run type-check

# Linting
npm run lint
```

### ⚠️ CRITICAL: DO NOT START OR RESTART THE SERVER
**THE DEVELOPMENT SERVER IS ALWAYS ALREADY RUNNING WITH HMR**
- **NEVER** run `npm run dev`, `npm run dev:web`, or `npm run dev:electron`
- **NEVER** try to start port 49117 or 5173 - they're persistent
- **NEVER** restart the server - HMR (Hot Module Reloading) automatically applies code changes
- **ALWAYS** check logs instead: `tail logs/dev-watch/app.log.$(ls logs/dev-watch/app.log.* | sort -V | tail -1 | grep -o '[0-9]*$')` or find the highest numbered log file with `ls -la logs/dev-watch/`
- **KILL PORTS FIRST**: If needed, use `lsof -ti :49117 | xargs kill -9` and `lsof -ti :5173 | xargs kill -9`
- Server runs persistently for optimal development experience with instant code reloading
- HMR automatically detects and applies changes without server restarts
- Starting additional servers causes port conflicts and system instability
- **Multiple Claude instances**: If running multiple Claude instances, only ONE should manage the dev server

### 🔗 **Important**: Localhost Usage Policy
- **Electron app itself does NOT use localhost** for its core functionality
- **Localhost (port 49117) is ONLY used for remote agent Cloudflare tunnels**
- **OAuth authentication uses app links (`aglit://`)** - no localhost dependency
- **Frontend-backend communication uses Electron IPC** - no HTTP/localhost needed
- This ensures the app works without network dependencies and avoids port conflicts

### Testing
```bash
npm test                      # Unit tests
npm run test:integration     # API integration tests
npm run test:e2e            # End-to-end browser tests
npm run test:all            # All tests
```

## Cross-Package Integration

### Shared Types
All packages use types from `packages/types` for consistency and type safety across the application.

### API Communication
The unified API system in `packages/desktop-app/src/services/api.ts` provides environment-agnostic communication between frontend and backend.

### Development Environment
The application uses persistent development processes to avoid startup overhead and maintain consistent state across development sessions.

## Unified API Architecture

### Overview
The application implements a **unified API system** that provides a single, consistent interface for communication between frontend and backend, automatically adapting to the environment (Electron IPC vs. REST).

### Core Principles
- **Single Method Pattern**: All API calls use `api.call({ method, path, body })`
- **Environment Agnostic**: Automatically chooses IPC (Electron) or REST (web)
- **Type Safe**: Full TypeScript support with generic return types
- **Security First**: IPC-only communication in Electron prevents URL exposure
- **Zero Duplication**: One route definition creates both REST and IPC endpoints

### API Service (`packages/desktop-app/src/services/api.ts`)

#### Usage Pattern
```typescript
// All API calls use the same pattern
const result = await api.call<ResponseType>({
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: '/endpoint/path',
  body?: any,           // For POST/PUT requests
  params?: { id: '123' } // For parameterized routes
});
```

#### Environment Detection
- **Electron**: Uses IPC channels automatically (`window.electronAPI.invoke('api', request)`)
- **Web**: Falls back to REST endpoints (`fetch()` with proper headers)
- **Security**: No fallback behavior - strict environment separation

#### Examples
```typescript
// Get all agents
const agents = await api.call<{ agents: Agent[] }>({
  method: 'GET',
  path: '/agents'
});

// Update specific agent
const updatedAgent = await api.call<{ agent: Agent }>({
  method: 'PUT',
  path: '/agents/:agentId',
  params: { agentId: 'agent-builder' },
  body: { name: 'Updated Name' }
});

// Execute agent tool
const result = await api.call<ToolResult>({
  method: 'POST',
  path: '/agents/:agentId/tools/execute',
  params: { agentId: 'browser-explorer' },
  body: { tool: 'browse_website', args: { url: 'https://example.com' } }
});
```

### BaseRouter System (`packages/api/src/utils/base-router.ts`)

#### Unified Route Registration
Routes are defined once and automatically create both REST endpoints and IPC handlers:

```typescript
const baseRouter = new BaseRouter({ prefix: 'agents' });

baseRouter.registerRoutes([
  {
    path: '/:agentId/status',
    method: 'GET',
    handler: getAgentStatusHandler
  },
  {
    path: '/status/batch',
    method: 'POST',
    handler: batchStatusHandler
  }
]);
```

#### Parameter Matching
Uses **path-to-regexp v6.x** for robust parameter extraction:
- Route: `/agents/:agentId/tools/:toolName`
- Request: `/agents/browser-explorer/tools/browse_website`
- Extracted: `{ agentId: 'browser-explorer', toolName: 'browse_website' }`

#### RouteRegistry (`packages/api/src/utils/route-registry.ts`)
Centralized route management with parameter extraction:
- **Global Route Discovery**: All routes registered in central registry
- **Parameter Matching**: Automatic extraction using path-to-regexp patterns
- **Type Safety**: Full TypeScript support for route parameters
- **Debugging**: Clear route resolution logging

### Convenience Hooks (`packages/desktop-app/src/hooks/useApi.ts`)

Domain-specific hooks provide convenient wrappers while maintaining the unified system:

```typescript
const {
  // Chat operations
  listChats, createChat, updateChat, deleteChat,

  // Agent operations
  getAllAgents, getAgent, updateAgent, deleteAgent,

  // Tool execution
  executeTool, executeAgentTool,

  // System operations
  showNotification, openExternal,

  // Direct access to unified API
  call: api.call.bind(api)
} = useApi();
```

### Migration Benefits

#### Before (Multiple Patterns)
```typescript
// Inconsistent patterns across codebase
const data1 = await api.getAgents();           // Wrapper method
const data2 = await fetch('/api/agents');      // Direct fetch
const data3 = await api.call({...});          // New pattern
const url = api.resolveUrl('/path');          // URL exposure
```

#### After (Unified Pattern)
```typescript
// Single consistent pattern everywhere
const agents = await api.call({ method: 'GET', path: '/agents' });
const agent = await api.call({ method: 'GET', path: '/agents/:id', params: { id } });
const updated = await api.call({ method: 'PUT', path: '/agents/:id', params: { id }, body });
// No URL exposure - security by design
```

### Architecture Benefits

1. **Security**: IPC-only communication in Electron prevents URL injection attacks
2. **Maintainability**: Single pattern reduces cognitive load and bugs
3. **Type Safety**: Full TypeScript coverage with generic return types
4. **Developer Experience**: Unified error handling and debugging
5. **Performance**: Automatic environment optimization (IPC vs REST)
6. **Consistency**: Same patterns across all 25+ components
7. **Extensibility**: Easy to add new endpoints and maintain backward compatibility

This unified architecture ensures robust, secure, and maintainable API communication across the entire application ecosystem.

## UI Components

### TabContent Component

The `TabContent` component provides consistent grey background styling for content areas below tab navigation. It should be used with `FlexibleTabs` components that use the "pills" variant.

**Location**: `packages/desktop-app/src/components/universal/TabContent.tsx`

**Usage**:
```tsx
import { FlexibleTabs } from '../components/universal/FlexibleTabs';
import { TabContent } from '../components/universal/TabContent';

// Tab navigation
<FlexibleTabs
  tabs={tabs}
  activeTab={activeTab}
  onTabChange={onTabChange}
  variant="pills"
/>

// Content area with consistent grey background
<TabContent className="p-6">
  {/* Your tab content here */}
</TabContent>
```

**Design System**:
- **Background**: `bg-gray-100 dark:bg-neutral-800`
- **Usage**: Only for "pills" variant tabs (modals, dialogs)
- **Consistency**: Provides uniform styling across all tab interfaces

**Migration**: All components using `FlexibleTabs` with `variant="pills"` should wrap their content with `TabContent` instead of hardcoded background classes.

## Package-Specific Documentation

Each package contains its own `CLAUDE.md` file with detailed documentation:

- **[packages/api/CLAUDE.md](packages/api/CLAUDE.md)** - Backend architecture, routers, services, and tool providers
- **[packages/desktop-app/CLAUDE.md](packages/desktop-app/CLAUDE.md)** - Electron-specific concerns and desktop integration
- **[packages/web-app/CLAUDE.md](packages/web-app/CLAUDE.md)** - Frontend React application patterns
- **[packages/types/CLAUDE.md](packages/types/CLAUDE.md)** - Shared type definitions and utilities
- **[packages/shared-ui/CLAUDE.md](packages/shared-ui/CLAUDE.md)** - Reusable component library

## Development Guidelines

### Import Guidelines
- Use static imports at file tops (avoid dynamic `await import()`)
- Import from package entry points when possible
- Maintain clear dependency boundaries between packages

### Code Style
- Follow TypeScript strict mode
- Use absolute imports within packages
- Consistent error handling patterns

### Troubleshooting

#### Common Issues
1. **Build Errors**: Run `npm run type-check` to identify TypeScript issues
2. **Development Server Issues**: Ensure processes are running on correct ports (5173, 49117)
3. **Cross-Package Type Issues**: Rebuild types package with `npm run build --workspace=@enterprise/types`

#### Development Server Status
- **Frontend**: http://localhost:5173 (Vite/React)
- **Backend**: http://localhost:49117 (Express in Electron)
- **Status**: Both maintain persistent operation during development

## Process Logs

Development processes automatically log to `logs/` directory with package identification:

```bash
# View available logs
node scripts/view-logs.js list

# Monitor real-time logs
node scripts/view-logs.js tail [package-name]

# Search logs
node scripts/view-logs.js search [package] [term]
```

### Log Configuration

The logging system has been optimized to reduce noise:

- **Default Level**: `warn` - Only warnings and errors are logged to files
- **Console Output**: Filtered to exclude verbose build messages
- **File Rotation**: Automatic rotation at 10MB with cleanup

### Environment Variables

```bash
# Increase logging verbosity for debugging
LOG_LEVEL=info npm run dev

# Enable debug logging
LOG_LEVEL=debug npm run dev

# Minimal logging (default)
LOG_LEVEL=warn npm run dev
```

Log files are located in `logs/<package>/app.log*` with automatic rotation and 7-day cleanup.

## Icon Generation

The project includes an automated icon generation system that creates all platform-specific app icons from a single source file.

### Icon Generation Script

**Location**: `assets/generate-icons.js`

This script automatically generates all required icon sizes and formats for macOS, Windows, and Linux from the source icon file.

#### Usage
```bash
# Navigate to assets directory
cd assets

# Run the icon generation script
node generate-icons.js
```

#### What it generates:
- **macOS**: Icon sizes with rounded corners and white backgrounds (16x16 to 1024x1024), plus `.icns` file
- **Windows**: Standard icon sizes plus `.ico.png` file
- **Linux**: Standard icon sizes plus `linux-icon.png`

#### Source File
- **Source**: `assets/icons/icon.png` - The base icon design
- **Format**: PNG with transparent background
- **Recommended Size**: 1024x1024 or larger for best quality

#### Configuration
The script includes configurable padding for macOS icons:
```javascript
const padding = 0; // No padding - icon fills entire space
```

#### Generated Files Structure
```
assets/icons/
├── icon.png              # Source file
├── icon-16x16.png        # Generated sizes
├── icon-32x32.png
├── ...
├── icon-1024x1024.png
├── icon.icns             # macOS bundle
├── icon.ico.png          # Windows format
└── linux-icon.png        # Linux format
```

#### Dependencies
The script uses multiple fallback methods for icon generation:
1. **Python/PIL** (preferred) - Best quality with rounded corners
2. **ImageMagick** (fallback) - Good quality with rounded corners
3. **sips** (macOS fallback) - Basic functionality

#### Troubleshooting Icons
- **Padding Issues**: Adjust the padding percentage in line 44 of `generate-icons.js`
- **Quality Issues**: Ensure source icon is high resolution (1024x1024+)
- **Missing Dependencies**: Install ImageMagick: `brew install imagemagick`

For detailed package-specific information, refer to the individual CLAUDE.md files in each package directory.
