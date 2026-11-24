#!/usr/bin/env node

console.error(
  [
    'verify-managed-desktop-streams.mjs is disabled.',
    'It used an isolated Playwright browser, which is not an approved Aglit E2E validation path.',
    'Use the existing logged-in Chrome/browser-extension session for web QA instead.',
  ].join('\n')
);
process.exit(2);
