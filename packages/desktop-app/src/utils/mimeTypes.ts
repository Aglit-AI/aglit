// Helper function to simplify MIME types to user-friendly names
export function simplifyMimeType(mimeType: string): string {
  const mimeTypeMap: Record<string, string> = {
    // Documents
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'document',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'presentation',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'spreadsheet',
    'application/pdf': 'pdf',
    'text/plain': 'text',
    'application/rtf': 'document',

    // Images
    'image/jpeg': 'image',
    'image/png': 'image',
    'image/gif': 'image',
    'image/webp': 'image',
    'image/svg+xml': 'image',

    // Videos
    'video/mp4': 'video',
    'video/avi': 'video',
    'video/mov': 'video',
    'video/webm': 'video',

    // Audio
    'audio/mp3': 'audio',
    'audio/wav': 'audio',
    'audio/ogg': 'audio',

    // Archives
    'application/zip': 'archive',
    'application/x-rar-compressed': 'archive',
    'application/x-7z-compressed': 'archive',

    // Folders
    'application/vnd.google-apps.folder': 'folder',
  };

  return mimeTypeMap[mimeType] || mimeType.split('/')[1] || 'file';
}
