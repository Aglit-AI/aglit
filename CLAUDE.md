# Claude Code Environment Documentation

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

### Development Commands

#### Build & Development
```bash
npm run dev          # Start development server
npm run build:electron   # Build TypeScript (electron)
npm run typecheck    # Run TypeScript checks
npm run lint         # Run linting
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

#### Debug Information
- Context optimization logs show input/output sizes
- Message processing includes token estimation
- System prompt explains variable format to model

This system provides efficient context management while maintaining full data fidelity for both UI display and model conversations.