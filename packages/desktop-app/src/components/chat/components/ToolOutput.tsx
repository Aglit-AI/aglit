import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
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

  const contentString = typeof displayContent === 'string' ? displayContent : JSON.stringify(displayContent, null, 2);

  return (
    <div className={`bg-white dark:bg-dark-surface-100 p-3 rounded border border-warm-200 dark:border-dark-surface-300 ${className}`}>
      <div className="text-sm text-gray-600 dark:text-gray-400 mb-2">Result:</div>
      {renderSpecializedResult(actualResult, toolName) || (
        <div className="prose prose-sm dark:prose-invert max-w-none max-h-60 overflow-y-auto">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>
            {contentString}
          </ReactMarkdown>
        </div>
      )}
    </div>
  );
};