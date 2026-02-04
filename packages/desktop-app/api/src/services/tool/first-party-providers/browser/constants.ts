/**
 * Shared constants for browser automation tools
 *
 * This file ensures all browser tools use the same element selectors
 * to maintain consistent indexing across get-page-elements, click-element,
 * scroll-actions, and input-text tools.
 */

export const INTERACTIVE_ELEMENT_SELECTORS = [
  'button',
  'a[href]',
  'input',
  'select',
  'textarea',
  'form',
  '[onclick]',
  '[role="button"]',
  '[role="link"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[tabindex]:not([tabindex="-1"])',
  'summary', // details/summary elements
  '[contenteditable="true"]',
];

export const INPUT_ELEMENT_SELECTORS = [
  'input[type="text"]',
  'input[type="email"]',
  'input[type="password"]',
  'input[type="search"]',
  'input[type="url"]',
  'input[type="tel"]',
  'input[type="number"]',
  'input:not([type])', // inputs with no type default to text
  'textarea',
  '[contenteditable="true"]',
  '[role="textbox"]',
];
