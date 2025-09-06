import { google } from 'googleapis';

import { DoclingService } from '../../system/services/docling-service.js';
import { DriveFileResponse, DriveFileMetadata, DriveMultipleFilesResponse } from '../../../../../shared/types/drive-types';

export class DriveService {
  private doclingService: DoclingService | null = null;

  // Lazy initialization of DoclingService only when needed
  private getDoclingService(): DoclingService {
    if (!this.doclingService) {
      console.log('📖 Initializing DoclingService on-demand');
      this.doclingService = new DoclingService();
    }
    return this.doclingService;
  }

  // Local enhanced Word document parsing using python-docx directly
  private async parseWordDocumentWithHeaders(filePath: string): Promise<string | null> {
    try {
      // Use Node.js to call python-docx directly
      const { spawn } = require('child_process');
      const path = require('path');
      
      // Create a simple Python script to extract headers, content, and footers
      const pythonScript = `
import sys
import docx

def extract_word_content(file_path):
    try:
        doc = docx.Document(file_path)
        full_text = []
        
        # Extract headers from all sections
        for section in doc.sections:
            if section.header:
                header_text = []
                for paragraph in section.header.paragraphs:
                    if paragraph.text.strip():
                        header_text.append(paragraph.text.strip())
                if header_text:
                    full_text.extend(header_text)
        
        # Extract main document text
        for paragraph in doc.paragraphs:
            if paragraph.text.strip():
                full_text.append(paragraph.text.strip())
        
        # Extract footers from all sections
        for section in doc.sections:
            if section.footer:
                footer_text = []
                for paragraph in section.footer.paragraphs:
                    if paragraph.text.strip():
                        footer_text.append(paragraph.text.strip())
                if footer_text:
                    full_text.extend(footer_text)
        
        return '\\n'.join(full_text)
    except Exception as e:
        print(f"Error: {e}", file=sys.stderr)
        return None

if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("Usage: python script.py <file_path>", file=sys.stderr)
        sys.exit(1)
    
    result = extract_word_content(sys.argv[1])
    if result:
        print(result)
    else:
        sys.exit(1)
`;

      return new Promise((resolve, reject) => {
        const pythonProcess = spawn('python3', ['-c', pythonScript, filePath]);
        
        let output = '';
        let error = '';
        
        pythonProcess.stdout.on('data', (data: any) => {
          output += data.toString();
        });
        
        pythonProcess.stderr.on('data', (data: any) => {
          error += data.toString();
        });
        
        pythonProcess.on('close', (code: any) => {
          if (code === 0 && output.trim()) {
            resolve(output.trim());
          } else {
            console.log('📖 Python docx extraction failed:', error);
            resolve(null);
          }
        });
        
        pythonProcess.on('error', (err: any) => {
          console.log('📖 Python process error:', err);
          resolve(null);
        });
      });
    } catch (error) {
      console.log('📖 Local enhanced parsing error:', error);
      return null;
    }
  }

  private async generateSignedDownloadUrl(
    auth: any,
    fileId: string,
    fileName?: string
  ): Promise<string> {
    try {
      // Get the access token from the auth client
      const accessToken = auth.credentials?.access_token;

      if (!accessToken) {
        console.warn('No access token available, falling back to public URL');
        return `https://drive.google.com/uc?export=download&id=${fileId}`;
      }

      // Create a signed URL that includes the access token
      // This URL will be valid as long as the access token is valid (typically 1 hour)
      const signedUrl = `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media&access_token=${accessToken}`;

      console.log('✅ Generated signed download URL for file:', fileName || fileId);
      return signedUrl;
    } catch (error: any) {
      console.error('Failed to generate signed download URL:', error);
      // Fallback to public URL format
      return `https://drive.google.com/uc?export=download&id=${fileId}`;
    }
  }

  private async generateSignedPreviewUrl(
    auth: any,
    fileId: string,
    fileName?: string
  ): Promise<string> {
    try {
      // Get the access token from the auth client
      const accessToken = auth.credentials?.access_token;

      if (!accessToken) {
        console.warn('No access token available for preview, falling back to public URL');
        return `https://drive.google.com/file/d/${fileId}/preview`;
      }

      // Use our local proxy service for authenticated previews
      // This allows us to handle authentication properly while avoiding CORS issues
      const serverPort = process.env.SERVER_PORT || '8080';
      const serverHost = process.env.SERVER_HOST || 'localhost';
      
      const proxyUrl = `http://${serverHost}:${serverPort}/proxy/preview/google/${fileId}?access_token=${accessToken}&user_id=default-user`;

      console.log('✅ Generated proxy preview URL for file:', fileName || fileId);
      return proxyUrl;
    } catch (error: any) {
      console.error('Failed to generate signed preview URL:', error);
      // Fallback to public URL format
      return `https://drive.google.com/file/d/${fileId}/preview`;
    }
  }

  async listFiles(auth: any, args: Record<string, any>): Promise<any> {
    try {

      const drive = google.drive({ version: 'v3', auth });

      // Build query parameters - simple and intuitive approach
      let query = '';
      let isOwnerSearch = false;
      let ownerSearchTerm = '';

      // Handle simple search parameter
      if (args.search && typeof args.search === 'string') {
        const searchTerm = args.search.trim();
        query = `fullText contains '${searchTerm}' or name contains '${searchTerm}'`;
      }

      // Handle owner-based search parameter
      if (args.ownerName && typeof args.ownerName === 'string') {
        ownerSearchTerm = args.ownerName.trim();
        isOwnerSearch = true;
        console.log('📁 Owner-based search for:', ownerSearchTerm);

        // If we already have a search query, combine them
        const ownerQuery = `fullText contains '${ownerSearchTerm}' or name contains '${ownerSearchTerm}'`;
        query = query ? `(${query}) and (${ownerQuery})` : ownerQuery;
      }

      // Handle legacy query parameter (for backwards compatibility)
      if (!query && args.query && typeof args.query === 'string') {
        const originalQuery = args.query.trim();
        console.log('📁 Regular query search:', originalQuery);

        // Handle legacy owner searches in query parameter (for backwards compatibility)
        if (/owners?\s+(contains|has)|in\s+owners?/i.test(originalQuery)) {
          console.log('📁 Legacy owner search detected in query, converting to ownerName approach');
          const searchTermMatch = originalQuery.match(/'([^']+)'/);
          if (searchTermMatch) {
            ownerSearchTerm = searchTermMatch[1];
            isOwnerSearch = true;

            // Check if it looks like an email address
            if (ownerSearchTerm.includes('@')) {
              console.log('📁 Email detected, using exact owner search');
              query = `'${ownerSearchTerm}' in owners`;
            } else {
              console.log('📁 Name detected, using broader search with client-side filtering');
              query = `fullText contains '${ownerSearchTerm}' or name contains '${ownerSearchTerm}'`;
            }
          }
        } else {
          // Regular query, use as-is
          query = originalQuery;
        }
      }

      // Add folder constraint if folderId is provided
      if (args.folderId && args.folderId !== 'root') {
        const folderQuery = `'${args.folderId}' in parents`;
        query = query ? `${query} and ${folderQuery}` : folderQuery;
      }

      // When searching for a person, increase results to get more potential matches
      const maxResults = args.maxResults || 5;
      const offset = args.offset || 0;

      // Fetch more results than needed to handle offset (simple approach)
      const searchSize = isOwnerSearch
        ? Math.min(maxResults + offset || 100, 1000)
        : Math.min(maxResults + offset || 5, 1000);

      const driveParams = {
        q: query,
        pageSize: searchSize,
        fields: 'files(id,name,mimeType,size,createdTime,modifiedTime,owners)',
        orderBy: 'modifiedTime desc',
      };


      const response = await drive.files.list(driveParams);


      let files =
        response.data.files?.map(file => ({
          id: file.id,
          name: file.name,
          mimeType: file.mimeType,
          size: file.size,
          createdTime: file.createdTime,
          modifiedTime: file.modifiedTime,
          driveUrl: `https://drive.google.com/file/d/${file.id}/view`,
          owners: file.owners?.map(owner => ({
            displayName: owner.displayName,
            emailAddress: owner.emailAddress,
          })),
        })) || [];

      // If this was an owner search, filter and prioritize files owned by people matching the search term
      if (isOwnerSearch && ownerSearchTerm) {
        const searchTerm = ownerSearchTerm.toLowerCase();

        // Separate files into those owned by matching people and others
        const ownedByPerson: typeof files = [];
        const otherFiles: typeof files = [];

        files.forEach(file => {
          const matchingOwners = file.owners?.filter(owner => {
            const displayName = owner.displayName?.toLowerCase() || '';
            const emailName = owner.emailAddress?.split('@')[0].toLowerCase() || '';

            // Simple matching: search term can be contained in owner name or email
            return (
              displayName.includes(searchTerm) ||
              emailName.includes(searchTerm) ||
              owner.emailAddress?.toLowerCase().includes(searchTerm)
            );
          });

          const isOwnedByMatchingPerson = matchingOwners && matchingOwners.length > 0;

          if (isOwnedByMatchingPerson) {
            console.log(
              `📁 File "${file.name}" owned by matching person:`,
              matchingOwners.map(o => `${o.displayName} (${o.emailAddress})`)
            );
            ownedByPerson.push(file);
          } else {
            console.log(
              `📁 File "${file.name}" owners:`,
              file.owners?.map(o => `${o.displayName} (${o.emailAddress})`) || 'No owners'
            );
            otherFiles.push(file);
          }
        });

        // Return files owned by matching person first, then others
        files = [...ownedByPerson, ...otherFiles];
        console.log(
          `📁 Found ${ownedByPerson.length} files owned by '${searchTerm}', ${otherFiles.length} other files`
        );
        console.log(
          '📁 Sample of files owned by matching person:',
          ownedByPerson.slice(0, 3).map(f => f.name)
        );
      }

      // Apply offset and limit to results
      if (offset > 0 || maxResults < files.length) {
        const originalCount = files.length;
        files = files.slice(offset, offset + maxResults);
        console.log(
          `📁 Applied offset ${offset} and limit ${maxResults}: ${originalCount} -> ${files.length} files`
        );
      }

      return files;
    } catch (error: any) {
      console.error('📁 Drive API error details:', {
        code: error.code,
        message: error.message,
        errors: error.errors,
        fullError: error,
      });

      if (error.code === 400) {
        // Check if it's a parameter validation issue
        const isParamError =
          error.message?.includes('Invalid value') || error.message?.includes('pageSize');

        if (isParamError) {
          return {
            success: false,
            error: 'Invalid parameters provided to Drive API.',
            details: `${error.message} - Detailed error: ${JSON.stringify(error.errors || [], null, 2)}`,
            fixTool: null, // No fix action for parameter errors
          };
        } else {
          return {
            success: false,
            error: 'Drive API request failed.',
            details: `${error.message} - Full error details: ${JSON.stringify(error, null, 2)}`,
            fixTool: {
              type: 'restart_auth',
              message: 'Re-authenticate with Google',
              providerId: 'google',
            },
          };
        }
      }

      if (error.code === 401 || error.code === 403) {
        return {
          success: false,
          error: 'Drive authentication failed. Please re-authenticate.',
          details: error.message,
          fixTool: {
            type: 'restart_auth',
            message: 'Re-authenticate with Google',
            providerId: 'google',
          },
        };
      }

      throw error;
    }
  }

  async readFile(auth: any, args: Record<string, any>): Promise<DriveFileResponse> {
    const { fileId } = args;

    if (!fileId) {
      throw new Error('fileId is required');
    }

    // Validate file ID format - Google Drive file IDs should not have repetitive patterns like hallucinated IDs
    if (fileId.length < 10 || fileId.length > 50 || !/^[a-zA-Z0-9_-]+$/.test(fileId)) {
      throw new Error(`Invalid file ID format: "${fileId}". Google Drive file IDs should be 10-50 characters containing only letters, numbers, hyphens, and underscores. This looks like a hallucinated ID - please use the google_drive_list tool to find the correct file ID first.`);
    }
    
    // Check for repetitive patterns that indicate hallucination
    if (/(.{3,})\1{2,}/.test(fileId)) {
      throw new Error(`Invalid file ID: "${fileId}". This appears to be a hallucinated file ID with repetitive patterns. Please use the google_drive_list tool to find the correct file ID first.`);
    }

    try {
      const drive = google.drive({ version: 'v3', auth });
      
      // Get file metadata - include all fields we need for the frontend
      const fileMetadata = await drive.files.get({
        fileId: fileId,
        fields: 'id,name,mimeType,size,createdTime,modifiedTime,owners,webViewLink',
      });

      const file: DriveFileMetadata = {
        id: fileMetadata.data.id || '',
        name: fileMetadata.data.name || '',
        mimeType: fileMetadata.data.mimeType || '',
        size: fileMetadata.data.size ? parseInt(fileMetadata.data.size) : undefined,
        createdTime: fileMetadata.data.createdTime || undefined,
        modifiedTime: fileMetadata.data.modifiedTime || undefined,
        webViewLink: fileMetadata.data.webViewLink || undefined,
        owners: fileMetadata.data.owners?.map(owner => ({
          displayName: owner.displayName || undefined,
          emailAddress: owner.emailAddress || undefined,
        })) || undefined
      };
      
      // Generate URLs
      const url = `https://drive.google.com/file/d/${file.id}/view`;
      const signedUrl = await this.generateSignedDownloadUrl(auth, file.id, file.name || '');
      const signedPreviewUrl = await this.generateSignedPreviewUrl(auth, file.id, file.name || '');
      
      // Try to get parsed content for supported formats
      let parsedContent: string | undefined;
      
      const supportedTextFormats = [
        'text/plain', 'application/json', 'text/csv', 'text/html', 'text/css', 
        'text/javascript', 'application/javascript', 'text/markdown', 'application/xml', 'text/xml'
      ];
      
      const microsoftOfficeFormats = [
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document', // .docx
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', // .xlsx
        'application/vnd.openxmlformats-officedocument.presentationml.presentation', // .pptx
        'application/msword', 'application/vnd.ms-excel', 'application/vnd.ms-powerpoint', 'application/pdf'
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
                
                // For Word documents, try enhanced parsing first using the local file
                if (file.mimeType?.includes('wordprocessingml') || file.mimeType?.includes('msword')) {
                  try {
                    console.log('📖 Attempting local enhanced parsing for Word document:', file.name);
                    const enhancedResult = await this.parseWordDocumentWithHeaders(tempFilePath);
                    if (enhancedResult) {
                      parsedContent = enhancedResult;
                      console.log('📖 Successfully used local enhanced parsing for Word document');
                    }
                  } catch (enhancedError) {
                    console.log('📖 Local enhanced parsing failed, falling back to Docling');
                  }
                }
                
                // If enhanced parsing didn't work, use regular Docling
                if (!parsedContent) {
                  const parseResult = await doclingService.parseFromFile(tempFilePath, file.name || 'document');
                  if (parseResult.success && parseResult.content) {
                    parsedContent = parseResult.content;
                  }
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
        } catch (doclingError) {
          // If Docling fails, we'll just not have parsed content
        }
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

    } catch (error: any) {
      if (error.code === 404) {
        throw new Error(`File not found: ${fileId}`);
      }

      if (error.code === 401 || error.code === 403) {
        const scopeError = new Error('SCOPE_REQUIRED');
        (scopeError as any).scopeError = {
          requiredScope: 'drive.readonly',
          providerId: 'google',
          message: 'This tool requires Google Drive access to read files.',
        };
        throw scopeError;
      }

      throw error;
    }
  }

  async writeFile(auth: any, args: Record<string, any>): Promise<any> {
    try {
      console.log(
        '✍️ Drive writeFile with args:',
        JSON.stringify({ ...args, content: `[${args.content?.length || 0} chars]` }, null, 2)
      );

      const drive = google.drive({ version: 'v3', auth });
      const { fileName, content, parentFolderId, mimeType } = args;

      if (!fileName || !content) {
        throw new Error('fileName and content are required');
      }

      const fileMetadata: any = {
        name: fileName,
      };

      if (parentFolderId) {
        fileMetadata.parents = [parentFolderId];
      }

      const media = {
        mimeType: mimeType || 'text/plain',
        body: content,
      };

      // Create the file
      const response = await drive.files.create({
        requestBody: fileMetadata,
        media: media,
        fields: 'id,name,mimeType,size,createdTime,webViewLink',
      });

      const file = response.data;
      console.log('✍️ File created:', file);

      return {
        fileId: file.id,
        fileName: file.name,
        mimeType: file.mimeType,
        size: file.size,
        createdTime: file.createdTime,
        driveUrl: file.webViewLink,
        message: `Successfully created "${fileName}" in Google Drive`,
      };
    } catch (error: any) {
      console.error('✍️ Drive writeFile error:', error);

      if (error.code === 401 || error.code === 403) {
        const scopeError = new Error('SCOPE_REQUIRED');
        (scopeError as any).scopeError = {
          requiredScope: 'drive.file',
          providerId: 'google',
          message: 'This tool requires Google Drive access to write files.',
        };
        throw scopeError;
      }

      throw error;
    }
  }

  async readFiles(auth: any, args: Record<string, any>, streamUpdate?: (type: string, data: any) => void): Promise<DriveMultipleFilesResponse> {
    const { fileIds } = args;

    if (!fileIds || !Array.isArray(fileIds) || fileIds.length === 0) {
      throw new Error('fileIds array is required and must contain at least one file ID');
    }

    if (fileIds.length > 10) {
      throw new Error('Maximum 10 files can be read at once');
    }

    const files: DriveFileResponse[] = [];
    const failedFiles: Array<{ fileId: string; error: string }> = [];

    // Emit start event
    if (streamUpdate) {
      streamUpdate('start', {
        status: `Starting to read ${fileIds.length} file(s)...`,
        totalFiles: fileIds.length,
        completedFiles: 0
      });
    }

    // Process files sequentially to enable streaming progress
    for (let i = 0; i < fileIds.length; i++) {
      const fileId = fileIds[i];
      
      try {
        // Emit progress event before processing each file
        if (streamUpdate) {
          streamUpdate('progress', {
            status: `Reading file ${i + 1} of ${fileIds.length}...`,
            currentFile: fileId,
            completedFiles: i,
            totalFiles: fileIds.length,
            progress: Math.round((i / fileIds.length) * 100)
          });
        }

        const fileResponse = await this.readFile(auth, { fileId });
        files.push(fileResponse);

        // Emit file completed event
        if (streamUpdate) {
          streamUpdate('file_completed', {
            fileId: fileId,
            fileName: fileResponse.fileName,
            completedFiles: i + 1,
            totalFiles: fileIds.length,
            progress: Math.round(((i + 1) / fileIds.length) * 100)
          });
        }

      } catch (error: any) {
        failedFiles.push({
          fileId: fileId,
          error: error.message || 'Unknown error'
        });

        // Emit file failed event
        if (streamUpdate) {
          streamUpdate('file_failed', {
            fileId: fileId,
            error: error.message || 'Unknown error',
            completedFiles: i + 1,
            totalFiles: fileIds.length,
            progress: Math.round(((i + 1) / fileIds.length) * 100)
          });
        }
      }
    }

    return {
      files,
      totalFiles: files.length,
      failedFiles: failedFiles.length > 0 ? failedFiles : undefined
    };
  }
}
