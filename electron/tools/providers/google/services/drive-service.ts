import { google } from 'googleapis';

export class DriveService {
  async listFiles(auth: any, args: Record<string, any>): Promise<any> {
    try {
      console.log('📁 Drive API call with args:', JSON.stringify(args, null, 2));
      
      const drive = google.drive({ version: 'v3', auth });
      
      // Build query parameters - use simple approach to avoid API issues
      let query = '';
      
      // Process query - fix invalid owner syntax
      const originalQuery = args.query && typeof args.query === 'string' ? args.query.trim() : '';
      if (originalQuery) {
        console.log('📁 Original query:', originalQuery);
        
        // Fix common invalid patterns
        let processedQuery = originalQuery;
        
        // Handle owner searches
        if (/owners?\s+(contains|has)|in\s+owners?/i.test(processedQuery)) {
          console.log('📁 Detected owner search in query:', processedQuery);
          const searchTermMatch = processedQuery.match(/'([^']+)'/);
          if (searchTermMatch) {
            const searchTerm = searchTermMatch[1];
            console.log('📁 Extracted search term:', searchTerm);
            
            // Check if it looks like an email address
            if (searchTerm.includes('@')) {
              console.log('📁 Email detected, using exact owner search');
              processedQuery = `'${searchTerm}' in owners`;
            } else {
              console.log('📁 Name detected, using broader search with client-side filtering');
              // Use a broader search that will catch more files, then filter by owner client-side
              processedQuery = `fullText contains '${searchTerm}' or name contains '${searchTerm}'`;
            }
            console.log('📁 Final processed query:', processedQuery);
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
      
      // When searching for a person, increase results to get more potential matches
      const isPersonSearch = originalQuery && /owners?\s+(contains|has)|in\s+owners?|fullText contains.*or name contains/i.test(originalQuery);
      const searchSize = isPersonSearch ? Math.min(args.maxResults || 100, 1000) : Math.min(args.maxResults || 50, 1000);
      
      const driveParams = {
        q: query,
        pageSize: searchSize,
        fields: 'files(id,name,mimeType,size,createdTime,modifiedTime,owners)',
        orderBy: 'modifiedTime desc'
      };
      
      console.log('📁 Drive API params being sent:', JSON.stringify(driveParams, null, 2));
      
      const response = await drive.files.list(driveParams);

      let files = response.data.files?.map(file => ({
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

      // If this was a person search, prioritize files owned by people matching the search term
      if (isPersonSearch && originalQuery) {
        const nameMatch = originalQuery.match(/'([^']+)'/);
        if (nameMatch) {
          const searchTerm = nameMatch[1].toLowerCase();
          console.log('📁 Filtering and prioritizing results for person:', searchTerm);
          
          // Separate files into those owned by matching people and others
          const ownedByPerson: typeof files = [];
          const otherFiles: typeof files = [];
          
          files.forEach(file => {
            const matchingOwners = file.owners?.filter(owner => 
              owner.displayName?.toLowerCase().includes(searchTerm) ||
              owner.emailAddress?.toLowerCase().includes(searchTerm)
            );
            const isOwnedByMatchingPerson = matchingOwners && matchingOwners.length > 0;
            
            if (isOwnedByMatchingPerson) {
              console.log(`📁 File "${file.name}" owned by matching person:`, matchingOwners.map(o => `${o.displayName} (${o.emailAddress})`));
              ownedByPerson.push(file);
            } else {
              console.log(`📁 File "${file.name}" owners:`, file.owners?.map(o => `${o.displayName} (${o.emailAddress})`) || 'No owners');
              otherFiles.push(file);
            }
          });
          
          // Return files owned by matching person first, then others
          files = [...ownedByPerson, ...otherFiles];
          console.log(`📁 Found ${ownedByPerson.length} files owned by '${searchTerm}', ${otherFiles.length} other files`);
        }
      }

      return files;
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