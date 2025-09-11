import React, { useState, useRef } from 'react';

import { AlertCircle, File, FileText, Image, Eye, Code, ExternalLink } from 'lucide-react';

import { ToolCard } from './ui';
import { DriveFileCard, DriveFileData } from './DriveFileCard';
import api from '../../services/api';
import { getApiUrl } from '../../config/api';

interface DriveFilePreviewProps {
  result: {
    fileId: string;
    fileName: string;
    mimeType?: string;
    size?: string | number;
    content: string;
    driveUrl?: string;
    documentPreview?: {
      hasParsedContent: boolean;
      hasDocumentMetadata: boolean;
      parsedContent: string | null;
      documentMetadata: string | null;
      originalDocument?: {
        fileId: string;
        fileName: string;
        mimeType?: string;
        size?: string | number;
        webViewLink?: string;
        downloadLink?: string;
        createdTime?: string;
        modifiedTime?: string;
        description?: string;
        owners?: Array<{
          displayName?: string;
          emailAddress?: string;
        }>;
      };
      supportsToggle?: boolean;
    };
  };
  className?: string;
}

export function DriveFilePreview({ result, className = '' }: DriveFilePreviewProps) {
  
  // State for toggling between document view and parsed content
  const [viewMode, setViewMode] = useState<'document' | 'parsed'>('document');
  
  // State for iframe loading errors
  const [iframeError, setIframeError] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [embedUrl, setEmbedUrl] = useState<string | null>(null);

  const normalizeProxyUrl = (url?: string | null): string | undefined | null => {
    if (!url) return url;
    try {
      if (url.startsWith('/proxy/')) return getApiUrl(url);
      if (url.includes('/proxy/')) {
        const current = new URL(url);
        const apiBase = new URL(getApiUrl(''));
        if (current.origin !== apiBase.origin) {
          current.host = apiBase.host;
          current.protocol = apiBase.protocol;
          return current.toString();
        }
      }
    } catch {}
    return url;
  };

  const getFileIcon = (mimeType: string = '') => {
    const iconProps = { size: 16, className: 'text-warm-500 dark:text-dark-surface-400' };

    if (mimeType.includes('image')) return <Image {...iconProps} className="text-green-500" />;
    if (mimeType.includes('pdf')) return <FileText {...iconProps} className="text-red-600" />;
    if (mimeType.includes('document')) return <FileText {...iconProps} className="text-blue-600" />;
    if (mimeType.includes('wordprocessingml'))
      return <FileText {...iconProps} className="text-blue-600" />;
    if (mimeType.includes('spreadsheet'))
      return <FileText {...iconProps} className="text-green-600" />;
    if (mimeType.includes('presentation'))
      return <FileText {...iconProps} className="text-orange-600" />;

    return <File {...iconProps} />;
  };

  const formatFileSize = (size?: string | number) => {
    if (!size) return '';
    const bytes = typeof size === 'string' ? parseInt(size) : size;
    if (isNaN(bytes)) return '';

    const sizes = ['B', 'KB', 'MB', 'GB'];
    if (bytes === 0) return '0 B';

    const i = Math.floor(Math.log(bytes) / Math.log(1024));
    const formattedSize = (bytes / Math.pow(1024, i)).toFixed(1);

    return `${formattedSize} ${sizes[i]}`;
  };

  const getFileTypeFromMimeType = (mimeType: string = '') => {
    if (mimeType.includes('wordprocessingml') || mimeType.includes('msword'))
      return 'Word Document';
    if (mimeType.includes('spreadsheetml') || mimeType.includes('ms-excel'))
      return 'Excel Spreadsheet';
    if (mimeType.includes('presentationml') || mimeType.includes('ms-powerpoint'))
      return 'PowerPoint Presentation';
    if (mimeType.includes('pdf')) return 'PDF Document';
    if (mimeType.includes('document')) return 'Google Doc';
    if (mimeType.includes('spreadsheet')) return 'Google Sheet';
    if (mimeType.includes('presentation')) return 'Google Slides';
    if (mimeType.includes('text')) return 'Text File';
    if (mimeType.includes('image')) return 'Image';
    return 'Document';
  };

  // Convert result to DriveFileData format for the shared component
  const convertToFileData = (): DriveFileData => {
    const originalDoc = result.documentPreview?.originalDocument;
    
    return {
      id: result.fileId,
      name: result.fileName,
      mimeType: result.mimeType,
      size: result.size,
      driveUrl: originalDoc?.webViewLink || 
                result.driveUrl || 
                `https://drive.google.com/file/d/${result.fileId}/view`,
      // Include timestamps and owner data from originalDocument if available
      createdTime: originalDoc?.createdTime,
      modifiedTime: originalDoc?.modifiedTime,
      owners: originalDoc?.owners,
    };
  };

  // Custom click handler for the shared component
  const handleFileCardClick = async (file: DriveFileData) => {
    const envInfo = await api.getEnvironmentInfo();
    // Use the same approach as DriveFileList
    if (envInfo.isElectron) {
      api.openExternal(file.driveUrl!);
    } else {
      window.open(file.driveUrl, '_blank');
    }
  };

  // Check for various content states first
  const isConversionFailure =
    result.content?.includes('Microsoft Office document') &&
    result.content?.includes('convert it to Google Docs format');
  
  // Check if we should show toggle functionality
  // Be permissive: show toggle if we have any parsed text, any inline content, or at least a document preview URL
  const supportsToggle = Boolean(
    result.documentPreview?.hasParsedContent ||
    (typeof result.content === 'string' && result.content.trim().length >= 1) ||
    (result.documentPreview?.documentMetadata)
  );

  // Determine what content to show based on view mode
  const getActiveContent = () => {
    if (!supportsToggle) return result.content;
    
    if (viewMode === 'parsed') {
      // If we have structured parsed content, use it, otherwise use the main content
      return result.documentPreview?.parsedContent || result.content || '(no text extracted)';
    } else {
      // For document view, if we have metadata use it, otherwise create a simple iframe view
      if (result.documentPreview?.documentMetadata) {
        return result.documentPreview.documentMetadata;
      }
      // If no structured metadata, create a simple document view indicator
      return JSON.stringify({
        type: 'document_view',
        fileName: result.fileName,
        fileId: result.fileId,
        mimeType: result.mimeType,
        viewerUrl: `https://drive.google.com/file/d/${result.fileId}/preview`
      }, null, 2);
    }
  };
  
  const isBinaryContent =
    result.content?.startsWith('[Binary file content') ||
    result.content?.includes('cannot display as text');

  const hasPreviewableContent =
    result.content && !isBinaryContent && !isConversionFailure && result.content.trim().length > 0;

  // Determine if we can embed a viewer even without parsed content
  const previewUrl = normalizeProxyUrl(result.documentPreview?.documentMetadata as string | undefined)
    || (result.driveUrl ? result.driveUrl.replace('/view', '/preview') : '')
    || (result.fileId ? `https://drive.google.com/file/d/${result.fileId}/preview` : '');
  const canEmbedViewer = !!previewUrl;

  const getDocumentPreview = () => {
    const mimeType = result.mimeType || '';
    const content = getActiveContent() || '';
    
    // If we're in parsed view and have parsed content, show it as plain text
    if (viewMode === 'parsed' && supportsToggle) {
      return (
        <div className="bg-warm-50 dark:bg-dark-surface-100 rounded-md p-3 max-h-96 overflow-y-auto relative">
          <pre className="text-xs whitespace-pre-wrap text-warm-700 dark:text-dark-surface-300">
            {content}
          </pre>
          {content.length > 2000 && (
            <div className="absolute bottom-0 left-0 right-0 h-8 bg-gradient-to-t from-warm-50 dark:from-dark-surface-100 to-transparent rounded-b-md"></div>
          )}
        </div>
      );
    }

    // If we have document metadata (iframe URL), show iframe
      if (result.documentPreview?.hasDocumentMetadata && result.documentPreview?.documentMetadata) {
        const handleIframeError = () => {
          setIframeError(true);
        };

      if (iframeError) {
        // Show fallback with link to open in Drive
        return (
          <div className="bg-warm-50 dark:bg-dark-surface-100 rounded-md p-6 text-center">
            <div className="text-warm-600 dark:text-dark-surface-400 mb-3">
              <FileText className="w-12 h-12 mx-auto mb-2" />
              <p className="text-sm">Preview not available for this document</p>
              <p className="text-xs text-warm-500 dark:text-dark-surface-500 mt-1">
                This may be due to privacy settings or file type restrictions
              </p>
            </div>
            <button
              onClick={async () => {
                const url = `https://drive.google.com/file/d/${result.fileId}/view`;
                const envInfo = await api.getEnvironmentInfo();
                if (envInfo.isElectron) {
                  api.openExternal(url);
                } else {
                  window.open(url, '_blank');
                }
              }}
              className="inline-flex items-center space-x-1 px-3 py-1.5 bg-blue-100 hover:bg-blue-200 text-blue-700 rounded-md text-xs transition-colors"
            >
              <ExternalLink size={12} />
              <span>Open in Google Drive</span>
            </button>
          </div>
        );
      }

      return (
        <div className="bg-warm-50 dark:bg-dark-surface-100 rounded-md p-1 relative">
          <iframe
            ref={iframeRef}
            src={embedUrl || (normalizeProxyUrl(result.documentPreview.documentMetadata) as string) || ''}
            width="100%"
            height="300"
            frameBorder="0"
            className="rounded"
            title={`Preview of ${result.fileName}`}
            sandbox="allow-scripts allow-same-origin allow-popups allow-forms"
            loading="lazy"
            onError={() => {
              // Fallback to direct Google preview URL
              setIframeError(true);
              setEmbedUrl(`https://drive.google.com/file/d/${result.fileId}/preview`);
            }}
            onLoad={() => {
              // If it loads successfully after error, clear error state
              if (iframeError) setIframeError(false);
            }}
          />
          
          {/* Debug info and reload button - positioned in top-right corner */}
          <div className="absolute top-2 right-2 flex items-center space-x-2">
            <button
              onClick={() => {
                setIframeError(false);
                const next = normalizeProxyUrl(result.documentPreview?.documentMetadata || undefined) || `https://drive.google.com/file/d/${result.fileId}/preview`;
                setEmbedUrl(next);
              }}
              className="px-2 py-1 bg-white/80 hover:bg-white text-xs text-warm-600 border border-warm-300 rounded shadow-sm"
              title="Reload preview"
            >
              ↻
            </button>
            <button
              onClick={() => {
                setIframeError(true);
                setEmbedUrl(`https://drive.google.com/file/d/${result.fileId}/preview`);
              }}
              className="px-2 py-1 bg-white/80 hover:bg-white text-xs text-warm-600 border border-warm-300 rounded shadow-sm"
              title="Show fallback view"
            >
              ⚠
            </button>
          </div>
        </div>
      );
    }

    // Handle enhanced Office document metadata preview with embedded viewer
    try {
      const parsed = JSON.parse(content);
      if (parsed.type === 'office_document_preview' || parsed.type === 'document_view') {
        // Create Google Drive viewer URL for embedded preview
        const fileId = parsed.viewerUrl?.match(/\/d\/([a-zA-Z0-9-_]+)/)?.[1] || result.fileId;
        const googleViewerUrl = `https://drive.google.com/file/d/${fileId}/preview`;

      return (
        <div className="bg-warm-50 dark:bg-dark-surface-100 rounded-md p-1">
          <iframe
            src={embedUrl || googleViewerUrl}
            width="100%"
            height="300"
            frameBorder="0"
            className="rounded"
            title={`Preview of ${parsed.fileName}`}
            sandbox="allow-scripts allow-same-origin allow-popups allow-forms"
            loading="lazy"
            onError={() => setEmbedUrl(`https://drive.google.com/file/d/${result.fileId}/preview`)}
          />
        </div>
      );
      }
    } catch {
      // Not a JSON metadata preview, continue with other checks
    }

    // Handle different document types with appropriate rendering
    if (mimeType.includes('json') || result.fileName.endsWith('.json')) {
      try {
        const parsed = JSON.parse(content);
        return (
          <div className="bg-warm-50 dark:bg-dark-surface-100 rounded-md p-3 max-h-96 overflow-y-auto">
            <pre className="text-xs text-warm-700 dark:text-dark-surface-300 whitespace-pre">
              {JSON.stringify(parsed, null, 2)}
            </pre>
          </div>
        );
      } catch {
        // Fall back to plain text if JSON parsing fails
      }
    }

    if (mimeType.includes('csv') || result.fileName.endsWith('.csv')) {
      const lines = content.split('\n').slice(0, 50); // Show first 50 rows
      const rows = lines.map(line => line.split(','));

      return (
        <div className="bg-warm-50 dark:bg-dark-surface-100 rounded-md p-3 max-h-96 overflow-auto">
          <div className="min-w-full">
            <table className="text-xs">
              <tbody>
                {rows.map((row, i) => (
                  <tr
                    key={i}
                    className={
                      i === 0
                        ? 'font-medium border-b border-warm-200 dark:border-dark-surface-200'
                        : ''
                    }
                  >
                    {row.map((cell, j) => (
                      <td
                        key={j}
                        className="py-1 pr-4 text-warm-700 dark:text-dark-surface-300 whitespace-nowrap"
                      >
                        {cell?.trim() || ''}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {content.split('\n').length > 50 && (
              <div className="text-xs text-warm-500 dark:text-dark-surface-500 mt-2 text-center">
                ... and {content.split('\n').length - 50} more rows
              </div>
            )}
          </div>
        </div>
      );
    }

    if (mimeType.includes('html') || result.fileName.endsWith('.html')) {
      return (
        <div className="bg-warm-50 dark:bg-dark-surface-100 rounded-md p-3 max-h-96 overflow-y-auto">
          <div className="mb-3 border-b border-warm-200 dark:border-dark-surface-200 pb-2">
            <span className="text-xs font-medium text-warm-600 dark:text-dark-surface-400">
              HTML Preview
            </span>
          </div>
          <div
            className="prose prose-sm max-w-none text-warm-700 dark:text-dark-surface-300"
            dangerouslySetInnerHTML={{ __html: content }}
          />
        </div>
      );
    }

    if (mimeType.includes('markdown') || result.fileName.endsWith('.md')) {
      // Simple markdown rendering - convert headers, bold, italic, links
      const renderedContent = content
        .replace(/^### (.*$)/gim, '<h3 class="text-sm font-semibold mt-3 mb-1">$1</h3>')
        .replace(/^## (.*$)/gim, '<h2 class="text-base font-semibold mt-4 mb-2">$1</h2>')
        .replace(/^# (.*$)/gim, '<h1 class="text-lg font-bold mt-4 mb-2">$1</h1>')
        .replace(/\*\*(.*?)\*\*/gim, '<strong>$1</strong>')
        .replace(/\*(.*?)\*/gim, '<em>$1</em>')
        .replace(
          /\[(.*?)\]\((.*?)\)/gim,
          '<a href="$2" class="text-blue-600 hover:underline">$1</a>'
        )
        .replace(/\n/g, '<br>');

      return (
        <div className="bg-warm-50 dark:bg-dark-surface-100 rounded-md p-3 max-h-96 overflow-y-auto">
          <div className="mb-3 border-b border-warm-200 dark:border-dark-surface-200 pb-2">
            <span className="text-xs font-medium text-warm-600 dark:text-dark-surface-400">
              Markdown Preview
            </span>
          </div>
          <div
            className="prose prose-sm max-w-none text-warm-700 dark:text-dark-surface-300 leading-relaxed"
            dangerouslySetInnerHTML={{ __html: renderedContent }}
          />
        </div>
      );
    }

    // Default text preview with syntax highlighting hints
    const isCode =
      mimeType.includes('javascript') ||
      mimeType.includes('json') ||
      result.fileName.endsWith('.js') ||
      result.fileName.endsWith('.ts') ||
      result.fileName.endsWith('.jsx') ||
      result.fileName.endsWith('.tsx') ||
      result.fileName.endsWith('.py') ||
      result.fileName.endsWith('.css');

    return (
      <div className="bg-warm-50 dark:bg-dark-surface-100 rounded-md p-3 max-h-96 overflow-y-auto relative">
        <pre
          className={`text-xs whitespace-pre-wrap ${isCode ? 'font-mono' : ''} text-warm-700 dark:text-dark-surface-300`}
        >
          {content}
        </pre>

        {content.length > 2000 && (
          <div className="absolute bottom-0 left-0 right-0 h-8 bg-gradient-to-t from-warm-50 dark:from-dark-surface-100 to-transparent rounded-b-md"></div>
        )}
      </div>
    );
  };

  return (
    <div className={`w-full space-y-3 ${className}`}>
      {/* File Header - Using shared DriveFileCard component */}
      <DriveFileCard 
        file={convertToFileData()}
        onClick={handleFileCardClick}
        className="p-4"
      />

      {/* Content Preview - Only show if there's previewable content */}
      {(hasPreviewableContent || canEmbedViewer) && (
        <ToolCard className="p-4">
          <div>
            <div className="flex items-center justify-between mb-3">
              <h4 className="text-sm font-medium text-warm-800 dark:text-dark-surface-200">
                Document Preview
              </h4>
              <div className="flex items-center space-x-3">
                {/* Toggle Controls */}
                {supportsToggle && (
                  <div className="flex items-center space-x-1 bg-warm-100 dark:bg-dark-surface-300 rounded-md p-0.5">
                    <button
                      onClick={() => setViewMode('document')}
                      className={`flex items-center space-x-1 px-2 py-1 text-xs rounded ${
                        viewMode === 'document'
                          ? 'bg-white dark:bg-dark-surface-100 text-warm-700 dark:text-dark-surface-200 shadow-sm'
                          : 'text-warm-600 dark:text-dark-surface-400 hover:text-warm-700 dark:hover:text-dark-surface-300'
                      }`}
                    >
                      <Eye size={12} />
                      <span>Document</span>
                    </button>
                    <button
                      onClick={() => setViewMode('parsed')}
                      className={`flex items-center space-x-1 px-2 py-1 text-xs rounded ${
                        viewMode === 'parsed'
                          ? 'bg-white dark:bg-dark-surface-100 text-warm-700 dark:text-dark-surface-200 shadow-sm'
                          : 'text-warm-600 dark:text-dark-surface-400 hover:text-warm-700 dark:hover:text-dark-surface-300'
                      }`}
                    >
                      <Code size={12} />
                      <span>Text</span>
                    </button>
                  </div>
                )}
                <span className="text-xs text-warm-500 dark:text-dark-surface-500">
                  {getActiveContent()?.length || 0} characters
                </span>
              </div>
            </div>

            {hasPreviewableContent ? (
              getDocumentPreview()
            ) : (
              <div className="bg-warm-50 dark:bg-dark-surface-100 rounded-md p-1">
                <iframe
                  src={previewUrl}
                  width="100%"
                  height="300"
                  frameBorder="0"
                  className="rounded"
                  title={`Preview of ${result.fileName}`}
                  sandbox="allow-scripts allow-same-origin allow-popups allow-forms"
                  loading="lazy"
                />
              </div>
            )}
          </div>
        </ToolCard>
      )}

      {/* Conversion Failure State - Only for Office documents that failed conversion */}
      {isConversionFailure && (
        <ToolCard className="p-4">
          <div className="text-center py-6">
            <AlertCircle className="w-12 h-12 text-amber-500 mx-auto mb-3" />
            <h4 className="text-sm font-medium text-warm-800 dark:text-dark-surface-200 mb-2">
              Document Preview Not Available
            </h4>
            <p className="text-xs text-warm-600 dark:text-dark-surface-400 mb-4 max-w-md mx-auto">
              This Microsoft Office document couldn't be converted to text format for preview. You
              can still access the full document in Google Drive.
            </p>
          </div>
        </ToolCard>
      )}
    </div>
  );
}
