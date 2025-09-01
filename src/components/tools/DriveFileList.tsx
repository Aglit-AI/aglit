import React from 'react';
import { File, FileText, Image, Music, Video, Archive, Code, FileSpreadsheet, Monitor } from 'lucide-react';

interface DriveFile {
  id: string;
  name: string;
  mimeType?: string;
  size?: string | number;
  createdTime?: string;
  modifiedTime?: string;
  owners?: Array<{
    displayName?: string;
    emailAddress?: string;
  }>;
}

interface DriveFileListProps {
  files: DriveFile[];
}

export function DriveFileList({ files }: DriveFileListProps) {
  console.log('🗂️ DriveFileList component rendered with:', files?.length || 0, 'files');
  const getFileIcon = (mimeType: string = '') => {
    const iconProps = { size: 16, className: "text-warm-500 dark:text-dark-surface-400" };
    
    if (mimeType.includes('folder')) return <File {...iconProps} className="text-blue-500" />;
    if (mimeType.includes('image')) return <Image {...iconProps} className="text-green-500" />;
    if (mimeType.includes('video')) return <Video {...iconProps} className="text-red-500" />;
    if (mimeType.includes('audio')) return <Music {...iconProps} className="text-purple-500" />;
    if (mimeType.includes('pdf')) return <FileText {...iconProps} className="text-red-600" />;
    if (mimeType.includes('document')) return <FileText {...iconProps} className="text-blue-600" />;
    if (mimeType.includes('spreadsheet')) return <FileSpreadsheet {...iconProps} className="text-green-600" />;
    if (mimeType.includes('presentation')) return <Monitor {...iconProps} className="text-orange-600" />;
    if (mimeType.includes('zip') || mimeType.includes('archive')) return <Archive {...iconProps} className="text-yellow-600" />;
    if (mimeType.includes('javascript') || mimeType.includes('json') || mimeType.includes('text/plain')) return <Code {...iconProps} className="text-gray-600" />;
    
    return <File {...iconProps} />;
  };

  const formatFileSize = (sizeStr?: string) => {
    if (!sizeStr) return '';
    const bytes = parseInt(sizeStr);
    if (isNaN(bytes)) return '';
    
    const sizes = ['B', 'KB', 'MB', 'GB'];
    if (bytes === 0) return '0 B';
    
    const i = Math.floor(Math.log(bytes) / Math.log(1024));
    const size = (bytes / Math.pow(1024, i)).toFixed(1);
    
    return `${size} ${sizes[i]}`;
  };

  const formatDate = (dateStr?: string) => {
    if (!dateStr) return '';
    
    try {
      const date = new Date(dateStr);
      const now = new Date();
      const diffInHours = (now.getTime() - date.getTime()) / (1000 * 60 * 60);
      
      if (diffInHours < 24) {
        return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      } else if (diffInHours < 24 * 7) {
        return date.toLocaleDateString([], { weekday: 'short' });
      } else {
        return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
      }
    } catch {
      return '';
    }
  };

  const getFileTypeLabel = (mimeType: string = '') => {
    if (mimeType.includes('folder')) return 'Folder';
    if (mimeType.includes('document')) return 'Doc';
    if (mimeType.includes('spreadsheet')) return 'Sheet';
    if (mimeType.includes('presentation')) return 'Slides';
    if (mimeType.includes('pdf')) return 'PDF';
    if (mimeType.includes('image')) return 'Image';
    if (mimeType.includes('video')) return 'Video';
    if (mimeType.includes('audio')) return 'Audio';
    if (mimeType.includes('zip') || mimeType.includes('archive')) return 'Archive';
    if (mimeType.includes('text')) return 'Text';
    
    return 'File';
  };

  if (!files || files.length === 0) {
    return (
      <div className="text-center py-4 text-warm-500 dark:text-dark-surface-500 text-sm">
        No files found
      </div>
    );
  }

  return (
    <div className="space-y-1">
      <div className="text-xs font-medium text-warm-700 dark:text-dark-surface-300 mb-2">
        {files.length} file{files.length !== 1 ? 's' : ''} found
      </div>
      
      {files.map((file, index) => (
        <div
          key={file.id || index}
          className="flex items-center space-x-3 p-2 rounded hover:bg-warm-50 dark:hover:bg-dark-surface-200 transition-colors"
        >
          {/* File Icon */}
          <div className="flex-shrink-0">
            {getFileIcon(file.mimeType)}
          </div>
          
          {/* File Info */}
          <div className="flex-1 min-w-0">
            <div className="flex items-center space-x-2">
              <span className="text-sm font-medium text-warm-800 dark:text-dark-surface-200 truncate">
                {file.name}
              </span>
              
              {/* File Type Badge */}
              <span className="flex-shrink-0 px-1.5 py-0.5 text-xs bg-warm-100 dark:bg-dark-surface-300 text-warm-600 dark:text-dark-surface-600 rounded">
                {getFileTypeLabel(file.mimeType)}
              </span>
            </div>
            
            {/* File Details */}
            <div className="flex items-center space-x-3 mt-1 text-xs text-warm-500 dark:text-dark-surface-500">
              {file.owners && file.owners.length > 0 && (
                <span>Owner: {file.owners[0].displayName || file.owners[0].emailAddress}</span>
              )}
              
              {file.size && (
                <>
                  {file.owners && file.owners.length > 0 && <span>•</span>}
                  <span>{formatFileSize(file.size)}</span>
                </>
              )}
              
              {file.modifiedTime && (
                <>
                  <span>•</span>
                  <span>Modified {formatDate(file.modifiedTime)}</span>
                </>
              )}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}