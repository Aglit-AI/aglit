# Claude Code Environment Documentation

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
await api.createChat(title, initialMessage, agentId);
await api.getChat(chatId);

// Tool execution  
await api.executeAgentTool(agentId, toolData);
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

#### 3. Model Request Building
- **Shared Method**: `buildModelRequest()` in agent-chat-service.ts
- Used by both `streamChat()` and `getRawModelRequest()`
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

## Router Architecture System

### BaseRouter Class for Unified IPC/REST Support

The application uses a unified router system that automatically creates both REST endpoints and IPC handlers from a single route definition, eliminating the need for manual IPC adapter configuration.

#### Key Components

- **BaseRouter Class**: `/electron/utils/base-router.ts` - Unified router that creates both REST and IPC endpoints
- **Router Mode Configuration**: Supports 'rest', 'ipc', or 'both' modes for flexible deployment
- **Automatic IPC Channel Mapping**: Converts REST paths to IPC channel names automatically
- **SSE Streaming Support**: Built-in Server-Sent Events support for real-time features

#### Usage Example

```typescript
import { BaseRouter, BaseRouterConfig } from '../utils/base-router.js';

export function createChatRouter(deps: ChatRouterDependencies, config?: BaseRouterConfig) {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'chats'
  });

  // Register unified routes that work for both REST and IPC
  baseRouter.registerRoutes([
    {
      path: '/',
      method: 'GET',
      handler: listChatsHandler,
      streaming: true,  // Enables SSE for real-time updates
      ipcChannel: 'listChats'
    },
    {
      path: '/:chatId',
      method: 'GET',
      handler: getChatHandler,
      ipcChannel: 'getChat'
    }
  ]);

  return baseRouter.getRouter();
}
```

#### IPC Channel Mapping

The BaseRouter automatically converts REST endpoints to IPC channels:
- `GET /chats` → `listChats`
- `GET /chats/:chatId` → `getChat`
- `POST /chats` → `createChat`
- `PUT /chats/:chatId` → `updateChat`
- `DELETE /chats/:chatId` → `deleteChat`

#### Benefits

1. **Unified Development**: Write routes once, get both REST and IPC automatically
2. **Consistent API**: Same endpoint logic for web and Electron clients
3. **SSE Streaming**: Built-in real-time update support with proper headers
4. **Type Safety**: Full TypeScript support with proper error handling
5. **Reduced Boilerplate**: No need for manual IPC adapter configuration

## Chat Delegation System

### Overview
The application implements a sophisticated chat delegation system that allows the AI to delegate file-by-file processing tasks to specialized agents. This enables complex workflows like analyzing multiple resume files and generating summary tables.

### Key Components

#### 1. Delegation Architecture
- **Parent Chat**: Main conversation where user makes requests
- **Delegated Chats**: Child chats created for specific sub-tasks
- **Auto-continuation**: Delegated chats automatically continue processing via `ToolExecution` component
- **Result Merging**: Completed delegations return results to parent chat context

#### 2. Delegation Flow
1. **User Request**: "Find the top resumes and make a table based on name, college, graduation date, and rank"
2. **Tool Discovery**: AI uses `google_drive_list` to find relevant files
3. **Delegation**: AI uses `delegate` tool to create specialized chats for each file
4. **Processing**: Each delegated chat processes one file using `google_drive_read_files`
5. **Completion**: Delegated chats use `conversation_complete` to finish and return results
6. **Aggregation**: Parent chat receives all results and creates final summary table

#### 3. Real-time Synchronization
- **SSE Streaming**: Backend provides Server-Sent Events for real-time chat updates
- **Frontend Streaming**: `EventSource` connection maintains live sync of chat list
- **Event Types**: `chat_created`, `chat_updated`, `message_added`, `delegated_chat_created`

### Chat Persistence System

#### 1. Backend Architecture
- **ChatService**: Core service handling CRUD operations for chats
- **In-Memory Storage**: Fast access with Map-based storage
- **Event System**: Real-time updates via listener pattern
- **Express Integration**: HTTP server integrated with Electron main process

#### 2. Persistence Features
- **Cross-refresh Persistence**: Chats survive browser refreshes
- **Real-time Updates**: Changes instantly reflected across all clients  
- **Context Variables**: Large content stored as variables to optimize token usage
- **Delegation Support**: Parent-child chat relationships maintained

#### 3. API Endpoints
- `GET /chats/:userId` - List all chats for user
- `POST /chats/:userId` - Create new chat
- `GET /chats/:userId/:chatId` - Get specific chat
- `PUT /chats/:userId/:chatId` - Update chat
- `DELETE /chats/:userId/:chatId` - Delete chat
- `GET /chats/:userId/stream` - SSE stream for real-time updates

### Development Commands

#### Build & Development
```bash
npm run dev          # Start Electron backend first, then frontend (RECOMMENDED)
npm run dev:web      # Start Vite frontend server only (port 5173)  
npm run dev:electron # Start Electron backend only (port 8081)
npm run build:electron   # Build TypeScript (electron)
npm run typecheck    # Run TypeScript checks
npm run lint         # Run linting
```

**IMPORTANT**: Always use `npm run dev` to ensure proper startup order. The backend must start before the frontend to avoid connection errors.

#### Testing
```bash
# Run delegation workflow tests
npx playwright test tests/e2e/delegate-iterative.spec.ts --headed

# Test with browser visibility  
npx playwright test tests/e2e/resume-table-validation.spec.ts --config=playwright-browser.config.ts
```

#### Key Files Modified
- `/shared/types/api.ts` - Updated type structure
- `/electron/routers/services/agent-chat-service.ts` - Message processing
- `/electron/tools/middleware/context-middleware.ts` - Context optimization
- `/electron/services/context-manager.ts` - Variable management
- `/src/hooks/useChat.ts` - Export functionality
- `/src/pages/ChatPage.tsx` - Export UI integration

### Troubleshooting

#### Common Issues
1. **TypeScript Errors**: Run `npm run build:electron` to check compilation
2. **Context Not Optimizing**: Check tool response structure uses `data.forModel/forUI`
3. **Export Missing Data**: Verify `getRawModelRequest()` uses shared `buildModelRequest()`
4. **Variable Substitution**: Ensure context middleware is properly initialized
5. **Chat Persistence**: Ensure backend server is running on port 8080
6. **TypeScript Watch Mode**: Exclude output directories to prevent infinite restarts

#### Recent Fixes (2025-01-09)

##### Chat Persistence System
- **Issue**: All chats disappearing on browser refresh
- **Root Cause**: Backend HTTP server not running due to TypeScript watch mode conflicts
- **Solution**: Integrated Express server into Electron main process with unified BaseRouter system
- **Files**: `base-router.ts`, `chat-router.ts`, main process updated
- **Status**: ✅ RESOLVED - Chats now persist across refreshes with unified routing

##### Development Environment
- **Issue**: TypeScript watch mode causing infinite Electron restarts
- **Root Cause**: TypeScript watching output directory `dist-electron`
- **Solution**: Added proper excludes to `tsconfig.electron.json`
- **Files**: `tsconfig.electron.json`, `package.json` (renamed dev scripts)
- **Status**: ✅ RESOLVED - Stable development environment

##### Tool Integration
- **Issue**: Missing tools in delegation workflow
- **Root Cause**: `conversation_complete` and `prompt_user` missing from default agent
- **Solution**: Added missing tools to `DEFAULT_AGENTS` configuration
- **Files**: `electron/config/default-agents.ts`
- **Status**: ✅ RESOLVED - Delegated chats can complete properly

##### Real-time Synchronization
- **Issue**: Delegated chats not visible in frontend immediately
- **Root Cause**: No real-time sync between backend and frontend
- **Solution**: Implemented SSE streaming with EventSource
- **Files**: `chat-router.ts`, `chat-service.ts`, `chatStateStore.ts`, `App.tsx`
- **Status**: ✅ RESOLVED - Real-time chat list updates working

#### Debug Information
- Context optimization logs show input/output sizes
- Message processing includes token estimation
- System prompt explains variable format to model
- Backend server logs all chat operations with ✅ status indicators
- SSE streaming provides real-time debugging of chat events

#### Development Server Status
Current setup provides stable development environment:
- **Frontend**: http://localhost:5173 (Vite)
- **Backend**: http://localhost:8081 (Express server in Electron main process) 
- **Status**: Backend starts first, then frontend waits for backend to be ready

**Key Change (2025-01-09)**: Fixed race condition by ensuring backend starts before frontend using `wait-on tcp:8081`

This system provides efficient context management while maintaining full data fidelity for both UI display and model conversations.