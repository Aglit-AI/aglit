import { google } from 'googleapis';
import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { GoogleToolBase } from './shared/google-tool-base.js';


/**
 * Google Drive Read Tool - Read content from Google Drive files
 */
export class GoogleDriveReadTool extends GoogleToolBase {
  protected readonly toolId = 'google_drive_read_files';
  protected readonly toolName = 'Google Drive Read File';
  protected readonly toolDescription = 'Read content from a Google Drive file using Google\'s built-in text extraction';
  protected readonly requiredScope = 'https://www.googleapis.com/auth/drive';
  // Simple in-memory cache keyed by fileId:modifiedTime
  private static cache: Map<string, any> = new Map();

  public getInputSchema() {
    return {
      type: 'object',
      properties: {
        fileId: {
          type: 'string',
          description: 'Google Drive file ID to read'
        },
        extractText: {
          type: 'boolean',
          description: 'Extract text content (slower). Defaults to false for performance.'
        },
        deepExtract: {
          type: 'boolean',
          description: 'Use slower copy-conversion for non-Google docs to improve extraction (size-limited).'
        }
      },
      required: ['fileId']
    };
  }

  public getOutputSchema() {
    return {
      type: 'object',
      properties: {
        fileId: { type: 'string', 'x-type': 'id' },
        fileName: { type: 'string', 'x-type': 'plaintext' },
        mimeType: { type: 'string' },
        size: { type: 'number' },
        driveUrl: { type: 'string', 'x-type': 'url' },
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
      },
      required: ['fileId', 'fileName', 'mimeType']
    };
  }

  public async execute(parameters: any, userConnection?: any): Promise<CallToolResult> {
    try {
      const auth = this.createAuthClient(userConnection);
      const drive = google.drive({ version: 'v3', auth });

      const { fileId } = parameters;
      const extractText: boolean = parameters?.extractText === true; // default false for speed
      const deepExtract: boolean = parameters?.deepExtract === true; // opt-in

      if (!fileId || typeof fileId !== 'string') {
        throw new Error('fileId is required and must be a string');
      }

      // Validate file ID format
      if (!this.isValidFileId(fileId)) {
        throw new Error(`Invalid file ID format: "${fileId}"`);
      }

      const fileResult = await this.readSingleFile(drive, auth, fileId, { extractText, deepExtract });

      return this.createSuccessResult(fileResult);

    } catch (error: any) {
      if (error.message === 'SCOPE_REQUIRED') {
        throw error;
      }
      return this.handleGoogleApiError(error);
    }
  }

  private async readSingleFile(
    drive: any,
    auth: any,
    fileId: string,
    opts: { extractText: boolean; deepExtract: boolean }
  ) {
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
    const driveUrl = url; // Provide consistent field naming with list tool
    const signedUrl = this.generateSignedDownloadUrl(auth, file.id, file.name);
    const signedPreviewUrl = this.generateSignedPreviewUrl(auth, file.id, file.name);

    // Check cache first
    const cacheKey = `${file.id}:${file.modifiedTime || ''}`;
    const cached = GoogleDriveReadTool.cache.get(cacheKey);

    // Fast path: if not extracting, return metadata + preview immediately, optionally reusing cached parsedContent
    if (!opts.extractText) {
      const fastResult = {
        fileId: file.id,
        fileName: file.name || 'Unknown',
        mimeType: file.mimeType || 'application/octet-stream',
        size: file.size,
        driveUrl,
        url,
        signedUrl,
        signedPreviewUrl,
        parsedContent: cached?.parsedContent, // reuse if available
        createdTime: file.createdTime,
        modifiedTime: file.modifiedTime,
        owners: file.owners,
      };
      // Update cache base entry
      GoogleDriveReadTool.cache.set(cacheKey, fastResult);
      return fastResult;
    }

    // Extract text content using Google's capabilities (selectively)
    let parsedContent: string | undefined = cached?.parsedContent;
    if (!parsedContent) {
      try {
        if (file.mimeType?.startsWith('application/vnd.google-apps.')) {
          // Google Workspace docs: fast export
          parsedContent = await this.extractGoogleWorkspaceContent(
            drive,
            fileId,
            file.mimeType || ''
          );
        } else {
          // Non-Google formats: avoid heavy conversion by default
          const sizeLimit = 10 * 1024 * 1024; // 10MB
          const withinSize = (file.size || 0) <= sizeLimit;
          if (opts.deepExtract && withinSize) {
            parsedContent = await this.extractOfficeDocumentContent(
              drive,
              fileId,
              file.mimeType || '',
              file.name || ''
            );
          } else {
            // Try a lightweight direct export where possible
            parsedContent = await (async () => {
              try {
                const response = await drive.files.export({
                  fileId: fileId,
                  mimeType: 'text/plain',
                });
                return String(response.data || '').trim() || undefined;
              } catch {
                return undefined;
              }
            })();
          }
        }
      } catch (error) {
        console.log('📖 Text extraction failed:', error);
        // Leave parsedContent undefined
      }
    }

    const result = {
      fileId: file.id,
      fileName: file.name || 'Unknown',
      mimeType: file.mimeType || 'application/octet-stream',
      size: file.size,
      driveUrl,
      url,
      signedUrl,
      signedPreviewUrl,
      parsedContent,
      createdTime: file.createdTime,
      modifiedTime: file.modifiedTime,
      owners: file.owners
    };
    GoogleDriveReadTool.cache.set(cacheKey, result);
    return result;
  }

  /**
   * Extract text content using Google's built-in capabilities
   */
  private async extractTextContent(drive: any, fileId: string, mimeType: string, fileName: string): Promise<string | undefined> {
    const supportedTextFormats = [
      'text/plain', 'application/json', 'text/csv', 'text/html',
      'text/css', 'text/javascript', 'application/javascript',
      'text/markdown', 'application/xml', 'text/xml'
    ];

    const supportedOfficeFormats = [
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document', // .docx
      'application/msword', // .doc  
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', // .xlsx
      'application/vnd.ms-excel', // .xls
      'application/vnd.openxmlformats-officedocument.presentationml.presentation', // .pptx
      'application/vnd.ms-powerpoint', // .ppt
      'application/pdf'
    ];

    // 1. Direct text files - download as-is
    if (supportedTextFormats.includes(mimeType)) {
      const response = await drive.files.get({
        fileId: fileId,
        alt: 'media',
      });
      return String(response.data || '');
    }

    // 2. Google Workspace documents - use export API
    if (mimeType.startsWith('application/vnd.google-apps.')) {
      return await this.extractGoogleWorkspaceContent(drive, fileId, mimeType);
    }

    // 3. Any other uploaded documents - try blob conversion approach
    return await this.extractOfficeDocumentContent(drive, fileId, mimeType, fileName);
  }

  /**
   * Extract content from Google Workspace documents using export API
   */
  private async extractGoogleWorkspaceContent(drive: any, fileId: string, mimeType: string): Promise<string | undefined> {
    let exportMimeType = 'text/plain';
    
    // Use CSV for spreadsheets to preserve structure
    if (mimeType === 'application/vnd.google-apps.spreadsheet') {
      exportMimeType = 'text/csv';
    }

    try {
      const response = await drive.files.export({
        fileId: fileId,
        mimeType: exportMimeType,
      });
      return String(response.data || '');
    } catch (error: any) {
      console.log(`📖 Failed to export Google Workspace document: ${error.message}`);
      return undefined;
    }
  }

  /**
   * Extract content from any uploaded document using Google Drive's conversion capabilities
   */
  private async extractOfficeDocumentContent(drive: any, fileId: string, mimeType: string, fileName: string): Promise<string | undefined> {
    try {
      console.log(`📖 Attempting text extraction for ${fileName} (${mimeType})`);
      
      // Try using files.copy to convert the document to Google Docs format
      try {
        const tempFileName = `temp_conversion_${Date.now()}_${fileName}`;
        
        // Use files.copy to convert to Google Docs format
        const copyResponse = await drive.files.copy({
          fileId: fileId,
          resource: {
            name: tempFileName,
            mimeType: 'application/vnd.google-apps.document' // Convert to Google Docs
          }
        });

        const tempFileId = copyResponse.data.id;
        if (tempFileId) {
          try {
            // Now export the converted Google Doc as text
            const textResponse = await drive.files.export({
              fileId: tempFileId,
              mimeType: 'text/plain',
            });

            if (textResponse.data) {
              const textContent = String(textResponse.data).trim();
              if (textContent) {
                console.log(`📖 Successfully extracted text from ${fileName} via copy conversion`);
                // Clean up temp file
                await drive.files.delete({ fileId: tempFileId }).catch(() => {});
                return textContent;
              }
            }
          } catch (exportError) {
            console.log(`📖 Export after copy conversion failed: ${exportError}`);
          }
          
          // Clean up temp file
          await drive.files.delete({ fileId: tempFileId }).catch(() => {});
        }
      } catch (copyError: any) {
        console.log(`📖 Copy conversion failed: ${copyError.message}`);
      }

      // Fallback: try direct export (works for some formats)
      try {
        const response = await drive.files.export({
          fileId: fileId,
          mimeType: 'text/plain',
        });
        
        if (response.data) {
          const textContent = String(response.data).trim();
          if (textContent) {
            console.log(`📖 Successfully extracted text from ${fileName} via direct export`);
            return textContent;
          }
        }
      } catch (directExportError: any) {
        console.log(`📖 Direct export failed: ${directExportError.message}`);
      }

      // If all methods fail
      console.log(`📖 No text extraction method worked for ${mimeType}`);
      return `[Text extraction not supported for this ${mimeType} file by Google Drive]`;

    } catch (error: any) {
      console.log(`📖 Document text extraction failed: ${error.message}`);
      return `[Error extracting text from ${fileName}: ${error.message}]`;
    }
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

  protected createDataSummary(data: any): string {
    if (data.fileName) {
      const hasContent = data.parsedContent ? ' (with extracted content)' : '';
      return `Read file: ${data.fileName}${hasContent}`;
    }
    return 'File read successfully';
  }
}

// Export singleton instance
export const googleDriveReadTool = new GoogleDriveReadTool();
