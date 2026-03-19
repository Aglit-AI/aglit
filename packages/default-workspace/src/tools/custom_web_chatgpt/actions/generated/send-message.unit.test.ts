import { resolveCompletedAssistantText } from './send-message';

describe('custom_web_chatgpt send-message completed assistant text', () => {
  it('omits unsettled assistant text for completed media results', () => {
    expect(
      resolveCompletedAssistantText(
        {
          response: 'Still working on the final render...',
          responseSettled: false,
        },
        { requireSettled: true }
      )
    ).toBe('');
  });

  it('keeps settled assistant text for completed media results', () => {
    expect(
      resolveCompletedAssistantText(
        {
          response: 'Your image is ready.',
          responseSettled: true,
        },
        { requireSettled: true }
      )
    ).toBe('Your image is ready.');
  });

  it('keeps non-media assistant text without the extra settle gate', () => {
    expect(
      resolveCompletedAssistantText({
        response: 'Here is the final answer.',
        responseSettled: false,
      })
    ).toBe('Here is the final answer.');
  });
});
