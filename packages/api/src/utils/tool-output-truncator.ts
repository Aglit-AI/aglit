import { CallToolResult } from '@aglit-ai/types';
import { FileStorageManager } from '../services/core/file-storage-manager';
import * as crypto from 'crypto';

const MAX_CHARACTERS = 4000;

interface ToolExecutionRecord {
  executionId: string;
  timestamp: string;
  agentId: string;
  sessionId: string;
  toolName: string;
  request: {
    toolName: string;
    arguments: any;
    context?: any;
  };
  response: CallToolResult;
}

/**
 * Truncate tool output if it exceeds 4K characters and store full version to disk
 */
export async function truncateToolOutput(
  result: CallToolResult,
  options: {
    agentId: string;
    sessionId: string;
    toolName: string;
    arguments: any;
    context?: any;
    storageManager: FileStorageManager;
  }
): Promise<CallToolResult> {
  const { agentId, sessionId, toolName, arguments: args, context, storageManager } = options;

  // Calculate total character count
  const resultString = JSON.stringify(result);
  const characterCount = resultString.length;

  // If under limit, return as-is
  if (characterCount <= MAX_CHARACTERS) {
    return result;
  }

  // Generate unique execution ID
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const randomSuffix = crypto.randomBytes(4).toString('hex');
  const executionId = `${timestamp}_${randomSuffix}`;

  // Create tool execution record
  const record: ToolExecutionRecord = {
    executionId,
    timestamp: new Date().toISOString(),
    agentId,
    sessionId,
    toolName,
    request: {
      toolName,
      arguments: args,
      context
    },
    response: result
  };

  // Store full request and response to disk using StorageManager
  const storagePath = `agents/${agentId}/sessions/${sessionId}/tool-use/${executionId}`;

  try {
    // Store request
    await storageManager.put(storagePath, 'request', record.request);

    // Store response
    await storageManager.put(storagePath, 'response', record.response);

    console.log(`📦 [ToolOutputTruncator] Stored full output (${characterCount} chars) at: ${storagePath}`);
  } catch (error) {
    console.error(`❌ [ToolOutputTruncator] Failed to store full output:`, error);
    // Continue with truncation even if storage fails
  }

  // Get the full storage path for user hints
  const fullPath = storageManager.getFullFilePath([storagePath], { ensureDirectory: false });

  // Create truncated result with helpful hints
  const truncatedContent = `[Output truncated - exceeded ${MAX_CHARACTERS} character limit (actual: ${characterCount.toLocaleString()} chars)]

📁 Full output stored at:
   ${fullPath}/response.json

🔍 View full output:
   cat "${fullPath}/response.json" | jq .

🔎 Search in output:
   grep -r "search-term" "${fullPath}/"

📋 View request details:
   cat "${fullPath}/request.json" | jq .

💡 The complete tool execution data is preserved for your analysis.`;

  // Return truncated result
  return {
    content: [
      {
        type: 'text',
        text: truncatedContent
      }
    ],
    isError: result.isError,
    _meta: {
      ...result._meta,
      truncated: true,
      originalSize: characterCount,
      truncatedSize: truncatedContent.length,
      storagePath: fullPath,
      executionId
    }
  };
}
