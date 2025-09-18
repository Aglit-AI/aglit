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
4. **Processing**: Each delegated chat processes one file using `google_drive_read_file`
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
npm run build:electron   # Build TypeScript (electron)
npm run type-check       # Run TypeScript checks
npm run lint             # Run linting
```

#### Import Guidelines
- **AVOID dynamic imports**: Do not use `await import()` in router handlers or services
- **Use static imports**: All dependencies should be imported at the top of files
- **Rationale**: Dynamic imports can cause issues with module resolution and complicate dependency management

#### Persistent Development Environment

**🚨 IMPORTANT**: Do not use `npm run dev`, `npm run dev:web`, or `npm run dev:electron` for development. Instead, maintain persistent processes and monitor logs.

**Why Persistent Processes?**
- Avoids startup/shutdown overhead
- Maintains consistent development state
- Better debugging through continuous log monitoring
- Prevents race conditions between frontend and backend

**Current Running Processes:**
The system currently has persistent processes running:
- **Backend**: `npm run dev:electron` on port 8081
- **Frontend**: `npm run dev:web` on port 5173
- **Full Stack**: `npm run dev` (coordinates both)

**Log Monitoring:**
Use log tailing to monitor both areas:
```bash
# Monitor backend logs (Electron process)
tail -f logs/backend.log

# Monitor frontend logs (Vite/React)  
tail -f logs/frontend.log

# Monitor both simultaneously
tail -f logs/backend.log logs/frontend.log
```

**Note**: A global console log interceptor may be needed for comprehensive log aggregation across both frontend and backend areas.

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

##### Claude Desktop MCP Integration (2025-09-12)
- **Issue**: Intermittent "No tools showing" in Claude Desktop
- **Root Cause**: IPv6/IPv4 connectivity issue - MCP servers trying `::1:8081`, backend on `127.0.0.1:8081`
- **Solution**: Changed MCP server to use IPv4 explicitly (`SERVER_HOST = '127.0.0.1'`)
- **Files**: `electron/mcp-server/standalone.ts`
- **Status**: ✅ RESOLVED - BrowserMCP tools now consistently available in Claude Desktop

#### Claude Desktop MCP Integration Troubleshooting

##### Configuration & Logs
- **Claude Desktop Config**: `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Claude Desktop Logs**: `~/Library/Logs/Claude/`
- **MCP Server Logs**: `~/Library/Logs/Claude/mcp-server-{AgentName}.log`
- **Main Claude Log**: `~/Library/Logs/Claude/main.log`

##### Common MCP Issues & Solutions

**No Tools Showing in Claude Desktop**
```bash
# Check Claude Desktop config
cat ~/Library/Application\ Support/Claude/claude_desktop_config.json

# Check recent MCP server logs
tail -50 ~/Library/Logs/Claude/mcp-server-Browser\ Explorer.log
tail -50 ~/Library/Logs/Claude/mcp-server-Executive\ Assistant.log

# Test MCP servers directly
echo '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' | \
  node dist-electron/desktop-app/electron/mcp-server/standalone.js --agent-id browser-explorer
```

**IPv6/IPv4 Connection Issues**
- **Symptom**: `connect ECONNREFUSED ::1:8081` in logs
- **Cause**: MCP server trying IPv6, backend only on IPv4
- **Solution**: MCP server configured to use `127.0.0.1` explicitly

**MCP Server Process Conflicts**
```bash
# Kill existing MCP server processes
pkill -f "standalone.js"

# Restart Claude Desktop
killall Claude && sleep 2 && open -a "Claude"
```

**Configuration Regeneration**
```bash
# Use the built-in endpoint to regenerate config
curl -X POST http://localhost:8081/configure-claude-desktop
```

##### Manual Testing Commands
```bash
# Test backend health
curl http://localhost:8081/health

# Test agent endpoints
curl http://localhost:8081/browser-explorer/mcp/tools
curl http://localhost:8081/executive-assistant-default/mcp/tools

# Test MCP servers individually
echo '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' | \
  node dist-electron/desktop-app/electron/mcp-server/standalone.js --agent-id executive-assistant-default
```

#### Debug Information
- Context optimization logs show input/output sizes
- Message processing includes token estimation
- System prompt explains variable format to model
- Backend server logs all chat operations with ✅ status indicators
- SSE streaming provides real-time debugging of chat events

#### Development Server Status
Persistent development environment provides stable operation:
- **Frontend**: http://localhost:5173 (Vite) - Always running
- **Backend**: http://localhost:8081 (Express server in Electron main process) - Always running
- **Status**: Both processes maintain continuous operation with log monitoring

**Persistent Process Benefits (2025-09-12)**:
- No startup delays or race conditions
- Consistent development state
- Continuous log monitoring capability
- Better debugging through persistent connections
- Eliminates need for `wait-on tcp:8081` coordination

This system provides efficient context management while maintaining full data fidelity for both UI display and model conversations.

## Browser Tools Architecture

### Overview
The browser automation system implements a clean, consistent architecture where each tool is self-contained and follows a unified interface pattern. This eliminates code duplication and makes the system easy to extend and maintain.

### Key Components

#### 1. BrowserTool Interface
All browser tools implement a standard interface that ensures consistency:

```typescript
interface BrowserTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };
  execute(session: BrowserSession, args: any): Promise<CallToolResult>;
  validateArgs?(args: any): void;
}
```

#### 2. BaseBrowserTool Abstract Class
Tools extend this base class to get common functionality:

```typescript
export abstract class BaseBrowserTool implements BrowserTool {
  // Abstract getters that each tool must implement
  abstract get name(): string;
  abstract get description(): string;
  abstract get inputSchema(): {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };

  abstract execute(session: BrowserSession, args: any): Promise<CallToolResult>;

  // Default validation logic (tools can override)
  validateArgs(args: any): void {
    // Checks required parameters automatically
  }
}
```

#### 3. Tool Implementation Pattern
Each tool implements the abstract getters for complete self-containment:

```typescript
export class NavigateTool extends BaseBrowserTool {
  get name(): string {
    return 'browse_website';
  }

  get description(): string {
    return 'Navigate to a website and capture a screenshot...';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        url: { type: 'string', description: 'The URL to navigate to' },
        sessionId: { type: 'string', description: 'Optional session ID...' }
      },
      required: ['url']
    };
  }

  async execute(session: BrowserSession, args: any): Promise<CallToolResult> {
    // Tool implementation
  }
}
```

#### 4. Dynamic Provider Registration
The ModularBrowserProvider automatically registers tools:

```typescript
export class ModularBrowserProvider implements ToolProvider {
  private tools: Map<string, BrowserTool> = new Map();

  constructor() {
    this.sessionManager = new BrowserSessionManager();

    // Register all browser tools dynamically
    this.registerTools([
      NavigateTool,
      SearchNetworkLogsTool,
      GetPageElementsTool,
      ClickElementTool,
      InputTextTool,
      ScrollActionsTool,
      ExtractPageContentTool,
      ExecuteJavaScriptTool,
      GetConsoleLogsTool
    ]);
  }

  async callTool(toolName: string, args: any): Promise<CallToolResult> {
    const tool = this.tools.get(toolName);
    if (!tool) throw new Error(`Unknown tool: ${toolName}`);

    tool.validateArgs?.(args);
    const session = this.getOrCreateSession(args);
    return await tool.execute(session, args);
  }

  getAvailableTools() {
    // Generate tools list dynamically from registered tools
    return Array.from(this.tools.values()).map(tool => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema
    }));
  }
}
```

### Benefits of This Architecture

1. **Single Source of Truth**: Each tool owns its complete definition (name, description, schema, validation, implementation)
2. **No Duplication**: Tool metadata is defined once in the tool itself, not scattered across provider files
3. **Easy Extension**: Add new tools by creating a class and adding to the constructor array
4. **Consistent Interface**: All tools follow the same pattern and validation approach
5. **Fail-Fast Validation**: Provider validates that tools implement the interface properly on startup
6. **Dynamic Tool Registration**: Tools are discovered and registered automatically
7. **Type Safety**: Full TypeScript support with proper error handling

### Usage Pattern for Other Providers

This architecture pattern can be replicated across all tool providers:

```typescript
// For any provider
export class SomeProvider implements ToolProvider {
  private tools: Map<string, SomeTool> = new Map();

  constructor() {
    this.registerTools([
      Tool1Class,
      Tool2Class,
      Tool3Class
    ]);
  }

  // Dynamic tool execution and metadata generation
}
```

This creates a maintainable, extensible system where adding new tools requires minimal boilerplate and ensures consistency across the entire codebase.

## Chat Import System (Claude Desktop Integration)

### Overview
The application provides a chat import system that allows preserving conversations from Claude Desktop into the enterprise app for viewing and future reference. This functionality has been moved from backend system tools to a frontend-first approach for better architecture.

### Components

#### 1. Frontend Chat Import Service
- **Location**: `/src/services/chatImport.ts`
- **Purpose**: Handle chat imports from Claude Desktop with format conversion
- **Features**: Automatic title generation, metadata preservation, error handling

#### 2. API Endpoint
- **Endpoint**: `POST /chats/import`
- **Purpose**: Dedicated endpoint for importing Claude Desktop conversations
- **Authentication**: Uses default-user (can be extended for multi-user)

#### 3. Data Format
**Input Format (Claude Desktop)**:
```json
{
  "chatHistory": [
    {
      "role": "user",
      "content": "Hello! Can you help me understand neural networks?",
      "timestamp": "2025-09-12T10:00:00.000Z"
    },
    {
      "role": "assistant", 
      "content": "I'd be happy to help explain neural networks...",
      "timestamp": "2025-09-12T10:00:30.000Z"
    }
  ],
  "title": "Neural Networks Discussion",
  "summary": "Completed explanation of neural networks",
  "reason": "User requested understanding with examples",
  "metadata": {
    "source": "Claude Desktop",
    "topic": "Machine Learning"
  }
}
```

**Response Format**:
```json
{
  "success": true,
  "importedChatId": "chat_1234567890_abcdef123",
  "importedChatTitle": "Neural Networks Discussion",
  "importedMessageCount": 4,
  "message": "Chat imported successfully from Claude Desktop"
}
```

### Testing Instructions

#### Manual API Testing

**1. Test Chat Import Endpoint**
```bash
# Start the application
npm run dev

# Test the import endpoint
curl -X POST http://localhost:8081/chats/import \
  -H "Content-Type: application/json" \
  -d '{
    "chatHistory": [
      {
        "role": "user",
        "content": "Hello! Can you help me with Python programming?",
        "timestamp": "2025-09-12T10:00:00.000Z"
      },
      {
        "role": "assistant",
        "content": "I'\''d be happy to help you with Python programming! Python is a versatile, readable programming language that'\''s great for beginners and professionals alike.",
        "timestamp": "2025-09-12T10:00:30.000Z"
      },
      {
        "role": "user",
        "content": "Can you show me how to create a simple function?",
        "timestamp": "2025-09-12T10:01:00.000Z"
      },
      {
        "role": "assistant",
        "content": "Certainly! Here'\''s how to create a simple function in Python:\n\n```python\ndef greet(name):\n    return f\"Hello, {name}!\"\n\n# Call the function\nresult = greet(\"Alice\")\nprint(result)  # Output: Hello, Alice!\n```",
        "timestamp": "2025-09-12T10:01:45.000Z"
      }
    ],
    "title": "Python Programming Basics",
    "summary": "Explained Python functions with examples",
    "reason": "User wanted to learn Python programming fundamentals",
    "metadata": {
      "source": "Claude Desktop",
      "topic": "Programming",
      "language": "Python",
      "session_duration": "2 minutes"
    }
  }'
```

**Expected Response:**
```json
{
  "success": true,
  "importedChatId": "chat_1757701646912_s9chsr8p1",
  "importedChatTitle": "Python Programming Basics",
  "importedMessageCount": 4,
  "message": "Chat imported successfully from Claude Desktop"
}
```

**2. Verify Chat Import**
```bash
# List all chats to see the imported chat
curl http://localhost:8081/chats

# Get specific imported chat
curl http://localhost:8081/chats/chat_1757701646912_s9chsr8p1

# Check chat metadata
curl http://localhost:8081/chats/chat_1757701646912_s9chsr8p1/variables
```

**3. Test Error Handling**
```bash
# Test with missing chatHistory
curl -X POST http://localhost:8081/chats/import \
  -H "Content-Type: application/json" \
  -d '{"title": "Test Chat"}'

# Expected: 400 error with message about chatHistory required

# Test with empty chatHistory
curl -X POST http://localhost:8081/chats/import \
  -H "Content-Type: application/json" \
  -d '{"chatHistory": []}'

# Expected: 400 error with message about non-empty array required
```

#### Frontend Testing

**1. Using Frontend Service**
```typescript
// In browser console or test file
import { chatImportService } from '/src/services/chatImport.ts';

const testImport = async () => {
  const result = await chatImportService.importChat({
    chatHistory: [
      {
        role: 'user',
        content: 'Test message from frontend',
        timestamp: new Date().toISOString()
      },
      {
        role: 'assistant',
        content: 'Test response from frontend',
        timestamp: new Date().toISOString()
      }
    ],
    title: 'Frontend Test Import',
    metadata: { source: 'frontend-test' }
  });
  
  console.log('Import result:', result);
};

testImport();
```

**2. Using Unified API**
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

testApiImport();
```

#### Automated Testing Script

**Create Test Script**:
```javascript
// test-chat-import-api.js
const testChatImportAPI = async () => {
  const baseUrl = 'http://localhost:8081';
  
  console.log('🧪 Testing Chat Import API...\n');
  
  // Test 1: Successful import
  console.log('Test 1: Valid chat import');
  try {
    const response = await fetch(`${baseUrl}/chats/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chatHistory: [
          { role: 'user', content: 'Test question about AI' },
          { role: 'assistant', content: 'Test answer about AI capabilities' }
        ],
        title: 'AI Discussion Test',
        metadata: { test: true }
      })
    });
    
    const result = await response.json();
    console.log('✅ Success:', result);
    
    // Verify chat was created
    const chatResponse = await fetch(`${baseUrl}/chats/${result.importedChatId}`);
    const chatData = await chatResponse.json();
    console.log('✅ Chat verified:', chatData.chat.title);
    
  } catch (error) {
    console.error('❌ Test 1 failed:', error);
  }
  
  // Test 2: Error handling
  console.log('\nTest 2: Invalid request (missing chatHistory)');
  try {
    const response = await fetch(`${baseUrl}/chats/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Invalid Test' })
    });
    
    const result = await response.json();
    if (!result.success && result.error) {
      console.log('✅ Error handling works:', result.error);
    } else {
      console.error('❌ Error handling failed');
    }
    
  } catch (error) {
    console.error('❌ Test 2 failed:', error);
  }
};

// Run tests
testChatImportAPI();
```

**Run Test Script**:
```bash
# Make sure app is running
npm run dev

# In another terminal
node test-chat-import-api.js
```

#### Integration Testing Checklist

- [ ] **API Endpoint**: `POST /chats/import` accepts valid requests
- [ ] **Data Conversion**: Claude Desktop format converts to internal messages
- [ ] **Chat Creation**: New chats appear in chat list immediately
- [ ] **Real-time Updates**: SSE streaming notifies frontend of new chats
- [ ] **Metadata Storage**: Import metadata stored in chat context variables
- [ ] **Title Generation**: Auto-generates titles from first user message
- [ ] **Error Handling**: Returns proper error messages for invalid requests
- [ ] **Frontend Service**: ChatImportService works with unified API
- [ ] **UI Integration**: Imported chats display correctly in ChatPage
- [ ] **Variable Substitution**: Import metadata accessible in chat context

#### Performance Testing

**Load Test Script**:
```bash
# Test multiple concurrent imports
for i in {1..10}; do
  curl -X POST http://localhost:8081/chats/import \
    -H "Content-Type: application/json" \
    -d "{
      \"chatHistory\": [
        {\"role\": \"user\", \"content\": \"Load test message $i\"},
        {\"role\": \"assistant\", \"content\": \"Load test response $i\"}
      ],
      \"title\": \"Load Test Chat $i\"
    }" &
done
wait
```

This comprehensive testing ensures the chat import system works reliably across all integration points.

## Dynamic Path Management System (AGLIT_AI_PATH)

### Overview
The application implements a comprehensive path management system that enables dynamic app location detection across development, bundled app, and custom installation scenarios. This ensures the app works correctly regardless of where it's installed on macOS.

### Key Components

#### 1. PathManager Utility
- **Location**: `/packages/api/src/utils/path-manager.ts`
- **Purpose**: Centralized path detection and environment variable management
- **Features**: Auto-detection, environment variable support, cross-scenario compatibility

#### 2. Path Detection Logic
```typescript
export class PathManager {
  static getAppInstallationPath(): string {
    // 1. Environment variable (highest priority)
    if (process.env.AGLIT_AI_PATH) {
      return process.env.AGLIT_AI_PATH;
    }

    // 2. App bundle detection for macOS
    if (execPath.includes('.app/Contents/')) {
      const appBundlePath = execPath.split('.app/Contents/')[0] + '.app';
      return path.join(appBundlePath, 'Contents/Resources/app.asar.unpacked');
    }

    // 3. Development fallback
    return process.cwd();
  }
}
```

#### 3. Installation Scenarios Supported

**Development Environment**:
```bash
/Users/developer/Projects/enterprise-desktop
```

**macOS App Bundle**:
```bash
/Applications/AGLIT AI.app/Contents/Resources/app.asar.unpacked
```

**Custom Installation** (via AGLIT_AI_PATH):
```bash
export AGLIT_AI_PATH="/opt/aglit-ai"
# App will use this path regardless of actual location
```

#### 4. Integration Points

**MCP Configuration Generation**:
- Claude Desktop Manager uses `PathManager.getMCPStandalonePath()`
- ChatGPT Desktop Manager uses `PathManager.createEnvironmentWithPath()`
- Agent Management Service uses dynamic paths for browser tools

**Auto-Configuration**:
```json
{
  "mcpServers": {
    "Executive Assistant": {
      "command": "node",
      "args": [
        "/dynamic/path/dist-electron/desktop-app/electron/mcp-server/standalone.js",
        "--agent-id",
        "executive-assistant-default"
      ],
      "env": {
        "AGLIT_AI_PATH": "/dynamic/path"
      }
    }
  }
}
```

### Benefits

1. **Installation Flexibility**: Works in `/Applications`, custom directories, or development
2. **Zero Configuration**: Auto-detects installation location without user input
3. **Environment Override**: `AGLIT_AI_PATH` allows manual path specification
4. **Bundled App Support**: Correctly handles `.app/Contents/Resources/app.asar.unpacked` structure
5. **Development Friendly**: Seamlessly works in dev environment with `process.cwd()`

### Usage Examples

**Setting Custom Installation Path**:
```bash
# For custom installation locations
export AGLIT_AI_PATH="/opt/aglit-ai"

# App will use this path for all MCP server configurations
```

**Testing Path Detection**:
```bash
# Test auto-configuration
curl -X POST http://localhost:8081/configure-claude-desktop

# Verify generated paths
cat ~/Library/Application\ Support/Claude/claude_desktop_config.json
```

**Development vs Production**:
```typescript
// Development
PathManager.getAppInstallationPath()
// Returns: /Users/dev/Projects/enterprise-desktop

// Production Bundle
PathManager.getAppInstallationPath()
// Returns: /Applications/AGLIT AI.app/Contents/Resources/app.asar.unpacked

// Custom Installation
PathManager.getAppInstallationPath()
// Returns: $AGLIT_AI_PATH value
```

### Migration from Hardcoded Paths

**Before** (Hardcoded):
```typescript
const mcpPath = process.cwd() + "/dist-electron/desktop-app/electron/mcp-server/standalone.js";
```

**After** (Dynamic):
```typescript
const mcpPath = PathManager.getMCPStandalonePath();
```

This system ensures the entire app ecosystem respects installation location and works correctly in all deployment scenarios.

## Testing Convention

### Framework Stack
- **Unit Tests**: Jest + React Testing Library (mocked dependencies)
- **Integration Tests**: Custom HTTP testing (real API calls)
- **E2E Tests**: Playwright (browser automation)

### Test Organization

```
tests/
├── unit/                       # Unit tests (mocked dependencies)
│   ├── components/
│   │   ├── agents/
│   │   │   ├── AgentToolSelection.test.tsx
│   │   │   ├── ToolCard.test.tsx
│   │   │   ├── CategoryFilter.test.tsx
│   │   │   ├── ToolConfigureDialog.test.tsx
│   │   │   └── ToolsPagination.test.tsx
│   │   ├── chat/
│   │   │   ├── ChatPage.test.tsx
│   │   │   └── MessageComponent.test.tsx
│   │   └── tools/
│   │       └── ToolsPage.test.tsx
│   ├── hooks/
│   │   ├── useToolExecution.test.tsx
│   │   ├── useOAuth.test.tsx
│   │   ├── useHealthCheck.test.tsx
│   │   ├── useAgentTools.test.tsx
│   │   └── useTools.test.tsx
│   ├── services/
│   │   ├── api.test.ts
│   │   ├── chatImport.test.ts
│   │   ├── agent-router.test.ts
│   │   ├── ipc-rest-adapter.test.ts
│   │   └── toolUtils.test.ts
│   ├── stores/
│   │   ├── chatStateStore.test.ts
│   │   ├── messageStore.test.ts
│   │   └── agentStore.test.ts
│   └── providers/
│       ├── browser-tools/
│       │   ├── browser-provider.test.ts
│       │   ├── navigate-tool.test.ts
│       │   ├── click-element-tool.test.ts
│       │   └── extract-content-tool.test.ts
│       ├── agent-builder/
│       │   ├── agent-builder-provider.test.ts
│       │   ├── create-agent-tool.test.ts
│       │   ├── execute-tool.test.ts
│       │   └── list-agents-tool.test.ts
│       └── terminal/
│           └── terminal-provider.test.ts
├── integration/                # API integration tests
│   ├── conversation-complete-test.ts
│   ├── resume-delegation-api.test.ts
│   ├── chat-import-api.test.ts
│   └── tool-execution-api.test.ts
├── e2e/                        # End-to-end browser tests
│   ├── delegate-iterative.spec.ts
│   ├── browser-tools-test.spec.ts
│   ├── resume-analysis.spec.ts
│   └── browser-delegate.spec.ts
├── setup.ts                    # Global test setup
└── README.md                   # Testing documentation
```

### Running Tests
```bash
# Unit tests only (default)
npm test

# Integration tests (requires server)
npm run test:integration

# E2E tests (browser automation)
npm run test:e2e

# All tests
npm run test:all
```

### Testing Patterns

#### Component Tests (Unit)
```typescript
// Mock all dependencies, test component behavior
describe('ToolCard', () => {
  it('renders and handles selection', () => {
    const onSelect = jest.fn();
    render(<ToolCard tool={mockTool} onSelect={onSelect} />);
    fireEvent.click(screen.getByRole('button'));
    expect(onSelect).toHaveBeenCalledWith(mockTool);
  });
});
```

#### Hook Tests (Unit)
```typescript
// Mock external dependencies, test hook logic
jest.mock('../../src/utils/toolUtils');
describe('useToolExecution', () => {
  it('executes tool and manages state', async () => {
    mockMakeRequest.mockResolvedValue(mockResponse);
    const { result } = renderHook(() => useToolExecution());
    await act(() => result.current.executeTool('test-tool', {}));
    expect(result.current.executing).toBe(false);
  });
});
```

#### Provider Tests (Unit)
```typescript
// Mock browser sessions, test tool interface compliance
describe('NavigateTool', () => {
  it('implements interface and executes', async () => {
    const result = await tool.execute(mockSession, { url: 'https://example.com' });
    expect(mockSession.page.goto).toHaveBeenCalled();
    expect(result.result).toBeDefined();
  });
});
```

### Coverage Requirements
- **Components**: 80% line coverage
- **Hooks**: 90% line coverage
- **Services**: 85% line coverage
- **Providers**: 75% line coverage

### Mock Strategies
```typescript
// Mock entire API service
jest.mock('../../src/services/api', () => ({ api: { createChat: jest.fn() } }));

// Mock Zustand stores
jest.mock('../../src/stores/chatStateStore', () => ({
  useChatStateStore: jest.fn(() => ({ chats: [], addChat: jest.fn() }))
}));
```

### Development Commands
```bash
# Build & Check
npm run build:electron
npm run type-check
npm run lint

# Testing
npm test                    # Unit tests
npm run test:integration   # API tests
npm run test:e2e          # Browser tests
npm run test:all          # All tests
```

## Claude CLI MCP Integration Troubleshooting

### Enable Locally Path Issues

**Problem**: The "Enable Locally" section in the Agents page shows incorrect absolute paths for Claude CLI commands, causing ENOENT errors when users copy and paste the commands.

**Root Cause**:
- The AgentsPage.tsx hardcoded absolute paths in the CLI snippet generation
- Claude CLI runs commands from the current project directory, not from the absolute path location
- Absolute paths fail because Claude CLI uses a different working directory

**Solution**:
- Fixed in `src/pages/AgentsPage.tsx` line 392 to use relative paths
- Changed from: `"node /Users/.../dist-electron/desktop-app/electron/mcp-server/standalone.js --agent-id ${current.id}"`
- Changed to: `"node dist-electron/desktop-app/electron/mcp-server/standalone.js --agent-id ${current.id}"`

**Files Affected**:
- `src/pages/AgentsPage.tsx` - Enable Locally CLI snippet generation
- `packages/types/src/path-utils.ts` - PathManager with relative path methods
- `packages/api/src/services/claude-desktop-manager.ts` - Uses PathManager for config generation

**Production Compatibility**: The relative path structure works in both development and production Electron builds since electron-builder includes `"dist-electron/**"` in the packaged files.

**Testing**:
- Verify "Enable Locally" shows relative paths in the UI
- Test that copied commands work when run from the project directory
- Confirm MCP servers connect successfully in Claude CLI without ENOENT errors
