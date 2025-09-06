import React from 'react';

import { CalendarEventsList } from '../../tools/CalendarEventsList';
import { ContactSearchResults } from '../../tools/ContactSearchResults';
import { ConversationComplete } from '../../tools/ConversationComplete';
import { DriveFileList } from '../../tools/DriveFileList';
import { DriveFilePreview } from '../../tools/DriveFilePreview';
import { DriveMultipleFilesPreview } from '../../tools/DriveMultipleFilesPreview';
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
    validator: result =>
      Array.isArray(result) ||
      (result &&
        typeof result === 'object' &&
        result.success === true &&
        Array.isArray(result.data)),
    propMapper: result => ({
      messages: result && typeof result === 'object' && result._meta?.toolResult
        ? result._meta.toolResult
        : result && typeof result === 'object' && result.success === true 
        ? result.data?.forUI || result.data 
        : result,
    }),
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
    validator: result =>
      result &&
      typeof result === 'object' &&
      (result.success === true || result.results !== undefined),
    propMapper: (result, toolName, onReauth) => ({
      data: result && typeof result === 'object' && result._meta?.toolResult
        ? result._meta.toolResult
        : result.success === true ? result.data?.forUI || result.data : result,
      onReauth,
    }),
  },

  // Calendar tools
  google_calendar_list: {
    component: CalendarEventsList,
    validator: result =>
      Array.isArray(result) ||
      (result &&
        typeof result === 'object' &&
        result.success === true &&
        Array.isArray(result.data)),
    propMapper: result => ({
      events: result && typeof result === 'object' && result._meta?.toolResult
        ? result._meta.toolResult
        : result && typeof result === 'object' && result.success === true 
        ? result.data?.forUI || result.data 
        : result,
    }),
  },

  // Drive tools
  google_drive_list: {
    component: DriveFileList,
    validator: result =>
      Array.isArray(result) ||
      (result &&
        typeof result === 'object' &&
        result.success === true &&
        Array.isArray(result.data)),
    propMapper: result => ({
      files: result && typeof result === 'object' && result._meta?.toolResult
        ? result._meta.toolResult
        : result && typeof result === 'object' && result.success === true 
        ? result.data?.forUI || result.data 
        : result,
    }),
  },
  google_drive_read_files: {
    component: DriveMultipleFilesPreview,
    validator: result => {
      // Handle both wrapped and unwrapped result formats
      const data = result && typeof result === 'object' && result.success === true && result.data?.forUI
        ? result.data.forUI
        : result && typeof result === 'object' && result.success === true && result.data
        ? result.data
        : result;
      
      // Check for multiple files format
      return data && typeof data === 'object' && Array.isArray(data.files) && typeof data.totalFiles === 'number';
    },
    propMapper: result => {
      const data = result && typeof result === 'object' && result.success === true && result.data?.forUI
        ? result.data.forUI
        : result && typeof result === 'object' && result.success === true && result.data
        ? result.data
        : result;
      
      return { result: data };
    },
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
  // First try exact match
  if (TOOL_RESULT_REGISTRY[toolName]) {
    return TOOL_RESULT_REGISTRY[toolName];
  }

  // Then try partial matches for flexibility (e.g., tool variants)
  for (const [registeredName, renderer] of Object.entries(TOOL_RESULT_REGISTRY)) {
    const lastPart = registeredName.split('_').pop() || '';
    if (toolName.includes(lastPart)) {
      return renderer;
    }
  }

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
  // Handle error results first
  if (result && typeof result === 'object' && result.success === false) {
    return (
      <GenericResult
        result={{
          success: false,
          message: result.error || 'Operation failed',
          errorType: result.errorType,
          providerId: result.providerId,
        }}
        onReauth={onReauth}
      />
    );
  }

  const renderer = findToolRenderer(toolName);
  if (!renderer) {
    return null;
  }

  // For MCP results, look for structured data in _meta.toolResult first
  // Then fall back to legacy forUI format
  const dataToValidate =
    result && typeof result === 'object' && result._meta?.toolResult
      ? result._meta.toolResult
      : result && typeof result === 'object' && result.success === true && result.data?.forUI
      ? result.data.forUI
      : result && typeof result === 'object' && result.success === true && result.data
      ? result.data
      : result;

  const isValidResult = renderer.validator(dataToValidate);

  if (!isValidResult) {
    return null;
  }

  const Component = renderer.component;
  const props = renderer.propMapper(result, toolName, onReauth, originalArgs);

  return <Component {...props} />;
}
