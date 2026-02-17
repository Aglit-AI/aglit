import { resolveDownloadStreamId } from './download-stream';

describe('resolveDownloadStreamId', () => {
  it('prefers downloadStreamId over browser streamId', () => {
    expect(
      resolveDownloadStreamId({
        streamId: 'browser-tab:644920647',
        downloadStreamId: 'download-chatgpt-edit_png-fej91i',
      })
    ).toBe('download-chatgpt-edit_png-fej91i');
  });

  it('rejects browser-tab stream ids when no download stream exists', () => {
    expect(
      resolveDownloadStreamId({
        streamId: 'browser-tab:644920647',
      })
    ).toBe('');
  });

  it('parses stream id from tool text output', () => {
    expect(
      resolveDownloadStreamId({
        content: [
          {
            type: 'text',
            text: '✅ Download started. Stream ID: download-chatgpt-edit_png-fej91i',
          },
        ],
      })
    ).toBe('download-chatgpt-edit_png-fej91i');
  });
});
