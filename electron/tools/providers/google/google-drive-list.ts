import { google } from 'googleapis';
import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { GoogleToolBase } from './shared/google-tool-base.js';

/**
 * Google Drive List Tool - Search and list Google Drive files
 */
export class GoogleDriveListTool extends GoogleToolBase {
  protected readonly toolId = 'google_drive_list';
  protected readonly toolName = 'Google Drive Files (List)';
  protected readonly toolDescription = 'Search and list Google Drive files';
  protected readonly requiredScope = 'https://www.googleapis.com/auth/drive.readonly';

  protected getInputSchema() {
    return {
      type: 'object',
      properties: {
        search: { 
          type: 'string', 
          description: 'Google Drive API search query. Example: name contains \'resume\' or fullText contains \'resume\'' 
        },
        limit: { 
          type: 'number', 
          description: 'Maximum number of files to return (default: 20, max: 100)' 
        },
        offset: { 
          type: 'number', 
          description: 'Number of files to skip (for pagination)' 
        }
      },
      required: ['search']
    };
  }

  public async execute(parameters: any, userConnection?: any): Promise<CallToolResult> {
    try {
      const auth = this.createAuthClient(userConnection);
      const drive = google.drive({ version: 'v3', auth });

      // Use search query verbatim from AI - no transformation
      if (!parameters.search || typeof parameters.search !== 'string') {
        throw new Error('Search query is required');
      }

      let query = parameters.search.trim();
      console.log('📁 Using search query verbatim:', query);

      // Handle limit and offset parameters
      const limit = Math.min(parameters.limit || 20, 100);
      const offset = parameters.offset || 0;
      const pageSize = Math.min(limit + offset, 1000);

      const driveParams = {
        q: query,
        pageSize: pageSize,
        fields: 'files(id,name,mimeType,size,createdTime,modifiedTime,owners)',
        orderBy: 'modifiedTime desc',
      };

      const response = await drive.files.list(driveParams);

      let files = response.data.files?.map(file => ({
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

      // Apply offset and limit to results
      if (offset > 0 || limit < files.length) {
        const originalCount = files.length;
        files = files.slice(offset, offset + limit);
        console.log(
          `📁 Applied offset ${offset} and limit ${limit}: ${originalCount} -> ${files.length} files`
        );
      }

      return this.createSuccessResult(files);

    } catch (error: any) {
      if (error.message === 'SCOPE_REQUIRED') {
        throw error;
      }
      return this.handleGoogleApiError(error);
    }
  }

}

// Export singleton instance
export const googleDriveListTool = new GoogleDriveListTool();