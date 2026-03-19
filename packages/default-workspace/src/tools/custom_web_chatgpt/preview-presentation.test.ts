import { getPreviewPresentation } from './preview-presentation.js';

describe('custom_web_chatgpt preview presentation', () => {
  it('renders message + image attachments for send_message with imageFilePaths', () => {
    const presentation = getPreviewPresentation({
      action: 'send_message',
      prompt: 'Generate a wallpaper from this image.',
      imageFilePaths: ['/tmp/source-photo.jpeg'],
    });

    expect(Array.isArray(presentation)).toBe(true);
    const messageField = presentation.find(field => field.name === 'message');
    expect(messageField).toBeTruthy();
    expect(messageField?.value).toBe('Generate a wallpaper from this image.');

    const attachmentField = presentation.find(field => field.name === 'attachments');
    expect(attachmentField).toBeTruthy();
    expect(attachmentField?.type).toBe('asset');
    expect(attachmentField?.assetKind).toBe('image');
    expect(attachmentField?.value).toEqual(['/tmp/source-photo.jpeg']);
  });
});
