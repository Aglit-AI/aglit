# Claude Code Environment Documentation

## Context Optimization System

### Overview
The application implements an advanced context optimization system that reduces token usage by storing large content in variables and using preview+variable format for AI model conversations.

### Key Components

#### 1. Tool Response Structure
- **forUI**: Rich UI representation with full data for display
- **forModel**: Context-optimized data with preview+variable format
- Uses `data.forModel` and `data.forUI` nested structure in `ToolExecutionSuccessResponse<T>`

#### 2. Context Management
- **File**: `/electron/services/context-manager.ts`
- **Methods**: 
  - `createVariable(content, chatId)` - Store content and return variable name
  - `substituteVariables(text, chat)` - Replace ${VAR_X} with actual content
- **Storage**: Chat-specific variable storage for memory efficiency

#### 3. Context Middleware
- **File**: `/electron/tools/middleware/context-middleware.ts`
- **Purpose**: Optimizes tool responses by creating variables for long content
- **Format**: `"Preview text...${VAR_1}"` for strings > 1000 characters
- **Method**: `processDataRecursively()` handles nested objects and arrays

#### 4. Google Tools Integration
- **File**: `/electron/tools/providers/google/google-tools.ts`
- **Optimization**: Google Drive responses use preview+variable format
- **Example**: `"Document: My File.pdf (15KB)...${VAR_1}"`
- Variables include full file metadata and content

### Message Processing Pipeline

#### 1. Tool Execution (Agent Chat Service)
```typescript
// In streamChat() method - lines 246-338
if (msg.toolExecutions && msg.toolExecutions.length > 0) {
  const toolResult = exec.result?.data?.forModel || exec.result;
  return `[Tool: ${exec.tool}] ${JSON.stringify(toolResult)}`;
}
```

#### 2. Variable Substitution
- Context middleware substitutes `${VAR_X}` references with actual content
- Only happens when sending to AI model, not in UI display
- Preserves context space while maintaining full data access

#### 3. Model Request Building
- **Shared Method**: `buildModelRequest()` in agent-chat-service.ts
- Used by both `streamChat()` and `getRawModelRequest()`
- Ensures consistent message processing for exports

### Export Functionality

#### 1. Raw Model Request Export
- **Endpoint**: `/chats/:userId/:chatId/raw-model-request`
- **Frontend Hook**: `useRawModelRequest()` in `/src/hooks/useChat.ts`
- **Returns**: Verbatim request sent to Ollama including system prompt

#### 2. Chat Export Structure
```json
{
  "chatId": "chat-123",
  "title": "Chat Title", 
  "messages": [...], // Original UI messages
  "rawModelRequest": {
    "model": "qwen2.5-coder:7b",
    "messages": [...], // Processed messages with variables substituted
    "stream": true,
    "options": {...}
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