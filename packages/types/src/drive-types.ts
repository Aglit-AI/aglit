export interface DriveFileResponse {
  fileId: string;
  fileName: string;
  mimeType: string;
  size?: number;
  url: string;
  signedUrl: string;
  signedPreviewUrl: string;
  parsedContent?: string;
  createdTime?: string;
  modifiedTime?: string;
  owners?: Array<{
    displayName?: string;
    emailAddress?: string;
  }>;
  success?: boolean;
  textContent?: string;
}

export interface DriveMultipleFilesResponse {
  files: DriveFileResponse[];
  totalFiles: number;
  failedFiles?: Array<{
    fileId: string;
    error: string;
  }>;
}

export interface DriveFileMetadata {
  id: string;
  name: string;
  mimeType: string;
  size?: number;
  createdTime?: string;
  modifiedTime?: string;
  webViewLink?: string;
  owners?: Array<{
    displayName?: string;
    emailAddress?: string;
  }>;
}
