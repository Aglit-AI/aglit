# Enterprise Desktop - Claude Code Environment

## Overview

This is a monorepo containing the Enterprise Desktop application with multiple packages that work together to provide a unified AI development environment.

## Architecture

The application implements several key architectural patterns:

- **Unified API System**: Environment-agnostic communication layer
- **Package-Based Organization**: Modular architecture with clear separation of concerns
- **Persistent Development Environment**: Stable processes for efficient development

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
└── subdomain-verifier/ # Cloudflare Worker for domain verification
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

For detailed package-specific information, refer to the individual CLAUDE.md files in each package directory.