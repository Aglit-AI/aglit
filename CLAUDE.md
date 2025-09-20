# Enterprise Desktop - Claude Code Environment

## Overview

This is a monorepo containing the Enterprise Desktop application with multiple packages that work together to provide a unified AI development environment.

## Architecture

The application implements several key architectural patterns:

- **Unified API System**: Environment-agnostic communication layer
- **Package-Based Organization**: Modular architecture with clear separation of concerns
- **Persistent Development Environment**: Stable processes for efficient development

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

### ⚠️ CRITICAL: DO NOT START THE SERVER
**THE DEVELOPMENT SERVER IS ALWAYS ALREADY RUNNING**
- **NEVER** run `npm run dev`, `npm run dev:web`, or `npm run dev:electron`
- **NEVER** try to start port 8081 or 5173 - they're persistent
- **ALWAYS** check logs instead: `node scripts/view-logs.js list` or `node scripts/view-logs.js tail`
- **KILL PORTS FIRST**: If needed, use `lsof -ti :8081 | xargs kill -9` and `lsof -ti :5173 | xargs kill -9`
- Server runs persistently for optimal development experience
- Starting additional servers causes port conflicts and system instability
- **Multiple Claude instances**: If running multiple Claude instances, only ONE should manage the dev server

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
The unified API system in `packages/web-app/src/services/api.ts` provides environment-agnostic communication between frontend and backend.

### Development Environment
The application uses persistent development processes to avoid startup overhead and maintain consistent state across development sessions.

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
2. **Development Server Issues**: Ensure processes are running on correct ports (5173, 8081)
3. **Cross-Package Type Issues**: Rebuild types package with `npm run build --workspace=@enterprise/types`

#### Development Server Status
- **Frontend**: http://localhost:5173 (Vite/React)
- **Backend**: http://localhost:8081 (Express in Electron)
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

Log files are located in `logs/<package>/app.log*` with automatic rotation and 7-day cleanup.

For detailed package-specific information, refer to the individual CLAUDE.md files in each package directory.