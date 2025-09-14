/**
 * Shared constants for browser automation tools with confidence-based classification
 *
 * This file ensures all browser tools use the same element selectors organized by
 * confidence levels to maintain consistent indexing and improve accuracy.
 */

// High confidence: Semantic interactive elements (90-100% confidence)
export const HIGH_CONFIDENCE_SELECTORS = [
  'button',
  'a[href]',
  'input[type="button"]',
  'input[type="submit"]',
  'input[type="reset"]',
  'select',
  'summary', // details/summary elements
];

// Medium confidence: ARIA roles and form elements (70-89% confidence)
export const MEDIUM_CONFIDENCE_SELECTORS = [
  '[role="button"]',
  '[role="link"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="checkbox"]',
  '[role="radio"]',
  'input[type="checkbox"]',
  'input[type="radio"]',
  'input[type="file"]',
  'textarea',
  '[contenteditable="true"]',
];

// Low confidence: Event-driven elements requiring additional validation (50-69% confidence)
export const LOW_CONFIDENCE_SELECTORS = [
  '[onclick]',
  '[tabindex]:not([tabindex="-1"])',
  'form', // Forms themselves are often containers
  'input:not([type])', // Default text inputs
  'input[type="text"]',
  'input[type="email"]',
  'input[type="password"]',
  'input[type="search"]',
  'input[type="url"]',
  'input[type="tel"]',
  'input[type="number"]',
];

// Combined selector for backward compatibility
export const INTERACTIVE_ELEMENT_SELECTORS = [
  ...HIGH_CONFIDENCE_SELECTORS,
  ...MEDIUM_CONFIDENCE_SELECTORS,
  ...LOW_CONFIDENCE_SELECTORS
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
  '[role="textbox"]'
];