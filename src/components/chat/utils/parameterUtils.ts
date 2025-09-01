/**
 * Utility functions for handling action parameters
 */

/**
 * Convert technical parameter names to human-readable ones
 */
export function getHumanReadableParameterName(key: string): string {
  const keyMap: Record<string, string> = {
    'query': 'Search',
    'pageSize': 'Max Results',
    'maxResults': 'Max Results',
    'calendarId': 'Calendar',
    'timeMin': 'Start Time',
    'timeMax': 'End Time',
    'folderId': 'Folder',
    'to': 'To',
    'cc': 'CC',
    'bcc': 'BCC',
    'subject': 'Subject',
    'body': 'Message',
    'userId': 'User',
    'messageId': 'Message ID',
    'threadId': 'Thread ID'
  };
  return keyMap[key] || key.charAt(0).toUpperCase() + key.slice(1);
}

/**
 * Format parameter value for display
 */
export function formatParameterValue(value: any): string {
  return typeof value === 'string' && value.length > 50 
    ? value.substring(0, 50) + '...'
    : String(value);
}