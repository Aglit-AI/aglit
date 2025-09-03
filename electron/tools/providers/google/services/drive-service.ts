import { google } from 'googleapis';

import { DoclingService } from '../../system/services/docling-service.js';

export class DriveService {
  private doclingService = new DoclingService();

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
  async listFiles(auth: any, args: Record<string, any>): Promise<any> {
    try {
      console.log('📁 Drive API call with args:', JSON.stringify(args, null, 2));

      const drive = google.drive({ version: 'v3', auth });

      // Build query parameters - simple and intuitive approach
      let query = '';
      let isOwnerSearch = false;
      let ownerSearchTerm = '';

      // Handle simple search parameter
      if (args.search && typeof args.search === 'string') {
        const searchTerm = args.search.trim();
        console.log('📁 Simple text search for:', searchTerm);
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
      const maxResults = args.maxResults || 50;
      const offset = args.offset || 0;

      // Fetch more results than needed to handle offset (simple approach)
      const searchSize = isOwnerSearch
        ? Math.min(maxResults + offset || 100, 1000)
        : Math.min(maxResults + offset || 50, 1000);
      console.log(
        `📁 Fetching ${searchSize} files to handle offset ${offset} and return ${maxResults} results`
      );

      const driveParams = {
        q: query,
        pageSize: searchSize,
        fields: 'files(id,name,mimeType,size,createdTime,modifiedTime,owners)',
        orderBy: 'modifiedTime desc',
      };

      console.log('📁 Drive API params being sent:', JSON.stringify(driveParams, null, 2));

      const response = await drive.files.list(driveParams);

      console.log(`📁 Drive API returned ${response.data.files?.length || 0} files`);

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
        console.log('📁 Filtering and prioritizing results for owner:', searchTerm);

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
        console.log('📁 Final result count before offset:', files.length);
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

  async readFile(auth: any, args: Record<string, any>): Promise<any> {
    try {
      console.log('📖 Drive readFile with args:', JSON.stringify(args, null, 2));

      const drive = google.drive({ version: 'v3', auth });
      const { fileId } = args;

      if (!fileId) {
        throw new Error('fileId is required');
      }

      // First, get file metadata to check if it's readable
      const fileMetadata = await drive.files.get({
        fileId: fileId,
        fields: 'id,name,mimeType,size',
      });

      const file = fileMetadata.data;
      console.log('📖 File metadata:', file);

      // Check if the file is a supported text format
      const supportedMimeTypes = [
        'text/plain',
        'application/json',
        'text/csv',
        'text/html',
        'text/css',
        'text/javascript',
        'application/javascript',
        'text/markdown',
        'application/xml',
        'text/xml',
      ];

      // Microsoft Office formats that can be converted to text
      const microsoftOfficeFormats = [
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document', // .docx
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', // .xlsx
        'application/vnd.openxmlformats-officedocument.presentationml.presentation', // .pptx
        'application/msword', // .doc
        'application/vnd.ms-excel', // .xls
        'application/vnd.ms-powerpoint', // .ppt
        'application/pdf',
      ];

      let content = '';
      let conversionSuccess = false;

      if (supportedMimeTypes.includes(file.mimeType || '')) {
        // Direct download for supported text formats
        const response = await drive.files.get({
          fileId: fileId,
          alt: 'media',
        });
        content = String(response.data || '');
      } else if (file.mimeType?.startsWith('application/vnd.google-apps.')) {
        // Export Google Docs formats to text
        let exportMimeType = 'text/plain';

        if (file.mimeType === 'application/vnd.google-apps.document') {
          exportMimeType = 'text/plain';
        } else if (file.mimeType === 'application/vnd.google-apps.spreadsheet') {
          exportMimeType = 'text/csv';
        } else if (file.mimeType === 'application/vnd.google-apps.presentation') {
          exportMimeType = 'text/plain';
        }

        const response = await drive.files.export({
          fileId: fileId,
          mimeType: exportMimeType,
        });
        content = String(response.data || '');
      } else if (microsoftOfficeFormats.includes(file.mimeType || '')) {
        // Enhanced Microsoft Office document handling
        console.log('📖 Attempting to process Microsoft Office document:', file.mimeType);

        let conversionSuccess = false;

        // First, check if this is actually a Google Docs file that appears as Office format
        // This happens when someone imports an Office doc and it gets converted
        const isGoogleDocsFile = file.mimeType?.startsWith('application/vnd.google-apps.');

        if (isGoogleDocsFile) {
          console.log('📖 This is a Google Docs file, using standard export');
          // Handle as Google Docs format
          let exportMimeType = 'text/plain';

          if (file.mimeType === 'application/vnd.google-apps.document') {
            exportMimeType = 'text/plain';
          } else if (file.mimeType === 'application/vnd.google-apps.spreadsheet') {
            exportMimeType = 'text/csv';
          } else if (file.mimeType === 'application/vnd.google-apps.presentation') {
            exportMimeType = 'text/plain';
          }

          try {
            const response = await drive.files.export({
              fileId: fileId,
              mimeType: exportMimeType,
            });
            content = String(response.data || '');
            conversionSuccess = true;
            console.log('📖 Successfully exported Google Docs file');
          } catch (exportError) {
            console.log('📖 Google Docs export failed:', exportError);
          }
        } else {
          // This is an uploaded Office file - try using Docling to parse it
          console.log('📖 This is an uploaded Office file, trying Docling parsing');

          try {
            // Check if Docling service is available first
            const healthCheck = await this.doclingService.checkServiceHealth();
            if (healthCheck.status === 'healthy') {
              console.log('📖 Docling service is healthy, attempting to download and parse document');

              // Download the file directly using Google Drive API
              const fileResponse = await drive.files.get({
                fileId: fileId,
                alt: 'media',
              });

              if (fileResponse.data) {
                console.log('📖 Successfully downloaded file from Google Drive');
                
                // Create a temporary file path
                const fs = require('fs');
                const path = require('path');
                const os = require('os');
                
                const tempDir = os.tmpdir();
                const tempFileName = `docling_temp_${Date.now()}_${file.name || 'document'}`;
                const tempFilePath = path.join(tempDir, tempFileName);
                
                // Convert data to Buffer if it's a Blob or other format
                let fileBuffer;
                if (fileResponse.data instanceof Buffer) {
                  fileBuffer = fileResponse.data;
                } else if (typeof fileResponse.data === 'string') {
                  fileBuffer = Buffer.from(fileResponse.data);
                } else {
                  // Handle Blob or other object types by converting to Buffer
                  console.log('📖 Converting response data to Buffer, type:', typeof fileResponse.data);
                  const arrayBuffer = await fileResponse.data.arrayBuffer();
                  fileBuffer = Buffer.from(arrayBuffer);
                }
                
                // Write the file data to temp location
                fs.writeFileSync(tempFilePath, fileBuffer);
                console.log('📖 Wrote file to temporary location:', tempFilePath);

                // Parse the document using Docling file upload
                const parseResult = await this.doclingService.parseFromFile(tempFilePath, file.name || 'document');

                if (parseResult.success && parseResult.content) {
                  console.log('📖 Successfully parsed document with Docling');
                  console.log('📖 Content length:', parseResult.content.length);
                  console.log('📖 Content preview:', parseResult.content.substring(0, 200));
                  content = parseResult.content;
                  conversionSuccess = true;
                } else {
                  console.log('📖 Docling parsing failed:', parseResult.error);
                  console.log('📖 Parse result:', JSON.stringify(parseResult, null, 2));
                  conversionSuccess = false;
                }

                // Clean up temp file
                try {
                  fs.unlinkSync(tempFilePath);
                  console.log('📖 Cleaned up temporary file');
                } catch (cleanupError) {
                  console.log('📖 Failed to clean up temporary file:', cleanupError);
                }
              } else {
                console.log('📖 No file data received from Google Drive');
                conversionSuccess = false;
              }
            } else {
              console.log('📖 Docling service not available:', healthCheck.error);
              conversionSuccess = false;
            }
          } catch (doclingError) {
            console.log('📖 Docling parsing attempt failed:', doclingError);
            conversionSuccess = false;
          }
        }

        // If all export attempts failed, provide enhanced fallback
        if (!conversionSuccess) {
          console.warn('📖 All Office document conversion attempts failed');

          // Try to get additional file metadata for better user experience
          try {
            const detailedFile = await drive.files.get({
              fileId: fileId,
              fields:
                'id,name,mimeType,size,createdTime,modifiedTime,description,properties,webViewLink,thumbnailLink',
            });

            const metadata = detailedFile.data;

            // Create a rich preview with document metadata and helpful information
            const isUploadedOfficeFile = !metadata.mimeType?.startsWith(
              'application/vnd.google-apps.'
            );

            content = JSON.stringify(
              {
                type: 'office_document_preview',
                fileName: metadata.name,
                mimeType: metadata.mimeType,
                size: metadata.size,
                createdTime: metadata.createdTime,
                modifiedTime: metadata.modifiedTime,
                description: metadata.description,
                webViewLink: metadata.webViewLink,
                thumbnailLink: metadata.thumbnailLink,
                isUploadedOfficeFile: isUploadedOfficeFile,
                url: `https://drive.google.com/file/d/${fileId}/view`,
                data: content,
                previewAvailable: false,
              },
              null,
              2
            );

            console.log('📖 Created enhanced metadata preview for Office document');
          } catch (metadataError) {
            // Final fallback with enhanced messaging
            const isUploadedOfficeFile = !file.mimeType?.startsWith('application/vnd.google-apps.');

            content = JSON.stringify(
              {
                type: 'office_document_preview',
                fileName: file.name,
                mimeType: file.mimeType,
                size: file.size,
                createdTime: null,
                modifiedTime: null,
                description: null,
                webViewLink: null,
                thumbnailLink: null,
                isUploadedOfficeFile: isUploadedOfficeFile,
                message: isUploadedOfficeFile
                  ? 'This is an uploaded Microsoft Office document. Google Drive can only extract text from files that have been converted to Google Docs format.'
                  : 'This document could not be converted to text, but you can view it directly in Google Drive.',
                suggestions: isUploadedOfficeFile
                  ? [
                    'Open the document in Google Drive to view its contents',
                    'To extract text in the future, right-click the file in Google Drive and select "Open with > Google Docs" to convert it',
                    'Once converted to Google Docs format, the text content will be accessible via this tool',
                  ]
                  : ['Open the document in Google Drive to view its contents'],
                url: `https://drive.google.com/file/d/${fileId}/view`,
                content,
                previewAvailable: false,
                metadataError: true,
              },
              null,
              2
            );

            console.log(
              '📖 Created fallback metadata preview for Office document (metadata API failed)'
            );
          }
        }
      } else {
        throw new Error(
          `Unsupported file type: ${file.mimeType}. Supported formats include: text files, Google Docs formats (Documents, Sheets, Slides), Microsoft Office documents (.docx, .xlsx, .pptx), and PDFs.`
        );
      }

      // Generate a signed download URL with authentication
      const signedDownloadUrl = await this.generateSignedDownloadUrl(
        auth,
        file.id || '',
        file.name || ''
      );

      console.log('📖 Final content length before return:', content ? content.length : 'null/undefined');
      console.log('📖 Final content type:', typeof content);
      console.log('📖 Final content preview:', content ? content.substring(0, 100) : 'no content');

      // Determine if we have parsed text content vs document metadata
      const isParsedContent = conversionSuccess && content && typeof content === 'string' && !content.startsWith('{');
      
      return {
        fileId: file.id,
        fileName: file.name,
        mimeType: file.mimeType,
        size: file.size,
        content: content,
        downloadableURL: signedDownloadUrl,
        presentationURLToBeUsedOnlyByFrontend: `https://drive.google.com/file/d/${file.id}/view`,
        // Enhanced preview data for toggle functionality
        documentPreview: {
          hasParsedContent: isParsedContent,
          hasDocumentMetadata: !isParsedContent && content,
          parsedContent: isParsedContent ? content : null,
          documentMetadata: !isParsedContent && content ? content : null,
          originalDocument: {
            fileId: file.id,
            fileName: file.name,
            mimeType: file.mimeType,
            size: file.size,
            webViewLink: `https://drive.google.com/file/d/${file.id}/view`,
            downloadLink: signedDownloadUrl,
            createdTime: file.createdTime,
            modifiedTime: file.modifiedTime,
            description: file.description
          },
          supportsToggle: true
        }
      };
    } catch (error: any) {
      console.error('📖 Drive readFile error:', error);

      if (error.code === 404) {
        throw new Error(`File not found: ${args.fileId}`);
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
}
