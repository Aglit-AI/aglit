import type { SyntheticEvent } from 'react';

/** Pointer-operated context controls should not dismiss an open typing keyboard.
 * Text fields still receive focus normally; keyboard/assistive activation is unchanged.
 */
export function preserveEditableFocus(event: SyntheticEvent): void {
  const active = document.activeElement;
  const target = event.target;
  if (!event.cancelable || !(active instanceof HTMLElement) || !(target instanceof Element))
    return;
  const editable = 'input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="url"], input[type="tel"], input[type="password"], textarea, [contenteditable="true"], [contenteditable=""]';
  if (active.matches(editable) && !target.closest('input, textarea, select, [contenteditable]') &&
      target.closest('button, summary, [role="option"]'))
    event.preventDefault();
}
