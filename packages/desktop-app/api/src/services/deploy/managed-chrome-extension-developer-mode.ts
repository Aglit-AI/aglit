/** Uses DOM attributes because Chrome's custom element properties are not exposed in every script world. */
export function enableManagedExtensionDeveloperMode(
  toggle: {
    getAttribute(name: string): string | null;
    hasAttribute(name: string): boolean;
    click(): void;
  } | null
): void {
  if (!toggle) throw new Error('Chrome Developer mode control is unavailable');
  if (toggle.getAttribute('aria-pressed') === 'true' || toggle.hasAttribute('checked')) return;
  if (toggle.getAttribute('aria-disabled') === 'true') {
    throw new Error('Chrome policy prevents enabling Developer mode');
  }
  toggle.click();
}
