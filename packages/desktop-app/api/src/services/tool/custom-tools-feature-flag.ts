export const CUSTOM_TOOLS_DISABLED_MESSAGE =
  'Custom tools are temporarily disabled. Set AGLIT_ENABLE_CUSTOM_TOOLS to anything other than 0 to re-enable them.';

export const CUSTOM_TOOLS_DISABLED_PROMPT_SECTION = `## Custom Tools Disabled
Custom tools are temporarily disabled. Do not use p1_custom, custom_* tools, or recommended custom-tool flows. Use first-party p1_* tools, provider-native tools, direct APIs, browser, desktop, terminal, or file tools instead.`;

export const areCustomToolsEnabled = (): boolean =>
  process.env.AGLIT_ENABLE_CUSTOM_TOOLS !== '0';

export const isCustomToolIdentifier = (value: unknown): boolean => {
  if (typeof value !== 'string') {
    return false;
  }
  return value === 'p1_custom' || value.startsWith('custom_');
};
