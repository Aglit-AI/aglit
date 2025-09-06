import { google } from 'googleapis';
import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { GoogleToolBase } from './shared/google-tool-base.js';

/**
 * Google Drive Read Tool - Read content from Google Drive files
 */
export class GoogleDriveReadTool extends GoogleToolBase {
  protected readonly toolId = 'google_drive_read_files';
  protected readonly toolName = 'Google Drive Files (Read Content)';
  protected readonly toolDescription = 'Read content from Google Drive files';
  protected readonly requiredScope = 'https://www.googleapis.com/auth/drive.readonly';

  protected getInputSchema() {
    return {
      type: 'object',
      properties: {
        fileIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Array of Google Drive file IDs to read (max 10 files)'
        }
      },
      required: ['fileIds']
    };
  }

  public async execute(parameters: any, userConnection?: any): Promise<CallToolResult> {
    try {
      const auth = this.createAuthClient(userConnection);
      const drive = google.drive({ version: 'v3', auth });

      const { fileIds } = parameters;

      if (!fileIds || !Array.isArray(fileIds) || fileIds.length === 0) {
        throw new Error('fileIds array is required and must contain at least one file ID');
      }

      if (fileIds.length > 10) {
        throw new Error('Maximum 10 files can be read at once');
      }

      const files = [];
      const failedFiles = [];

      // Process files sequentially
      for (const fileId of fileIds) {
        try {
          // Validate file ID format
          if (!this.isValidFileId(fileId)) {
            throw new Error(`Invalid file ID format: "${fileId}"`);
          }

          const fileResult = await this.readSingleFile(drive, auth, fileId);
          files.push(fileResult);
        } catch (error: any) {
          failedFiles.push({
            fileId: fileId,
            error: error.message || 'Unknown error'
          });
        }
      }

      const result = {
        files,
        totalFiles: files.length,
        failedFiles: failedFiles.length > 0 ? failedFiles : undefined
      };

      return this.createSuccessResult(result);

    } catch (error: any) {
      if (error.message === 'SCOPE_REQUIRED') {
        throw error;
      }
      return this.handleGoogleApiError(error);
    }
  }

  private async readSingleFile(drive: any, auth: any, fileId: string) {
    // Get file metadata
    const fileMetadata = await drive.files.get({
      fileId: fileId,
      fields: 'id,name,mimeType,size,createdTime,modifiedTime,owners,webViewLink',
    });

    const file = {
      id: fileMetadata.data.id || '',
      name: fileMetadata.data.name || '',
      mimeType: fileMetadata.data.mimeType || '',
      size: fileMetadata.data.size ? parseInt(fileMetadata.data.size) : undefined,
      createdTime: fileMetadata.data.createdTime || undefined,
      modifiedTime: fileMetadata.data.modifiedTime || undefined,
      webViewLink: fileMetadata.data.webViewLink || undefined,
      owners: fileMetadata.data.owners?.map((owner: { displayName?: string; emailAddress?: string }) => ({
        displayName: owner.displayName || undefined,
        emailAddress: owner.emailAddress || undefined,
      })) || undefined
    };
    
    // Generate URLs
    const url = `https://drive.google.com/file/d/${file.id}/view`;
    const signedUrl = this.generateSignedDownloadUrl(auth, file.id, file.name);
    const signedPreviewUrl = this.generateSignedPreviewUrl(auth, file.id, file.name);
    
    // Try to get parsed content for supported formats
    let parsedContent: string | undefined;
    
    const supportedTextFormats = [
      'text/plain', 'application/json', 'text/csv', 'text/html', 
      'text/css', 'text/javascript', 'application/javascript', 
      'text/markdown', 'application/xml', 'text/xml'
    ];

    if (supportedTextFormats.includes(file.mimeType || '')) {
      // Direct text file download
      const response = await drive.files.get({
        fileId: fileId,
        alt: 'media',
      });
      parsedContent = String(response.data || '');
    } else if (file.mimeType?.startsWith('application/vnd.google-apps.')) {
      // Google Docs export
      const exportMimeType = file.mimeType === 'application/vnd.google-apps.spreadsheet' ? 'text/csv' : 'text/plain';
      const response = await drive.files.export({
        fileId: fileId,
        mimeType: exportMimeType,
      });
      parsedContent = String(response.data || '');
    }

    return {
      fileId: file.id,
      fileName: file.name || 'Unknown',
      mimeType: file.mimeType || 'application/octet-stream',
      size: file.size,
      url,
      signedUrl,
      signedPreviewUrl,
      parsedContent,
      createdTime: file.createdTime,
      modifiedTime: file.modifiedTime,
      owners: file.owners
    };
  }

  private isValidFileId(fileId: string): boolean {
    // Google Drive file IDs should be 10-50 characters containing only letters, numbers, hyphens, and underscores
    if (fileId.length < 10 || fileId.length > 50 || !/^[a-zA-Z0-9_-]+$/.test(fileId)) {
      return false;
    }
    
    // Check for repetitive patterns that indicate hallucination
    if (/(.{3,})\1{2,}/.test(fileId)) {
      return false;
    }

    return true;
  }
}

// Export singleton instance
export const googleDriveReadTool = new GoogleDriveReadTool();