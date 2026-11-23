/**
 * @aglit-ai/shared-ui
 *
 * Shared UI components for Aglit AI applications.
 * These components use Tailwind CSS for styling.
 */

// Agent preview components
export { AgentPreviewTabs, OverviewTab, ToolsTab, SecurityTab } from './components/agent-preview';

export type {
  AgentPreviewTabsProps,
  AgentPreviewTabType,
  DailyEvaluationAggregate,
  ScenarioManifest,
  OverviewTabProps,
  ToolsTabProps,
  SecurityTabProps,
} from './components/agent-preview';

// Security components (editable and preview modes)
export {
  BrowserSecurityCard,
  TerminalSecurityCard,
  DesktopAppSecurityCard,
  SecuritySectionCard,
  StringListEditor,
} from './components/security';

export {
  CompanyEmailLoginDialog,
  type CompanyEmailLoginDialogProps,
  type EmailLoginDialogRequestCodeResult,
  type EmailLoginDialogVerifyCodeResult,
} from './components/CompanyEmailLoginDialog';

export { OneTimeCodeField } from './components/OneTimeCodeField';
export {
  UnmanagedEmployeeSetup,
  type UnmanagedEmployeeSetupDraft,
  type UnmanagedEmployeeSetupProps,
  type UnmanagedEmployeeDeviceChoice,
  type UnmanagedProviderAccount,
} from './components/UnmanagedEmployeeSetup';
export {
  toUnmanagedEmployeeSetupPersistIntent,
  submitUnmanagedEmployeeSetupDraft,
  type UnmanagedEmployeeSetupPersistIntent,
} from './unmanagedEmployeeSetupCaller';

export type {
  BrowserSecurityCardProps,
  TerminalSecurityCardProps,
  DesktopAppSecurityCardProps,
  SecuritySectionCardProps,
  StringListEditorProps,
} from './components/security';

// Utility functions
export {
  isBuiltInTool,
  parseToolId,
  getDirectoryTooltip,
  getAppDisplay,
  BUILTIN_PREFIXES,
  TOOL_CATEGORY_COLORS,
  DIRECTORY_TOOLTIPS,
  APP_ID_DISPLAY,
  PROVIDER_NAMES,
  PLATFORM_NAMES,
  TOOLS_PER_PAGE,
} from './utils/tool-utils';

// XSS Sanitization utilities
export {
  escapeHtml,
  sanitizeUrl,
  sanitizeDisplayText,
  containsXssPatterns,
  safeText,
} from './utils/sanitize';

export { AuthenticationDialogHeader } from './components/AuthenticationDialogHeader';

export { StartupSplash } from './components/StartupSplash';
