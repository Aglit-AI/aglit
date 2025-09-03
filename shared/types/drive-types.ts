export interface DriveFileResponse {
  fileId: string;
  fileName: string;
  mimeType: string;
  size?: number;
  url: string;
  signedUrl: string;
  parsedContent?: string;
}

export interface DriveFileMetadata {
  id: string;
  name: string;
  mimeType: string;
  size?: number;
}