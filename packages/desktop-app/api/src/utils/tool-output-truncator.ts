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

  // Extract text content and truncate at the end
  const textContent = result.content
    .filter((c: any) => c.type === 'text')
    .map((c: any) => c.text)
    .join('\n\n');

  const nonTextContent = result.content.filter((c: any) => c.type !== 'text');
  const preservedContent = nonTextContent.slice(0, 5); // keep a few non-text entries (screenshots, etc.)

  // Keep first ~3900 chars, leave room for truncation notice
  const truncatedText = textContent.substring(0, 3900);

  const truncationNotice = `

... [Output truncated - ${characterCount.toLocaleString()} total chars, showing first 3900]

📁 Full output: ${fullPath}/response.json`;

  // Return truncated result
  const truncatedContent: CallToolResult['content'] = [
    {
      type: 'text',
      text: truncatedText + truncationNotice
    },
    ...preservedContent
  ];

  return {
    content: truncatedContent,
    isError: result.isError,
    _meta: {
      ...result._meta,
      truncated: true,
      originalSize: characterCount,
      truncatedSize: truncatedText.length + truncationNotice.length,
      storagePath: fullPath,
      executionId
    }
  };
}
