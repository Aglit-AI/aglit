import { sanitizeToolResponseForStorage } from './sanitize-tool-response';

describe('sanitizeToolResponseForStorage', () => {
  it('removes inline image data while preserving path references', () => {
    const result = sanitizeToolResponseForStorage({
      content: [
        {
          type: 'image',
          data: 'data:image/png;base64,iVBORw0KGgo='.repeat(200),
          screenshotPath: '/tmp/screenshot.png',
          sessionAssetUri: 'aglit-session-asset://sessions/session-1/frame.png',
        },
      ],
      _meta: {
        result: {
          screenshotData: 'A'.repeat(4096),
          screenshotPath: '/tmp/meta-screenshot.png',
          nested: {
            imageData: 'B'.repeat(4096),
            localPath: '/tmp/nested.png',
          },
        },
      },
    }) as any;

    expect(result.content[0].data).toBeUndefined();
    expect(result.content[0].screenshotPath).toBe('/tmp/screenshot.png');
    expect(result.content[0].sessionAssetUri).toBe(
      'aglit-session-asset://sessions/session-1/frame.png'
    );
    expect(result._meta.result.screenshotData).toBeUndefined();
    expect(result._meta.result.screenshotPath).toBe('/tmp/meta-screenshot.png');
    expect(result._meta.result.nested.imageData).toBeUndefined();
    expect(result._meta.result.nested.localPath).toBe('/tmp/nested.png');
  });

  it('does not remove ordinary large text output', () => {
    const text = 'hello '.repeat(1000);
    const result = sanitizeToolResponseForStorage({
      content: [{ type: 'text', text }],
      _meta: { result: { output: text } },
    }) as any;

    expect(result.content[0].text).toBe(text);
    expect(result._meta.result.output).toBe(text);
  });
});
