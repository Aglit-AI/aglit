# Web App Package - Frontend React Application

## Overview

The web-app package contains two separate React frontend applications:

1. **Landing Page (aglit.ai)** - Marketing website on port 5173
2. **Authenticated App (console.aglit.ai)** - OAuth-protected remote access on port 6173

Both share the same codebase but use different entry points and Vite configurations.

## ⚠️ CRITICAL SECURITY WARNING: OAuth Cookie Domain Isolation

**NEVER set OAuth cookies on the `aglit.ai` domain!**

**Why This Matters:**
- User-controlled subdomains exist on `*.aglit.ai` for MCP servers and dedicated chat URLs
- If OAuth cookies are set on `.aglit.ai`, malicious users can access them via their subdomain
- This allows credential theft and unauthorized access to other users' accounts

**Correct Architecture:**
- OAuth cookies MUST be set ONLY on `console.aglit.ai` domain (never on `aglit.ai`)
- Landing page (`aglit.ai`) remains public and unauthenticated
- Authenticated app (`console.aglit.ai`) uses OAuth-protected proxy endpoints
- Cloudflare Worker validates OAuth token and proxies to user's desktop tunnel via KV lookup

**Implementation:**
- OAuth flow happens at `console.aglit.ai`
- Worker endpoints: `/api/users/agents-proxy` and `/api/users/chats-proxy`
- Worker validates OAuth session cookies (scoped to `console.aglit.ai`)
- Worker looks up user's tunnel URL from KV storage (`user-tunnel:{userId}`)
- Worker proxies request to user's desktop at `{tunnelUrl}/remote-access/user/api/agents` or `{tunnelUrl}/remote-access/user/api/chats`

The web-app package also implements a unified API system and context optimization for efficient communication with the backend.

## Unified API System

### Overview
The application implements a unified API service that abstracts IPC (Inter-Process Communication) and REST communications, allowing frontend code to be environment-agnostic. The system automatically detects the environment and chooses the appropriate transport method without requiring changes to calling code.

### Key Components

#### 1. Unified API Service
- **Location**: `/src/services/api.ts`
- **Purpose**: Single interface for all frontend-backend communication
- **Auto-detection**: Automatically chooses between IPC (Electron) and REST (web) based on environment
- **Fallback**: IPC-first with REST fallback ensures reliability across environments

#### 2. Environment Detection
```typescript
private isElectron(): boolean {
  return !!(window.electronAPI && typeof window.electronAPI === 'object');
}
```

#### 3. Unified Method Pattern
```typescript
private async callAPI<T>(
  ipcMethod: string,
  restConfig: { method: string; path: string; body?: any },
  ipcArgs?: any[]
): Promise<T>
```

### Implementation Benefits

1. **Environment Agnostic**: Frontend code works identically in Electron and web environments
2. **Automatic Fallback**: IPC failure automatically falls back to REST
3. **Consistent API**: Single interface eliminates dual code paths
4. **Future Proof**: Easy to add new transport methods or modify existing ones
5. **Better Testing**: Simplified mocking and testing with unified interface

### Migration Status

All major frontend modules have been migrated to use the unified API:
- ✅ Chat state management (`chatStateStore.ts`)
- ✅ Message handling (`messageStore.ts`)
- ✅ Tool execution (`useTools.ts`)
- ✅ Utility functions (notification, streaming)
- ✅ UI components (Drive files, external links)
- 🚧 Browser functionality (documented for future implementation)

### Usage Examples

```typescript
// Chat operations
await api.createChat(title, initialMessage, employeeId);
await api.getChat(chatId);

// Tool execution
await api.executeAgentTool(employeeId, toolData);
await api.getUserTools();

// System operations
await api.showNotification(title, body, silent);
await api.openExternal(url);

// Environment info
const { isElectron, hasIPC } = api.getEnvironmentInfo();
```

## Context Optimization System

### Overview
The application implements a frontend-driven context optimization system that reduces token usage by storing large content in variables and using preview+variable format for AI model conversations.

### Key Components

#### 1. Frontend Context Optimization
- **Location**: `/src/stores/messageStore.ts` in `buildModelRequest()` function
- **Process**: When processing tool execution results for the model:
  1. Parse tool execution JSON from message content
  2. Extract `structuredContent` from MCP format responses
  3. Create variable `VAR_${timestamp}_${random}` for the entire tool result
  4. Store complete tool result in chat context variables
  5. Replace entire tool result with just `${VAR_1}` in model context

#### 2. Variable Storage
- **Storage**: Chat-specific context variables in chat state
- **Format**: `{ "VAR_12345_ABC": "full_content_here" }`
- **Scope**: Per-chat storage for memory efficiency

#### 3. Variable Substitution
- **For Model**: ALL tool results become `${VAR_X}` references to save tokens
- **For UI Rendering**: Variables are substituted with actual content when displaying results
- **Implementation**: `useVariableSubstitution` hook handles replacement in UI components

#### 4. Tool Result Processing Flow
1. **Tool Execution**: Backend returns MCP format with `structuredContent`
2. **Context Optimization**: Frontend creates variables for large content in `buildModelRequest()`
3. **Model Request**: Sends preview+variables to save context tokens
4. **UI Rendering**: Substitutes variables back to full content for display

### Message Processing Pipeline

#### 1. Tool Execution Results
- Backend returns MCP format: `{ content: [...], structuredContent: {...}, _meta: { toolName: "..." } }`
- Frontend processes in `buildModelRequest()` to create context variables

#### 2. Model Context Optimization
- ALL tool results become `${VAR_X}` references in model context
- Complete tool responses stored in chat context variables
- Model receives minimal token usage while UI gets full data

#### 3. UI Variable Substitution
- UI components use `useVariableSubstitution()` hook
- Variables like `${VAR_X}` are replaced with actual content for display
- Allows full data rendering while keeping model context small

#### 4. Model Request Building
- **Shared Method**: `buildModelRequest()` in messageStore.ts
- Used by both chat streaming and export functionality
- Ensures consistent message processing for exports

### Export Functionality

#### 1. Raw Model Request Export
- **Implementation**: Frontend builds model requests directly using `buildModelRequest()` in messageStore
- **Returns**: Verbatim request sent to Ollama including system prompt built in frontend

#### 2. Chat Export Structure
```json
{
  "chatId": "chat-123",
  "title": "Chat Title",
  "createdAt": "2025-01-01T00:00:00Z",
  "updatedAt": "2025-01-01T00:00:00Z",
  "messages": [...], // Original UI messages with index
  "rawModelRequest": {
    "model": "qwen2.5-coder:7b",
    "messages": [...], // Processed messages with system prompt and context
    "stream": true,
    "options": {}
  }
}
```

### System Prompt Enhancement
- Includes explanation of preview+variable format
- Instructs model not to ask about `${VAR_X}` references
- Located in `buildSystemPrompt()` method

### Token Optimization Results
- **Before**: Large files/responses consumed thousands of tokens
- **After**: Preview format reduces to ~200 chars + variable reference
- **Benefit**: Supports much longer conversations without hitting limits
- **Threshold**: Increased `SUMMARIZATION_THRESHOLD` to 6000 for better optimization

## Chat Import System

### Overview
The frontend provides a chat import service that allows preserving conversations from Claude Desktop into the enterprise app for viewing and future reference.

### Components

#### 1. Frontend Chat Import Service
- **Location**: `/src/services/chatImport.ts`
- **Purpose**: Handle chat imports from Claude Desktop with format conversion
- **Features**: Automatic title generation, metadata preservation, error handling

#### 2. Integration with Unified API
The chat import service uses the unified API system for consistent communication:

```typescript
import { api } from '/src/services/api.ts';

const testApiImport = async () => {
  const result = await api.importChat({
    chatHistory: [
      { role: 'user', content: 'API test message' },
      { role: 'assistant', content: 'API test response' }
    ],
    title: 'API Test Chat'
  });

  console.log('API import result:', result);
};
```

## State Management

### Store Architecture
The application uses Zustand for state management with the following stores:

#### 1. Chat State Store (`chatStateStore.ts`)
- **Purpose**: Manages chat list, current chat, and real-time updates
- **Features**: SSE integration, chat CRUD operations, delegation support
- **Integration**: Uses unified API for all backend communication

#### 2. Message Store (`messageStore.ts`)
- **Purpose**: Handles individual chat messages and context optimization
- **Features**: Variable substitution, model request building, export functionality
- **Key Methods**: `buildModelRequest()`, `useVariableSubstitution()`

#### 3. Agent Store (`agentStore.ts`)
- **Purpose**: Manages agent configurations and tool selections
- **Features**: Agent CRUD, tool configuration, agent switching

### Hooks Architecture

#### 1. useTools Hook
- **Location**: `/src/hooks/useTools.ts`
- **Purpose**: Tool execution and management
- **Features**: Unified API integration, error handling, execution state

#### 2. useVariableSubstitution Hook
- **Purpose**: Replace `${VAR_X}` references with actual content in UI
- **Usage**: Applied to message components for proper content display
- **Integration**: Works with context optimization system

#### 3. useChat Hook
- **Location**: `/src/hooks/useChat.ts`
- **Purpose**: Chat operations and export functionality
- **Features**: Export support, model request building

## Component Architecture

### Page Components

#### 1. ChatPage (`/src/pages/ChatPage.tsx`)
- **Purpose**: Main chat interface
- **Features**: Message display, tool execution, export integration
- **Integration**: Uses messageStore and chatStateStore

#### 2. AgentsPage (`/src/pages/AgentsPage.tsx`)
- **Purpose**: Agent management and configuration
- **Features**: Agent selection, tool configuration, "Local Test" CLI snippets
- **Note**: Uses relative paths for Claude CLI integration

#### 3. ContainersPage (`/src/pages/ContainersPage.tsx`)
- **Purpose**: Container profile management and launch interface
- **Integration**: Uses unified API for sandboxed command execution

#### 4. BrowserPage (`/src/pages/BrowserPage.tsx`)
- **Purpose**: Browser automation interface
- **Integration**: Uses browser tools via unified API

### Shared Components

#### 1. ToolExecution Component
- **Purpose**: Handles automatic tool execution in delegated chats
- **Features**: Auto-continuation, result processing
- **Integration**: Core component for delegation system

#### 2. Variable Substitution Components
- **Purpose**: Render content with variable replacement
- **Usage**: Applied throughout UI for proper content display
- **Integration**: Uses `useVariableSubstitution` hook

## Development Guidelines

### Vite Configuration
The web app uses Vite for development and building:

```bash
# Development server
pnpm run dev:web          # Start on port 5173

# Build for production
pnpm run build:web

# Preview production build
pnpm run preview:web
```

### Environment Variables
- Development uses environment variables for API endpoint configuration
- Production builds are configured for both web and Electron environments

### Hot Module Replacement (HMR)
- Vite provides fast HMR for React components
- State is preserved during development updates

## Testing Strategy

### Component Testing
- **Framework**: Jest + React Testing Library
- **Focus**: Component behavior with mocked dependencies
- **Coverage**: 80% line coverage target

### Hook Testing
- **Framework**: React Testing Library hooks
- **Focus**: Hook logic with mocked external dependencies
- **Coverage**: 90% line coverage target

### Integration Testing
- **Focus**: API communication and state management
- **Tools**: Custom HTTP testing with real API calls

## Development Server

### Port Configuration
- **Frontend**: http://localhost:5173 (Vite) - aglit.ai landing page
- **App Frontend**: http://localhost:6173 (Vite) - console.aglit.ai authenticated app
- **Backend**: http://localhost:8081 (API backend)

### Persistent Development Environment
The frontend maintains persistent processes for:
- Consistent development state
- Fast rebuild times
- Continuous log monitoring
- Better debugging experience

**Log Monitoring:**
```bash
# Monitor frontend logs (Vite/React)
tail -f logs/frontend.log

# Monitor both frontend and backend
tail -f logs/backend.log logs/frontend.log
```

## Troubleshooting

### Common Issues

1. **API Communication Failures**: Check if backend is running on port 8081
2. **IPC vs REST Issues**: Verify environment detection in unified API
3. **Variable Substitution**: Ensure `useVariableSubstitution` is applied to components
4. **State Sync Issues**: Check SSE connection for real-time updates
5. **Build Issues**: Run `pnpm run type-check` for TypeScript errors

### Environment Detection
The unified API automatically detects environment:
- **Electron**: Uses IPC with REST fallback
- **Web**: Uses REST endpoints directly
- **Testing**: Can be mocked for consistent testing

### Variable Substitution Debugging
- Variables are logged during creation and substitution
- UI components show variable references before substitution
- Full content is available in chat context for debugging

This frontend architecture provides a consistent, optimized experience across both Electron and web environments while maintaining efficient token usage and real-time synchronization.
