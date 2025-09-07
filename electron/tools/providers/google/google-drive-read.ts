import { google } from 'googleapis';
import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { GoogleToolBase } from './shared/google-tool-base.js';
import { DoclingDocParsingService } from '../system/services/docling-doc-parsing-service.js';

// Helper function to simplify MIME types to user-friendly names
function simplifyMimeType(mimeType: string): string {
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

/**
 * Google Drive Read Tool - Read content from Google Drive files
 */
export class GoogleDriveReadTool extends GoogleToolBase {
  protected readonly toolId = 'google_drive_read_files';
  protected readonly toolName = 'Google Drive Files (Read Content)';
  protected readonly toolDescription = 'Read content from Google Drive files';
  protected readonly requiredScope = 'https://www.googleapis.com/auth/drive.readonly';

  private doclingService: DoclingDocParsingService | null = null;

  // Lazy initialization of DoclingService only when needed
  private getDoclingService(): DoclingDocParsingService {
    if (!this.doclingService) {
      console.log('📖 Initializing DoclingDocParsingService on-demand');
      this.doclingService = new DoclingDocParsingService();
    }
    return this.doclingService;
  }

  public getInputSchema() {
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

  public getOutputSchema() {
    return {
      type: 'object',
      properties: {
        files: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              fileId: { type: 'string', 'x-type': 'id' },
              fileName: { type: 'string', 'x-type': 'plaintext' },
              mimeType: { type: 'string' },
              size: { type: 'number' },
              url: { type: 'string', 'x-type': 'url' },
              signedUrl: { type: 'string', 'x-type': 'url' },
              signedPreviewUrl: { type: 'string', 'x-type': 'url' },
              parsedContent: { type: 'string', 'x-type': 'plaintext' },
              createdTime: { type: 'string' },
              modifiedTime: { type: 'string' },
              owners: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    displayName: { type: 'string', 'x-type': 'plaintext' },
                    emailAddress: { type: 'string', 'x-type': 'plaintext' }
                  }
                }
              }
            }
          }
        },
        totalFiles: { type: 'number' }
      },
      required: ['files', 'totalFiles']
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

    const originalMimeType = fileMetadata.data.mimeType || '';
    const file = {
      id: fileMetadata.data.id || '',
      name: fileMetadata.data.name || '',
      mimeType: originalMimeType,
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

    const microsoftOfficeFormats = [
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document', // .docx
      'application/msword', // .doc  
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', // .xlsx
      'application/vnd.ms-excel', // .xls
      'application/vnd.openxmlformats-officedocument.presentationml.presentation', // .pptx
      'application/vnd.ms-powerpoint', // .ppt
      'application/pdf'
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
    } else if (microsoftOfficeFormats.includes(file.mimeType || '')) {
      // Try Docling parsing for Office documents
      try {
        const doclingService = this.getDoclingService();
        const serviceReady = await doclingService.ensureServiceRunning();

        if (serviceReady) {
          // For Word documents, try the enhanced parsing first
          if (file.mimeType?.includes('wordprocessingml') || file.mimeType?.includes('msword')) {
            try {
              const enhancedResult = await doclingService.parseEnhanced(signedUrl);
              if (enhancedResult.success && enhancedResult.content) {
                parsedContent = enhancedResult.content;
                console.log('📖 Used enhanced parsing for Word document');
              } else {
                console.log('📖 Enhanced parsing failed, falling back to file-based parsing');
                throw new Error('Enhanced parsing failed');
              }
            } catch (enhancedError) {
              console.log('📖 Enhanced parsing error:', enhancedError);
              // Fall back to original file-based parsing
            }
          }

          // If enhanced parsing didn't work or wasn't applicable, use file-based parsing
          if (!parsedContent) {
            const fileResponse = await drive.files.get({
              fileId: fileId,
              alt: 'media',
            });

            if (fileResponse.data) {
              const fs = require('fs');
              const path = require('path');
              const os = require('os');

              const tempDir = os.tmpdir();
              const tempFileName = `docling_temp_${Date.now()}_${file.name || 'document'}`;
              const tempFilePath = path.join(tempDir, tempFileName);

              let fileBuffer: Buffer;
              if (fileResponse.data instanceof Buffer) {
                fileBuffer = fileResponse.data;
              } else if (typeof fileResponse.data === 'string') {
                fileBuffer = Buffer.from(fileResponse.data);
              } else if (fileResponse.data && typeof (fileResponse.data as any).arrayBuffer === 'function') {
                const arrayBuffer = await (fileResponse.data as any).arrayBuffer();
                fileBuffer = Buffer.from(arrayBuffer);
              } else {
                throw new Error(`Unsupported file data type: ${typeof fileResponse.data}`);
              }

              fs.writeFileSync(tempFilePath, fileBuffer);

              const parseResult = await doclingService.parseFromFile(tempFilePath, file.name || 'document');
              if (parseResult.success && parseResult.content) {
                parsedContent = parseResult.content;
              }

              // Clean up
              try {
                fs.unlinkSync(tempFilePath);
              } catch (cleanupError) {
                // Ignore cleanup errors
              }
            }
          }
        }
      } catch (error) {
        console.log('📖 Document parsing failed:', error);
        // Don't throw, just leave parsedContent undefined
      }
    }

    return {
      fileId: file.id,
      fileName: file.name || 'Unknown',
      mimeType: simplifyMimeType(file.mimeType || 'application/octet-stream'),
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