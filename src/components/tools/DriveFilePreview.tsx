import React, { useState } from 'react';

import { AlertCircle, File, FileText, Image, Eye, Code, ExternalLink } from 'lucide-react';

import { ToolCard } from './ui';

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
      };
      supportsToggle: boolean;
    };
  };
  className?: string;
}

export function DriveFilePreview({ result, className = '' }: DriveFilePreviewProps) {
  console.log('📖 DriveFilePreview component rendered for:', result?.fileName);
  
  // State for toggling between document view and parsed content
  const [viewMode, setViewMode] = useState<'document' | 'parsed'>('document');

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

  // Function to open URL in native browser
  const openInNativeBrowser = (url: string) => {
    console.log('📖 Attempting to open URL:', url);
    // Use the same approach as DriveFileList
    if (window.electronAPI) {
      console.log('📖 Using electronAPI.openExternal');
      window.electronAPI.openExternal(url);
    } else {
      console.log('📖 Using window.open fallback');
      // Fallback for non-Electron environments
      window.open(url, '_blank');
    }
  };

  // Check for various content states first
  const isConversionFailure =
    result.content?.includes('Microsoft Office document') &&
    result.content?.includes('convert it to Google Docs format');
  
  // Check if we should show toggle functionality
  // Show toggle if we have parsed content OR if content looks like parsed text (not JSON)
  const supportsToggle = (result.documentPreview?.hasParsedContent) ||
                         (result.content && 
                          result.content.length > 50 && 
                          !result.content.startsWith('{') &&
                          !result.content.includes('office_document_preview') &&
                          !isConversionFailure);

  // Determine what content to show based on view mode
  const getActiveContent = () => {
    if (!supportsToggle) return result.content;
    
    if (viewMode === 'parsed') {
      // If we have structured parsed content, use it, otherwise use the main content
      return result.documentPreview?.parsedContent || result.content;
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
      return (
        <div className="bg-warm-50 dark:bg-dark-surface-100 rounded-md p-1">
          <iframe
            src={result.documentPreview.documentMetadata}
            width="100%"
            height="300"
            frameBorder="0"
            className="rounded"
            title={`Preview of ${result.fileName}`}
            sandbox="allow-scripts allow-same-origin allow-popups allow-forms"
            loading="lazy"
          />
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
              src={googleViewerUrl}
              width="100%"
              height="300"
              frameBorder="0"
              className="rounded"
              title={`Preview of ${parsed.fileName}`}
              sandbox="allow-scripts allow-same-origin allow-popups allow-forms"
              loading="lazy"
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
      {/* File Header */}
      <ToolCard 
        className="p-4 cursor-pointer hover:bg-warm-50 dark:hover:bg-dark-surface-50 transition-colors"
        onClick={() => {
          // Determine the best URL to use for opening the document
          const url = result?.documentPreview?.originalDocument?.webViewLink || 
                      result?.driveUrl || 
                      `https://drive.google.com/file/d/${result?.fileId}/view`;
          console.log('📖 Opening document with URL prioritization:', {
            webViewLink: result?.documentPreview?.originalDocument?.webViewLink,
            driveUrl: result?.driveUrl,
            constructedUrl: `https://drive.google.com/file/d/${result?.fileId}/view`,
            finalUrl: url
          });
          openInNativeBrowser(url);
        }}
      >
        <div className="flex items-start space-x-3">
          {/* File Icon */}
          <div className="flex-shrink-0 mt-0.5">{getFileIcon(result.mimeType)}</div>

          {/* File Info */}
          <div className="flex-1 min-w-0">
            <div className="flex items-center space-x-2 mb-1">
              <h3 className="text-sm font-medium text-warm-800 dark:text-dark-surface-200 truncate">
                {result.fileName}
              </h3>

              <span className="flex-shrink-0 px-2 py-0.5 text-xs bg-warm-100 dark:bg-dark-surface-300 text-warm-600 dark:text-dark-surface-600 rounded">
                {getFileTypeFromMimeType(result.mimeType)}
              </span>
            </div>

            {/* File Details */}
            <div className="flex items-center space-x-3 text-xs text-warm-500 dark:text-dark-surface-500">
              {result.size && <span>{formatFileSize(result.size)}</span>}

              {result.mimeType && (
                <>
                  <span>•</span>
                  <span className="font-mono text-xs">{result.mimeType}</span>
                </>
              )}
            </div>
          </div>

          {/* External link icon */}
          <div className="flex items-center">
            <ExternalLink size={14} className="text-warm-500 dark:text-dark-surface-400" />
          </div>
        </div>
      </ToolCard>

      {/* Content Preview - Only show if there's previewable content */}
      {hasPreviewableContent && (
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

            {getDocumentPreview()}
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