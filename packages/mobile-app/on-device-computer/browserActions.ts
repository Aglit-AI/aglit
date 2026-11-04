/** Actions whose result should include fresh pixels from the owned browser window.
 * Inventory/capability queries do not change or inspect page content.
 */
export function previewsMobileBrowser(action: string): boolean {
  return action.startsWith('browser_') && !['browser_tabs_list', 'browser_capabilities'].includes(action);
}
