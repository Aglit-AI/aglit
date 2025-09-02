import React from 'react';

import { CalendarEventsList } from '../../tools/CalendarEventsList';
import { ContactSearchResults } from '../../tools/ContactSearchResults';
import { ConversationComplete } from '../../tools/ConversationComplete';
import { DriveFileList } from '../../tools/DriveFileList';
import { DriveFilePreview } from '../../tools/DriveFilePreview';
import { GenericResult } from '../../tools/GenericResult';
import { GmailMessageList } from '../../tools/GmailMessageList';
import { GmailSendResult } from '../../tools/GmailSendResult';

interface ToolResultRenderer {
  component: React.ComponentType<any>;
  validator: (result: any) => boolean;
  propMapper: (
    result: any,
    toolName: string,
    onReauth?: () => void,
    originalArgs?: Record<string, any>
  ) => any;
}

/**
 * Registry mapping tool names to their specialized result components
 */
const TOOL_RESULT_REGISTRY: Record<string, ToolResultRenderer> = {
  // Gmail tools
  google_gmail_list: {
    component: GmailMessageList,
    validator: result => Array.isArray(result),
    propMapper: result => ({ messages: result }),
  },
  google_gmail_send: {
    component: GenericResult,
    validator: result => !!result,
    propMapper: result => ({
      result: {
        success: true,
        message: `Email sent successfully${result?.messageId ? ` (ID: ${result.messageId})` : ''}`,
      },
    }),
  },
  outlook_send: {
    component: GenericResult,
    validator: result => !!result,
    propMapper: result => ({
      result: {
        success: true,
        message: `Email sent successfully${result?.messageId ? ` (ID: ${result.messageId})` : ''}`,
      },
    }),
  },

  // Contact tools
  google_find_contact: {
    component: ContactSearchResults,
    validator: result => result && typeof result === 'object',
    propMapper: (result, toolName, onReauth) => ({ data: result, onReauth }),
  },

  // Calendar tools
  google_calendar_list: {
    component: CalendarEventsList,
    validator: result => Array.isArray(result),
    propMapper: result => ({ events: result }),
  },

  // Drive tools
  google_drive_list: {
    component: DriveFileList,
    validator: result => Array.isArray(result),
    propMapper: result => ({ files: result }),
  },
  google_drive_read_file: {
    component: DriveFilePreview,
    validator: result => result && typeof result === 'object' && result.fileId && result.fileName,
    propMapper: result => ({ result }),
  },

  // System tools
  conversation_complete: {
    component: ConversationComplete,
    validator: result => result && typeof result === 'object',
    propMapper: result => ({ result }),
  },
};

/**
 * Find a matching tool renderer by checking exact match first, then partial matches
 */
function findToolRenderer(toolName: string): ToolResultRenderer | null {
  console.log(`🔍 findToolRenderer: Looking for renderer for tool "${toolName}"`);
  console.log(`🔍 Available tools in registry:`, Object.keys(TOOL_RESULT_REGISTRY));

  // First try exact match
  if (TOOL_RESULT_REGISTRY[toolName]) {
    console.log(`✅ Found exact match for "${toolName}"`);
    return TOOL_RESULT_REGISTRY[toolName];
  }

  // Then try partial matches for flexibility (e.g., tool variants)
  for (const [registeredName, renderer] of Object.entries(TOOL_RESULT_REGISTRY)) {
    const lastPart = registeredName.split('_').pop() || '';
    console.log(`🔍 Checking partial match: "${toolName}".includes("${lastPart}")`);

    if (toolName.includes(lastPart)) {
      console.log(`✅ Found partial match for "${toolName}" -> "${registeredName}"`);
      return renderer;
    }
  }

  console.log(`❌ No renderer found for "${toolName}"`);
  return null;
}

/**
 * Render specialized result components for different tool types
 */
export function renderSpecializedResult(
  result: any,
  toolName: string,
  onReauth?: () => void,
  originalArgs?: Record<string, any>
): React.ReactElement | null {
  console.log(`🔍 renderSpecializedResult called with:`, {
    toolName,
    resultType: typeof result,
    isArray: Array.isArray(result),
    resultLength: Array.isArray(result) ? result.length : 'N/A',
  });

  const renderer = findToolRenderer(toolName);

  if (!renderer) {
    console.log(`❌ No renderer found for tool "${toolName}"`);
    return null;
  }

  console.log(`🔍 Found renderer, checking validation...`);
  const isValidResult = renderer.validator(result);
  console.log(`🔍 Validation result:`, isValidResult);

  if (!isValidResult) {
    console.log(`❌ Validation failed for tool "${toolName}"`);
    return null;
  }

  const Component = renderer.component;
  const props = renderer.propMapper(result, toolName, onReauth, originalArgs);

  console.log(`✅ ${toolName} detected, rendering specialized component with props:`, props);
  return <Component {...props} />;
}
