import React from 'react';
import { renderSpecializedResult } from '../utils/resultRenderers';

interface ToolOutputProps {
  result: any;
  toolName: string;
  className?: string;
}

export const ToolOutput: React.FC<ToolOutputProps> = ({ result, toolName, className = '' }) => {
  if (!result) {
    return null;
  }

  // Handle MCP format - extract the actual result
  let actualResult = result;
  if (result.result) {
    actualResult = result.result;
  }

  // First check for structuredContent as mentioned by user for tool rendering
  let displayContent = actualResult;
  if (actualResult.structuredContent) {
    displayContent = actualResult.structuredContent;
  } else if (actualResult.content) {
    // Handle both array and string content formats
    if (typeof actualResult.content === 'string') {
      // Updated format: content is a direct string
      displayContent = actualResult.content;
    } else if (Array.isArray(actualResult.content)) {
      // Legacy format: content is an array of content blocks
      displayContent = actualResult.content.map((block: any) => {
        if (block.type === 'text') return block.text;
        return JSON.stringify(block, null, 2);
      }).join('\n');
    }
  }

  return (
    <div className={`bg-white p-3 rounded border ${className}`}>
      <div className="text-sm text-gray-600 mb-2">Result:</div>
      {renderSpecializedResult(actualResult, toolName) || (
        <pre className="text-sm text-gray-800 whitespace-pre-wrap max-h-60 overflow-y-auto">
          {typeof displayContent === 'string' ? displayContent : JSON.stringify(displayContent, null, 2)}
        </pre>
      )}
    </div>
  );
};