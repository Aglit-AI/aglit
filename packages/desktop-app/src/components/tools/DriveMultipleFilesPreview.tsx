import React, { useState, useRef } from 'react';

import { AlertCircle, File, Files, ChevronDown, ChevronUp, FileText, Image, Eye, Code } from 'lucide-react';
import { simplifyMimeType } from '../../utils/mimeTypes';

import { ToolCard } from './ui';
import { getApiUrl } from '../../config/api';
import { DriveFileCard } from './DriveFileCard';

interface DriveMultipleFilesPreviewProps {
  result: {
    files: Array<{
      fileId: string;
      fileName: string;
      mimeType?: string;
      size?: string | number;
      textContent?: string;
      parsedContent?: string;
      url?: string;
      signedUrl?: string;
      signedPreviewUrl?: string;
      createdTime?: string;
      modifiedTime?: string;
      owners?: Array<{
        displayName?: string;
        emailAddress?: string;
      }>;
    }>;
    totalFiles: number;
    failedFiles?: Array<{
      fileId: string;
      error: string;
    }>;
  };
  className?: string;
}

export function DriveMultipleFilesPreview({ result, className = '' }: DriveMultipleFilesPreviewProps) {
  const [showFailedFiles, setShowFailedFiles] = useState(false);
  const [currentFileIndex, setCurrentFileIndex] = useState(0);
  const [viewMode, setViewMode] = useState<'text' | 'document'>('text');
  const [iframeError, setIframeError] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  
  const totalFiles = result.files.length;
  const currentFile = result.files[currentFileIndex];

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
    const simplified = simplifyMimeType(mimeType);

    if (simplified === 'image') return <Image {...iconProps} className="text-green-500" />;
    if (simplified === 'pdf') return <FileText {...iconProps} className="text-red-600" />;
    if (simplified === 'document') return <FileText {...iconProps} className="text-blue-600" />;
    if (simplified === 'spreadsheet') return <FileText {...iconProps} className="text-green-600" />;
    if (simplified === 'presentation') return <FileText {...iconProps} className="text-orange-600" />;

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
    if (mimeType.includes('wordprocessingml') || mimeType.includes('msword')) return 'Word Document';
    if (mimeType.includes('spreadsheetml') || mimeType.includes('ms-excel')) return 'Excel Spreadsheet';
    if (mimeType.includes('presentationml') || mimeType.includes('ms-powerpoint')) return 'PowerPoint Presentation';
    if (mimeType.includes('pdf')) return 'PDF Document';
    if (mimeType.includes('document')) return 'Google Doc';
    if (mimeType.includes('spreadsheet')) return 'Google Sheet';
    if (mimeType.includes('presentation')) return 'Google Slides';
    if (mimeType.includes('text')) return 'Text File';
    if (mimeType.includes('image')) return 'Image';
    return 'Document';
  };

  // Convert files to DriveFileCard format
  const convertToFileCardData = (file: any) => {
    return {
      id: file.fileId,
      name: file.fileName,
      mimeType: file.mimeType || 'application/octet-stream',
      size: file.size,
      createdTime: file.createdTime,
      modifiedTime: file.modifiedTime,
      driveUrl: file.url || `https://drive.google.com/file/d/${file.fileId}/view`,
      owners: file.owners || []
    };
  };

  return (
    <div className={`w-full space-y-2 ${className}`}>
      {/* Compact header with navigation */}
      <ToolCard className="p-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <Files className="w-4 h-4 text-blue-600" />
            <span className="text-sm font-medium text-warm-800 dark:text-dark-surface-200">
              {result.totalFiles} file{result.totalFiles !== 1 ? 's' : ''}
            </span>
            {result.failedFiles && result.failedFiles.length > 0 && (
              <span className="text-xs text-red-600 dark:text-red-400">
                ({result.failedFiles.length} failed)
              </span>
            )}
          </div>
          
          {/* File navigation controls */}
          {totalFiles > 1 && (
            <div className="flex items-center space-x-2">
              <button
                onClick={() => setCurrentFileIndex(Math.max(0, currentFileIndex - 1))}
                disabled={currentFileIndex === 0}
                className="px-2 py-1 text-xs bg-warm-100 hover:bg-warm-200 disabled:bg-warm-50 disabled:text-warm-400 text-warm-700 rounded"
              >
                ←
              </button>
              <span className="text-xs text-warm-600 dark:text-dark-surface-400">
                {currentFileIndex + 1}/{totalFiles}
              </span>
              <button
                onClick={() => setCurrentFileIndex(Math.min(totalFiles - 1, currentFileIndex + 1))}
                disabled={currentFileIndex === totalFiles - 1}
                className="px-2 py-1 text-xs bg-warm-100 hover:bg-warm-200 disabled:bg-warm-50 disabled:text-warm-400 text-warm-700 rounded"
              >
                →
              </button>
            </div>
          )}
        </div>
      </ToolCard>

      {/* Failed files section */}
      {result.failedFiles && result.failedFiles.length > 0 && (
        <ToolCard className="p-4">
          <button
            onClick={() => setShowFailedFiles(!showFailedFiles)}
            className="flex items-center justify-between w-full text-left"
          >
            <div className="flex items-center space-x-2">
              <AlertCircle className="w-4 h-4 text-red-500" />
              <span className="text-sm font-medium text-red-700 dark:text-red-400">
                Failed Files ({result.failedFiles.length})
              </span>
            </div>
            {showFailedFiles ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </button>
          
          {showFailedFiles && (
            <div className="mt-3 space-y-2">
              {result.failedFiles.map((failedFile) => (
                <div
                  key={failedFile.fileId}
                  className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-md p-3"
                >
                  <div className="flex items-start space-x-2">
                    <File className="w-4 h-4 text-red-500 mt-0.5" />
                    <div className="flex-1">
                      <p className="text-sm font-medium text-red-800 dark:text-red-300">
                        File ID: {failedFile.fileId}
                      </p>
                      <p className="text-xs text-red-600 dark:text-red-400 mt-1">
                        {failedFile.error}
                      </p>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </ToolCard>
      )}

      {/* Current file preview */}
      {currentFile && (
        <ToolCard className="p-3">
          <div className="space-y-2">
            {/* File header with view toggle */}
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-2">
                {getFileIcon(currentFile.mimeType)}
                <div>
                  <p className="text-sm font-medium text-warm-800 dark:text-dark-surface-200">
                    {currentFile.fileName}
                  </p>
                  <p className="text-xs text-warm-600 dark:text-dark-surface-400">
                    {formatFileSize(currentFile.size)}
                  </p>
                </div>
              </div>
              
              {/* View mode toggle */}
              {currentFile.signedPreviewUrl && (currentFile.parsedContent || currentFile.textContent) && (
                <div className="flex items-center space-x-1 bg-warm-100 dark:bg-dark-surface-200 rounded p-1">
                  <button
                    onClick={() => setViewMode('text')}
                    className={`px-2 py-1 text-xs rounded flex items-center space-x-1 ${
                      viewMode === 'text'
                        ? 'bg-white dark:bg-dark-surface-100 text-warm-800 dark:text-dark-surface-200 shadow-sm'
                        : 'text-warm-600 dark:text-dark-surface-400 hover:text-warm-800 dark:hover:text-dark-surface-200'
                    }`}
                  >
                    <Code size={12} />
                    <span>Text</span>
                  </button>
                  <button
                    onClick={() => setViewMode('document')}
                    className={`px-2 py-1 text-xs rounded flex items-center space-x-1 ${
                      viewMode === 'document'
                        ? 'bg-white dark:bg-dark-surface-100 text-warm-800 dark:text-dark-surface-200 shadow-sm'
                        : 'text-warm-600 dark:text-dark-surface-400 hover:text-warm-800 dark:hover:text-dark-surface-200'
                    }`}
                  >
                    <Eye size={12} />
                    <span>Document</span>
                  </button>
                </div>
              )}
            </div>

            {/* Content display */}
            {viewMode === 'text' && (currentFile.parsedContent || currentFile.textContent) && (
              <div className="bg-warm-50 dark:bg-dark-surface-100 rounded-md p-3 max-h-64 overflow-y-auto">
                <pre className="text-xs text-warm-700 dark:text-dark-surface-300 whitespace-pre-wrap">
                  {currentFile.parsedContent || currentFile.textContent || ''}
                </pre>
              </div>
            )}

            {/* Document iframe view */}
            {viewMode === 'document' && currentFile.signedPreviewUrl && !iframeError && (
              <div className="bg-warm-50 dark:bg-dark-surface-100 rounded-md p-1">
                <iframe
                  ref={iframeRef}
                  src={normalizeProxyUrl(currentFile.signedPreviewUrl) as string}
                  className="w-full h-64 rounded"
                  onError={() => setIframeError(true)}
                  title={`Preview of ${currentFile.fileName}`}
                />
              </div>
            )}

            {/* Iframe error fallback */}
            {viewMode === 'document' && (iframeError || !currentFile.signedPreviewUrl) && (
              <div className="bg-warm-50 dark:bg-dark-surface-100 rounded-md p-3 text-center">
                <p className="text-xs text-warm-600 dark:text-dark-surface-400">
                  Document preview not available
                </p>
              </div>
            )}

            {/* File actions */}
            <div className="pt-2 border-t border-warm-200 dark:border-dark-surface-300">
              <DriveFileCard 
                file={convertToFileCardData(currentFile)}
                className="w-full"
              />
            </div>
          </div>
        </ToolCard>
      )}

    </div>
  );
}
