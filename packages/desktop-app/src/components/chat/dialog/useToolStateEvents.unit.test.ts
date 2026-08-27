/** @jest-environment jsdom */

import { dismissLiveToolPreviewForTerminalSystemAction } from './terminalToolPreview';

describe('terminal system tool live preview cleanup', () => {
  it.each(['respond_to_user', 'reply_to_user', 'request_clarification'])(
    'collapses the selected live tool preview for %s',
    action => {
      const listener = jest.fn();
      window.addEventListener('aglit-session-event-session-1', listener);

      expect(dismissLiveToolPreviewForTerminalSystemAction('session-1', 'p1_system', action)).toBe(
        true
      );
      expect(listener).toHaveBeenCalledTimes(1);
      expect((listener.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({
        type: 'live_stream_collapse',
        source: 'terminal_system_action',
        action,
      });

      window.removeEventListener('aglit-session-event-session-1', listener);
    }
  );

  it('keeps previews mounted for non-terminal tools', () => {
    const listener = jest.fn();
    window.addEventListener('aglit-session-event-session-1', listener);

    expect(dismissLiveToolPreviewForTerminalSystemAction('session-1', 'p1_file', 'read')).toBe(
      false
    );
    expect(listener).not.toHaveBeenCalled();

    window.removeEventListener('aglit-session-event-session-1', listener);
  });
});
