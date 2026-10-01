import { boundedPreviewPayload } from './compact-preview';

it('keeps a bounded message preview with a clickable link', () => {
  const preview = {
    previewMode: 'message',
    text: 'Read Values',
    fields: [{ name: 'url', type: 'link', label: 'Open Sheet', value: 'https://docs.google.com/spreadsheets/d/sheet-1/edit' }],
  };
  expect(boundedPreviewPayload(preview)).toEqual(preview);
});

it('rejects oversized and malformed inline previews', () => {
  expect(boundedPreviewPayload({ previewMode: 'message', text: 'x'.repeat(17_000) })).toBeUndefined();
  expect(boundedPreviewPayload(['file'])).toBeUndefined();
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  expect(boundedPreviewPayload(circular)).toBeUndefined();
});
