/// <reference types="jest" />
import { shapeBrowserActionResponse } from './browser-response-shaper';

describe('browser form action response shaping', () => {
  it.each([
    ['press_key', { key: 'Tab' }],
    ['select_option', { selector: '#document-type', value: 'SITE' }],
  ])('retains %s action details and exact tab target', (action, details) => {
    const shaped = shapeBrowserActionResponse(action, {
      content: [{ type: 'text', text: 'Done' }],
      isError: false,
      _meta: { action, tabId: 123, ...details },
    });
    expect(shaped._meta).toMatchObject({ action, success: true, tabId: 123, ...details });
  });
});
