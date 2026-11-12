/// <reference types="jest" />
import { toolResultImage } from './toolResultImage';

const screenshot = { type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' };
it('renders an original MCP image alongside textual output', () => {
  expect(toolResultImage({ content: [{ type: 'text', text: 'Inspection' }, screenshot] }))
    .toBe('data:image/png;base64,aW1hZ2U=');
});
it('does not choose between multiple screenshots or invent one for an inventory', () => {
  expect(toolResultImage({ content: [screenshot, screenshot] })).toBeUndefined();
  expect(toolResultImage({ apps: [{ title: 'App' }] })).toBeUndefined();
});
it('rejects unsupported or malformed image payloads', () => {
  expect(toolResultImage({ content: [{ ...screenshot, mimeType: 'text/html' }] })).toBeUndefined();
  expect(toolResultImage({ content: [{ ...screenshot, data: '<script>' }] })).toBeUndefined();
});
