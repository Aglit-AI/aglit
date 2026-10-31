/**
 * Terminal Module - Core terminal functionality
 *
 * This module exports all terminal-related services and types.
 * External code should import from this index rather than individual files.
 */

// Main service (primary public API)
export {
  TerminalService,
  TerminalSession,
  TerminalSecurityOptions,
  CommandHistoryEntry,
} from './terminal-automation-service';

// Support services
export { TerminalSecurityService } from './terminal-security-service';
export { TerminalBacklogService } from './terminal-backlog-service';
