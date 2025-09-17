import React from 'react';
import { DriveFileCard, DriveFileData } from './DriveFileCard';

interface DriveFile extends DriveFileData {}

interface DriveFileListProps {
  files: DriveFile[];
  className?: string;
}

export function DriveFileList({ files, className = '' }: DriveFileListProps) {

  if (!files || files.length === 0) {
    return (
      <div className={`w-full p-6 text-center text-warm-600 dark:text-dark-surface-600 ${className}`}>
        No files found
      </div>
    );
  }

  return (
    <div className={`w-full space-y-1 ${className}`}>
      <div className="text-xs font-medium text-warm-700 dark:text-dark-surface-300 mb-2">
        {files.length} file{files.length !== 1 ? 's' : ''} found
      </div>
      
      {files.map((file, index) => (
        <DriveFileCard
          key={file.id || index}
          file={file}
        />
      ))}
    </div>
  );
}