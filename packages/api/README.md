# @aglit-ai/api

Core API services and routers for Aglit AI applications.

## Overview

This package contains all the backend services, routers, tools, and utilities that can be used across different Aglit AI applications. It provides a centralized location for API logic that can be shared between the desktop app and other applications.

## Structure

```
src/
├── routers/          # Express.js routers for different API endpoints
├── services/         # Core business logic services
├── tools/           # Tool providers and utilities
├── utils/           # Shared utilities
├── types/           # TypeScript type definitions
├── middleware/      # Express middleware
├── adapters/        # Protocol adapters (IPC, REST, etc.)
└── llm/            # Language model services
```

## Key Features

- **Unified Routers**: Express.js routers that can work with both IPC and REST
- **Service Architecture**: Clean separation of business logic in services
- **Tool Registry**: Extensible tool system for AI agents
- **OAuth Management**: Centralized authentication handling
- **Chat Management**: Persistent chat storage and management
- **Model Management**: LLM integration and management

## Usage

```typescript
import {
  createChatRouter,
  createAgentRouter,
  ChatService,
  OAuthManager,
  ToolsProviderService
} from '@aglit-ai/api';

// Use in your application
const chatRouter = createChatRouter(dependencies);
const chatService = new ChatService();
```

## Dependencies

This package is designed to be used by:
- `@aglit-ai/desktop-app` - Electron desktop application
- Future web applications and services

## Development

```bash
# Build the package
npm run build

# Run type checking
npm run type-check

# Run linting
npm run lint

# Run tests
npm run test
```
