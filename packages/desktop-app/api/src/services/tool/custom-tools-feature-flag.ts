export const CUSTOM_TOOLS_DISABLED_MESSAGE =
  'Custom tools have been retired. Use first-party tools or supported provider-native capabilities.';

export const CUSTOM_TOOLS_DISABLED_PROMPT_SECTION = `## Custom Tools Disabled
Custom tools have been retired. Do not use p1_custom, custom_* tools, or recommended custom-tool flows. Use first-party p1_* tools, provider-native tools, direct APIs, browser, desktop, terminal, or file tools instead.`;

export const areCustomToolsEnabled = (): boolean => false;

export const isCustomToolIdentifier = (value: unknown): boolean => {
  if (typeof value !== 'string') {
    return false;
  }
  return value === 'p1_custom' || value.startsWith('custom_');
};
