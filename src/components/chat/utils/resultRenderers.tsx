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
import { getApiUrl } from '../../../config/api';

// Ensure any /proxy/* URL points at the API host, not the app host
function normalizeProxyUrl(url: string | undefined | null): string | undefined | null {
  if (!url) return url;
  try {
    // If relative proxy path, prefix with API base URL
    if (url.startsWith('/proxy/')) {
      return getApiUrl(url);
    }

    // If absolute and contains /proxy/, but origin is the app (e.g., Vite dev), rewrite to API base
    if (url.includes('/proxy/')) {
      const current = new URL(url);
      const apiBase = new URL(getApiUrl(''));
      if (current.origin !== apiBase.origin) {
        current.host = apiBase.host;
        current.protocol = apiBase.protocol;
        return current.toString();
      }
    }
  } catch { }
  return url;
}


/**
 * Render specialized result components for different tool types using a simple switch statement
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

  // Extract the actual data from various result formats
  const extractData = (result: any) => {
    if (!result) return result;

    // MCP format with structuredContent (preferred for tool rendering)
    if (result.structuredContent) return result.structuredContent;

    // MCP format with _meta.toolResult
    if (result._meta?.toolResult) return result._meta.toolResult;

    // Legacy wrapped format
    if (result.success === true && result.data) {
      return result.data.forUI || result.data;
    }

    // Direct result
    return result;
  };

  const data = extractData(result);

  // Simple switch statement for tool rendering
  switch (toolName) {
    case 'google_drive_list':
      if (data?.files && Array.isArray(data.files)) {
        return <DriveFileList files={data.files} />;
      }
      if (Array.isArray(data)) {
        return <DriveFileList files={data} />;
      }
      break;

    case 'google_gmail_list':
      if (Array.isArray(data)) {
        return <GmailMessageList messages={data} />;
      }
      break;

    case 'google_gmail_send':
    case 'outlook_send':
      return (
        <GenericResult
          result={{
            success: true,
            message: `Email sent successfully${result?.messageId ? ` (ID: ${result.messageId})` : ''}`,
          }}
        />
      );

    case 'google_find_contact':
      return <ContactSearchResults data={data} onReauth={onReauth} />;

    case 'google_calendar_list':
      if (Array.isArray(data)) {
        return <CalendarEventsList events={data} />;
      }
      break;

    case 'google_drive_read_file':
      if (data?.fileId && data?.fileName) {
        let previewUrl = data.signedPreviewUrl || (data.url ? String(data.url).replace('/view', '/preview') : `https://drive.google.com/file/d/${data.fileId}/preview`);
        previewUrl = normalizeProxyUrl(previewUrl) as string;

        return <DriveFilePreview result={{
          fileId: data.fileId,
          fileName: data.fileName,
          mimeType: data.mimeType,
          size: data.size,
          content: data.parsedContent || '',
          driveUrl: data.url,
          documentPreview: {
            hasParsedContent: !!data.parsedContent,
            hasDocumentMetadata: true,
            parsedContent: data.parsedContent || null,
            documentMetadata: previewUrl,
            originalDocument: {
              fileId: data.fileId,
              fileName: data.fileName,
              mimeType: data.mimeType,
              size: data.size,
              webViewLink: data.url,
              downloadLink: data.signedUrl,
              createdTime: data.createdTime,
              modifiedTime: data.modifiedTime
            },
            supportsToggle: !!data.parsedContent,
          }
        }} />;
      }
      break;

    case 'conversation_complete':
      return <ConversationComplete result={data} />;

    default:
      return null;
  }

  return null;
}
