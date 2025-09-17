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
    'ownerName': 'Owner Name',
    'owner_name': 'Owner Name',
    'exactOwnerMatch': 'Exact Owner Match',
    'exact_owner_match': 'Exact Owner Match',
    'to': 'To',
    'cc': 'CC',
    'bcc': 'BCC',
    'subject': 'Subject',
    'body': 'Message',
    'userId': 'User',
    'messageId': 'Message ID',
    'threadId': 'Thread ID',
    'search': 'Search'
  };
  
  // If we have a specific mapping, use it
  if (keyMap[key]) {
    return keyMap[key];
  }
  
  // Convert camelCase and snake_case to Title Case
  return key
    // First handle snake_case: replace underscores with spaces
    .replace(/_/g, ' ')
    // Then handle camelCase: add space before capital letters
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    // Capitalize first letter of each word
    .split(' ')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
}

/**
 * Format parameter value for display
 */
export function formatParameterValue(value: any): string {
  let stringValue = String(value);
  
  // Handle escaped newlines in string values
  if (typeof value === 'string') {
    stringValue = value.replace(/\\n/g, '\n');
  }
  
  // Truncate long values but preserve the newline handling
  if (stringValue.length > 50) {
    return stringValue.substring(0, 50) + '...';
  }
  
  return stringValue;
}