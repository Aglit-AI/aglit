import { browserFileSelectResultLooksSuccessful } from './upload-submit-heuristics';

describe('custom_web_chatgpt upload heuristics', () => {
  it('accepts explicit DOM verification when the file input still exposes files', () => {
    expect(
      browserFileSelectResultLooksSuccessful({
        verify: {
          fileCount: 1,
          matchesExpected: false,
        },
      })
    ).toBe(true);
  });

  it('accepts a successful browser select_file result even if DOM verification disappears', () => {
    expect(
      browserFileSelectResultLooksSuccessful(
        {
          action: 'set_file',
          fileName: 'source-upload.jpg',
          filePath: '/tmp/source-upload.jpg',
        },
        'source-upload.jpg'
      )
    ).toBe(true);
  });

  it('rejects unrelated browser results when neither DOM nor tool metadata proves selection', () => {
    expect(
      browserFileSelectResultLooksSuccessful({
        action: 'navigate',
        verify: {
          fileCount: 0,
          matchesExpected: false,
        },
      })
    ).toBe(false);
  });
});
