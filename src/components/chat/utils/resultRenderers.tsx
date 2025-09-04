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
    validator: result =>
      Array.isArray(result) ||
      (result &&
        typeof result === 'object' &&
        result.success === true &&
        Array.isArray(result.data)),
    propMapper: result => ({
      messages:
        result && typeof result === 'object' && result.success === true ? result.data : result,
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
      data: result.success === true ? result.data : result,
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
      events:
        result && typeof result === 'object' && result.success === true ? result.data : result,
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
      files: result && typeof result === 'object' && result.success === true ? result.data : result,
    }),
  },
  google_drive_read_file: {
    component: DriveFilePreview,
    validator: result => {
      console.log('🔍 google_drive_read_file validator called with result:', result);
      
      // Handle both wrapped and unwrapped result formats
      const data = result && typeof result === 'object' && result.success === true && result.data
        ? result.data
        : result;
        
      console.log('🔍 google_drive_read_file extracted data:', data);
      console.log('🔍 google_drive_read_file validation checks:', {
        hasData: !!data,
        isObject: typeof data === 'object',
        hasFileId: data && data.fileId,
        hasFileName: data && data.fileName,
        hasUrl: data && data.url,
        hasSignedUrl: data && data.signedUrl
      });
      
      // New clean format: just check for required fields
      const isValid = data && typeof data === 'object' && data.fileId && data.fileName && data.url && data.signedUrl;
      console.log('🔍 google_drive_read_file validation result:', isValid);
      
      return isValid;
    },
    propMapper: result => {
      const data = result && typeof result === 'object' && result.success === true && result.data
        ? result.data
        : result;
      
      // Map new clean format to the format the original component expects
      return { 
        result: {
          fileId: data.fileId,
          fileName: data.fileName,
          mimeType: data.mimeType,
          size: data.size,
          content: data.parsedContent || '', // Map parsedContent to content
          driveUrl: data.url,
          documentPreview: {
            hasParsedContent: !!data.parsedContent,
            hasDocumentMetadata: true, // Always show iframe option
            parsedContent: data.parsedContent || null,
            documentMetadata: `https://drive.google.com/file/d/${data.fileId}/preview`, // iframe URL
            originalDocument: {
              fileId: data.fileId,
              fileName: data.fileName,
              mimeType: data.mimeType,
              size: data.size,
              webViewLink: data.url,
              downloadLink: data.signedUrl,
            },
            supportsToggle: !!data.parsedContent
          }
        }
      };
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
    hasSuccess: result && typeof result === 'object' && 'success' in result,
    successValue: result && typeof result === 'object' ? result.success : 'N/A',
  });
  
  // Special debug for google_drive_read_file
  if (toolName === 'google_drive_read_file') {
    console.log(`🔍🔍 SPECIAL DEBUG - google_drive_read_file result:`, JSON.stringify(result, null, 2));
  }

  // Handle error results first
  if (result && typeof result === 'object' && result.success === false) {
    console.log(`❌ Error result detected for "${toolName}", showing GenericResult`);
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
    console.log(`❌ No renderer found for "${toolName}"`);
    return null;
  }

  console.log(`✅ Found renderer for "${toolName}":`, renderer.component.name);

  // For wrapped successful results, validate against the inner data
  const dataToValidate =
    result && typeof result === 'object' && result.success === true && result.data
      ? result.data
      : result;

  const isValidResult = renderer.validator(dataToValidate);
  console.log(`🔍 Validation result for "${toolName}":`, isValidResult, 'on data:', dataToValidate);

  if (!isValidResult) {
    console.log(`❌ Validation failed, returning null for "${toolName}"`);
    return null;
  }

  const Component = renderer.component;
  const props = renderer.propMapper(result, toolName, onReauth, originalArgs);

  console.log(`✅ ${toolName} detected, rendering specialized component with props:`, props);
  return <Component {...props} />;
}
