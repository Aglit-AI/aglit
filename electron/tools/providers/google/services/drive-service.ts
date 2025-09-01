import { google } from 'googleapis';

export class DriveService {
  async listFiles(auth: any, args: Record<string, any>): Promise<any> {
    try {
      const drive = google.drive({ version: 'v3', auth });
      
      const response = await drive.files.list({
        q: args.query || '',
        pageSize: args.maxResults || 10,
        fields: 'files(id,name,mimeType,size,createdTime,modifiedTime)',
        orderBy: 'modifiedTime desc'
      });

      return response.data.files?.map(file => ({
        id: file.id,
        name: file.name,
        mimeType: file.mimeType,
        size: file.size,
        createdTime: file.createdTime,
        modifiedTime: file.modifiedTime
      })) || [];
    } catch (error: any) {
      console.error('📁 Drive API error:', error);
      
      if (error.code === 400) {
        return {
          success: false,
          error: 'Invalid Drive list parameters.',
          details: error.message,
          fixTool: {
            type: 'restart_auth',
            message: 'Re-authenticate with Google',
            providerId: 'google'
          }
        };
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