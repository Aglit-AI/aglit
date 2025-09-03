/**
 * Standard tool result interface that all tool implementations should follow
 */
export interface StandardToolResult<T = any> {
  /** Number of results returned */
  count: number;
  /** The actual results data */
  results: T[];
  /** Original query/search term */
  query: string;
  /** Error message if something went wrong */
  error?: string;
  /** Flag indicating if re-authentication is needed */
  needsAuth?: boolean;
  /** Additional metadata */
  message?: string;
  /** Search methods used (for debugging) */
  searchMethods?: string[];
}

/**
 * Contact search specific result
 */
export interface Contact {
  name: string;
  emails: string[];
  phones: string[];
  organization: string;
  source: string;
  title?: string;
  department?: string;
  photoUrl?: string;
  relevanceReason?: string;
  frecencyScore?: number;
  frequency?: number;
  lastSeen?: string;
}

export type ContactSearchResult = StandardToolResult<Contact>;

/**
 * Type guard to check if a result has an error
 */
export function hasError(result: any): result is StandardToolResult & { error: string } {
  return result && typeof result === 'object' && typeof result.error === 'string';
}

/**
 * Type guard to check if a result needs authentication
 */
export function needsAuth(result: any): result is StandardToolResult & { needsAuth: true } {
  return result && typeof result === 'object' && result.needsAuth === true;
}

/**
 * Type guard to check if a result is an integration error
 */
export function isIntegrationError(result: any): boolean {
  return hasError(result) || needsAuth(result);
}

/**
 * Type guard for successful results with data
 */
export function hasResults<T>(
  result: StandardToolResult<T>
): result is StandardToolResult<T> & { results: T[]; count: number } {
  return result && Array.isArray(result.results) && result.results.length > 0;
}
