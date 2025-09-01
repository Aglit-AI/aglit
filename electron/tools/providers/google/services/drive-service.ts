import { google } from 'googleapis';

export class DriveService {
  async listFiles(auth: any, args: Record<string, any>): Promise<any> {
    try {
      console.log('📁 Drive API call with args:', JSON.stringify(args, null, 2));
      
      const drive = google.drive({ version: 'v3', auth });
      
      // Build query parameters - use simple approach to avoid API issues
      let query = '';
      
      // Process query - fix invalid owner syntax
      if (args.query && typeof args.query === 'string') {
        const originalQuery = args.query.trim();
        console.log('📁 Original query:', originalQuery);
        
        // Fix common invalid patterns
        let processedQuery = originalQuery;
        
        // Fix "owners contains 'name'" or "'name' in owners" patterns
        if (/owners\s+contains|in\s+owners/i.test(processedQuery)) {
          console.log('📁 Detected invalid owner syntax, converting to supported format');
          const nameMatch = processedQuery.match(/'([^']+)'/);
          if (nameMatch) {
            const searchTerm = nameMatch[1];
            processedQuery = `fullText contains '${searchTerm}' or name contains '${searchTerm}'`;
            console.log('📁 Converted to:', processedQuery);
          }
        }
        
        // Check for other problematic patterns
        const riskyPatterns = [
          /sharedWith\s*=/i,
          /ownerEmail\s*=/i
        ];
        
        const hasRiskyParams = riskyPatterns.some(pattern => pattern.test(processedQuery));
        
        if (hasRiskyParams) {
          console.log('📁 Query contains potentially unreliable parameters, using simplified version');
          const searchTermMatch = processedQuery.match(/'([^']+)'/);
          if (searchTermMatch) {
            const searchTerm = searchTermMatch[1];
            processedQuery = `fullText contains '${searchTerm}' or name contains '${searchTerm}'`;
          }
        }
        
        query = processedQuery;
      }
      
      // Add folder constraint if folderId is provided
      if (args.folderId && args.folderId !== 'root') {
        const folderQuery = `'${args.folderId}' in parents`;
        query = query ? `${query} and ${folderQuery}` : folderQuery;
      }
      
      const driveParams = {
        q: query,
        pageSize: Math.min(args.maxResults || 50, 1000), // Cap at 1000 per Google API limits
        fields: 'files(id,name,mimeType,size,createdTime,modifiedTime,owners)',
        orderBy: 'modifiedTime desc'
      };
      
      console.log('📁 Drive API params being sent:', JSON.stringify(driveParams, null, 2));
      
      const response = await drive.files.list(driveParams);

      return response.data.files?.map(file => ({
        id: file.id,
        name: file.name,
        mimeType: file.mimeType,
        size: file.size,
        createdTime: file.createdTime,
        modifiedTime: file.modifiedTime,
        owners: file.owners?.map(owner => ({
          displayName: owner.displayName,
          emailAddress: owner.emailAddress
        }))
      })) || [];
    } catch (error: any) {
      console.error('📁 Drive API error details:', {
        code: error.code,
        message: error.message,
        errors: error.errors,
        fullError: error
      });
      
      if (error.code === 400) {
        // Check if it's a parameter validation issue
        const isParamError = error.message?.includes('Invalid value') || error.message?.includes('pageSize');
        
        if (isParamError) {
          return {
            success: false,
            error: 'Invalid parameters provided to Drive API.',
            details: `${error.message} - Detailed error: ${JSON.stringify(error.errors || [], null, 2)}`,
            fixTool: null // No fix action for parameter errors
          };
        } else {
          return {
            success: false,
            error: 'Drive API request failed.',
            details: `${error.message} - Full error details: ${JSON.stringify(error, null, 2)}`,
            fixTool: {
              type: 'restart_auth',
              message: 'Re-authenticate with Google',
              providerId: 'google'
            }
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
            providerId: 'google'
          }
        };
      }
      
      throw error;
    }
  }
}