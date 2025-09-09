import React from 'react';
import { File, FileText, Image, Music, Video, Archive, Code, FileSpreadsheet, Monitor, ExternalLink } from 'lucide-react';
import { ToolCard } from './ui';
import api from '../../services/api';

export interface DriveFileData {
  id: string;
  name: string;
  mimeType?: string;
  size?: string | number;
  createdTime?: string;
  modifiedTime?: string;
  driveUrl?: string;
  owners?: Array<{
    displayName?: string;
    emailAddress?: string;
  }>;
}

interface DriveFileCardProps {
  file: DriveFileData;
  onClick?: (file: DriveFileData) => void;
  className?: string;
}

export function DriveFileCard({ file, onClick, className = '' }: DriveFileCardProps) {
  const getFileIcon = (mimeType: string = '') => {
    const iconProps = { size: 12, className: "text-warm-500 dark:text-dark-surface-400" };
    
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

  const getFileTypeLabel = (mimeType: string = '') => {
    if (mimeType.includes('folder')) return 'Folder';
    if (mimeType.includes('image')) return 'Image';
    if (mimeType.includes('video')) return 'Video';
    if (mimeType.includes('audio')) return 'Audio';
    if (mimeType.includes('pdf')) return 'PDF';
    if (mimeType.includes('document')) return 'Document';
    if (mimeType.includes('spreadsheet')) return 'Spreadsheet';
    if (mimeType.includes('presentation')) return 'Presentation';
    if (mimeType.includes('zip') || mimeType.includes('archive')) return 'Archive';
    if (mimeType.includes('javascript') || mimeType.includes('json')) return 'Code';
    if (mimeType.includes('text/plain')) return 'Text';
    return 'File';
  };

  const formatFileSize = (size: string | number): string => {
    const bytes = typeof size === 'string' ? parseInt(size, 10) : size;
    if (isNaN(bytes)) return '';
    
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  };

  const formatDate = (dateString: string): string => {
    try {
      const date = new Date(dateString);
      const now = new Date();
      const diffInHours = Math.abs(now.getTime() - date.getTime()) / (1000 * 60 * 60);
      
      if (diffInHours < 24) {
        return date.toLocaleTimeString('en-US', { 
          hour: 'numeric', 
          minute: '2-digit',
          hour12: true 
        });
      } else if (diffInHours < 24 * 7) {
        return date.toLocaleDateString('en-US', { 
          weekday: 'short',
          month: 'short',
          day: 'numeric'
        });
      } else {
        return date.toLocaleDateString('en-US', { 
          month: 'short',
          day: 'numeric',
          year: date.getFullYear() !== now.getFullYear() ? 'numeric' : undefined
        });
      }
    } catch {
      return '';
    }
  };

  const handleClick = async () => {
    if (onClick) {
      onClick(file);
    } else {
      // Default behavior: open file in Drive
      const driveUrl = file.driveUrl || `https://drive.google.com/file/d/${file.id}/view`;
      const envInfo = await api.getEnvironmentInfo();
      if (envInfo.isElectron) {
        api.openExternal(driveUrl);
      } else {
        window.open(driveUrl, '_blank');
      }
    }
  };

  return (
    <ToolCard
      clickable={true}
      onClick={handleClick}
      className={`flex items-center space-x-3 p-3 ${className}`}
    >
      {/* File Icon */}
      <div className="flex-shrink-0">
        {getFileIcon(file.mimeType)}
      </div>
      
      {/* File Info */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center space-x-2">
          <span className="text-xs font-medium text-warm-800 dark:text-dark-surface-200 truncate">
            {file.name}
          </span>
          
          {/* File Type Badge */}
          <span className="flex-shrink-0 px-1.5 py-0.5 text-xs bg-warm-100 dark:bg-dark-surface-300 text-warm-600 dark:text-dark-surface-600 rounded">
            {getFileTypeLabel(file.mimeType)}
          </span>
        </div>
        
        {/* File Details - More compact */}
        <div className="flex items-center space-x-2 mt-1 text-xs text-warm-500 dark:text-dark-surface-500">
          {file.owners && file.owners.length > 0 && (
            <span className="truncate">{file.owners[0].displayName || file.owners[0].emailAddress?.split('@')[0]}</span>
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
              <span>{formatDate(file.modifiedTime)}</span>
            </>
          )}
        </div>
      </div>
      
      {/* Open in Drive icon - always visible to show it's clickable */}
      <div className="flex-shrink-0">
        <ExternalLink className="w-4 h-4 text-warm-400 dark:text-dark-surface-400" />
      </div>
    </ToolCard>
  );
}