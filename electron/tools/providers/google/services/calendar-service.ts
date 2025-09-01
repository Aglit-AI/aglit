import { google } from 'googleapis';

export class CalendarService {
  async listEvents(auth: any, args: Record<string, any>): Promise<any> {
    try {
      const calendar = google.calendar({ version: 'v3', auth });
      
      console.log('📅 Calendar API request params:', {
        calendarId: args.calendarId || 'primary',
        timeMin: args.timeMin || new Date().toISOString(),
        timeMax: args.timeMax || new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        maxResults: args.maxResults || 10
      });
      
      const response = await calendar.events.list({
        calendarId: args.calendarId || 'primary',
        timeMin: args.timeMin || new Date().toISOString(),
        timeMax: args.timeMax || new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        maxResults: args.maxResults || 10,
        singleEvents: true,
        orderBy: 'startTime'
      });

      console.log('📅 Calendar API response:', response.data);

      return response.data.items?.map(event => ({
        id: event.id,
        summary: event.summary,
        start: event.start?.dateTime || event.start?.date,
        end: event.end?.dateTime || event.end?.date,
        location: event.location,
        description: event.description
      })) || [];
    } catch (error: any) {
      console.error('📅 Calendar API error:', error);
      
      // Provide more specific error information
      if (error.code === 400) {
        return {
          success: false,
          error: 'Invalid request parameters. Check calendar ID and time range.',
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
          error: 'Authentication failed. Please re-authenticate with Google Calendar.',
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