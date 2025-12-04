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

// Provider interfaces and types
export {
  ITerminalProvider,
  IExternalTerminalProvider,
  TerminalProviderCapabilities,
  TerminalSessionInfo,
  TerminalCreateOptions,
  TerminalTypeResult,
  TerminalTypeOptions,
  TerminalReadResult,
  TerminalReadOptions,
  TerminalScreenshotResult,
  TerminalScreenshotOptions,
  ExternalTerminalWindow,
  ExternalTerminalApp,
  getTerminalBundleId,
  getTerminalAppName,
  detectTerminalApp,
} from './terminal-provider-interface';

// Provider implementations (internal use - prefer TerminalService for external access)
export { DesktopAutomationTerminalProvider } from './desktop-automation-terminal-provider';
/** @deprecated Use DesktopAutomationTerminalProvider instead */
export { DesktopAutomationTerminalProvider as JXATerminalProvider } from './desktop-automation-terminal-provider';
/** @deprecated Use DesktopAutomationTerminalProvider instead */
export { DesktopAutomationTerminalProvider as OSATerminalProvider } from './desktop-automation-terminal-provider';
export { PtyTerminalProvider } from './pty-terminal-provider';

// Support services
export { TerminalSecurityService } from './terminal-security-service';
export { TerminalBacklogService } from './terminal-backlog-service';
