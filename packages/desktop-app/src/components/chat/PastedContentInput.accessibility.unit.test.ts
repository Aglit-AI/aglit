/** @jest-environment jsdom */

import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';

import { expect, it, jest } from '@jest/globals';

import { PastedContentInput } from './PastedContentInput';

it('exposes an accessible label for mobile WebView input targeting', () => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);

  flushSync(() => {
    root.render(
      createElement(PastedContentInput, {
        value: '',
        onChange: jest.fn(),
        ariaLabel: 'Message composer',
      })
    );
  });

  expect(host.querySelector('.pasted-content-input')?.getAttribute('aria-label')).toBe(
    'Message composer'
  );

  root.unmount();
  host.remove();
});