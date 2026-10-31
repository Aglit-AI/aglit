export type UnifiedSetupStepKey =
  | 'provider-selection'
  | 'desktop-permissions'
  | 'chrome-extension'
  | 'chrome-js-fallback'
  | 'smart-summons'
  | 'anywhere-access-mobile'
  | 'enterprise-extension';

export interface UnifiedSetupStepDefinition {
  key: UnifiedSetupStepKey;
  label: string;
  description: string;
  optional?: boolean;
}
