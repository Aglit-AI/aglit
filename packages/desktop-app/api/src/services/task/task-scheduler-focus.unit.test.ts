import { resolveTaskChatFocusRequest } from './task-chat-focus-policy';

describe('resolveTaskChatFocusRequest', () => {
  it('suppresses an explicit task chat focus request and attributes it to tool arguments', () => {
    expect(
      resolveTaskChatFocusRequest({
        toolFocus: true,
        requestedWindowedChatFocus: true,
      })
    ).toEqual({
      focus: false,
      requestedBy: 'tool_arguments',
    });
  });

  it('suppresses legacy openWindowedChat metadata and attributes it to task metadata', () => {
    expect(
      resolveTaskChatFocusRequest({
        toolFocus: undefined,
        requestedWindowedChatFocus: true,
      })
    ).toEqual({
      focus: false,
      requestedBy: 'task_execution_metadata',
    });
  });

  it('keeps background task chat dispatch backgrounded without emitting attribution', () => {
    expect(
      resolveTaskChatFocusRequest({
        toolFocus: false,
        requestedWindowedChatFocus: false,
      })
    ).toEqual({
      focus: false,
      requestedBy: null,
    });
  });
});
