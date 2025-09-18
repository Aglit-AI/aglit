"use strict";
/**
 * Shared constants for browser automation tools
 *
 * This file ensures all browser tools use the same element selectors
 * to maintain consistent indexing across get-page-elements, click-element,
 * scroll-actions, and input-text tools.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.INPUT_ELEMENT_SELECTORS = exports.INTERACTIVE_ELEMENT_SELECTORS = void 0;
exports.INTERACTIVE_ELEMENT_SELECTORS = [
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
    '[contenteditable="true"]'
];
exports.INPUT_ELEMENT_SELECTORS = [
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
