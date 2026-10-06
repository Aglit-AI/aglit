import type { LiveStream } from '@aglit-ai/types';

jest.mock('../tool-previews/preview-focus', () => ({
  focusLiveStreamPreviewTarget: jest.fn(),
}));

import { focusLiveStreamPreviewTarget } from '../tool-previews/preview-focus';
import { openStreamAuditTarget } from './streamAuditNavigation';

const focus = jest.mocked(focusLiveStreamPreviewTarget);

describe('stream audit thumbnail navigation', () => {
  const context = () => ({
    agentId: 'mike-agent',
    sessionId: 'task-2568',
    deviceId: 'mike-device',
    workspaceId: 'workspace',
    onOpening: jest.fn(),
    onFocused: jest.fn(),
    onOpenFrames: jest.fn(),
    onOpenHistory: jest.fn(),
    onError: jest.fn(),
  });
  beforeEach(() => focus.mockReset());

  it.each(['running', 'ended', 'error'] as const)(
    'focuses a legacy Chrome app tile with %s capture status in its employee and chat scope',
    async status => {
      const props = context();
      const stream = {
        status,
        type: 'app',
        appId: 'com.google.Chrome',
        tabId: '694815873',
        windowId: '694815649',
      } as LiveStream;
      focus.mockResolvedValue(true);
      await openStreamAuditTarget({ ...props, stream });
      expect(focus).toHaveBeenCalledWith({
        stream,
        agentId: props.agentId,
        sessionId: props.sessionId,
        deviceId: props.deviceId,
        workspaceId: props.workspaceId,
      });
      expect(props.onFocused).toHaveBeenCalledTimes(1);
      expect(props.onOpening).toHaveBeenCalledTimes(1);
      expect(props.onOpenFrames).not.toHaveBeenCalled();
      expect(props.onOpenHistory).not.toHaveBeenCalled();
    }
  );

  it.each(['terminal', 'file', 'desktop'])('keeps %s evidence in history', async type => {
    const props = context();
    await openStreamAuditTarget({ ...props, stream: { type, windowId: '123' } as LiveStream });
    expect(focus).not.toHaveBeenCalled();
    expect(props.onOpenHistory).toHaveBeenCalledTimes(1);
  });

  it('opens evidence for a target that can no longer be resolved', async () => {
    const props = context();
    focus.mockResolvedValue(false);
    await openStreamAuditTarget({ ...props, stream: { type: 'browser' } as LiveStream });
    expect(props.onOpenFrames).toHaveBeenCalledTimes(1);
    expect(props.onFocused).not.toHaveBeenCalled();
  });

  it('shows a focus rejection without closing the dialog or reporting success', async () => {
    const props = context();
    focus.mockRejectedValue(new Error('Connection failed'));
    await openStreamAuditTarget({ ...props, stream: { type: 'browser' } as LiveStream });
    expect(props.onError).toHaveBeenCalledWith('Connection failed');
    expect(props.onOpenFrames).toHaveBeenCalledTimes(1);
    expect(props.onFocused).not.toHaveBeenCalled();
    expect(props.onOpenHistory).not.toHaveBeenCalled();
  });

  it.each([
    'No persisted ownership for the requested browser tab in this session; refusing target adoption',
    'Persisted browser target is no longer present; refusing replacement tab',
    'Tab no longer exists',
    'That tab is no longer available to this chat. Select View all actions to see its saved activity.',
  ])(
    'keeps saved frames for unavailable targets without adopting or retrying them: %s',
    async message => {
      const props = context();
      focus.mockRejectedValue(new Error(message));
      await openStreamAuditTarget({ ...props, stream: { type: 'browser' } as LiveStream });
      expect(props.onOpenFrames).toHaveBeenCalledTimes(1);
      expect(props.onError).not.toHaveBeenCalled();
      expect(focus).toHaveBeenCalledTimes(1);
      expect(props.onFocused).not.toHaveBeenCalled();
      expect(props.onOpenHistory).not.toHaveBeenCalled();
    }
  );

  it('prepares the live view during slow activation without opening historical frames', async () => {
    const props = context();
    let resolveFocus!: (focused: boolean) => void;
    focus.mockReturnValue(
      new Promise(resolve => {
        resolveFocus = resolve;
      })
    );
    const pending = openStreamAuditTarget({ ...props, stream: { type: 'browser' } as LiveStream });
    expect(props.onOpening).toHaveBeenCalledTimes(1);
    expect(props.onOpenFrames).not.toHaveBeenCalled();
    expect(props.onFocused).not.toHaveBeenCalled();
    resolveFocus(true);
    await pending;
    expect(props.onFocused).toHaveBeenCalledTimes(1);
    expect(props.onOpenFrames).not.toHaveBeenCalled();
    expect(props.onOpenHistory).not.toHaveBeenCalled();
  });

  it('opens saved frames only after slow activation confirms the target is unavailable', async () => {
    const props = context();
    let resolveFocus!: (focused: boolean) => void;
    focus.mockReturnValue(
      new Promise(resolve => {
        resolveFocus = resolve;
      })
    );
    const pending = openStreamAuditTarget({ ...props, stream: { type: 'browser' } as LiveStream });
    expect(props.onOpening).toHaveBeenCalledTimes(1);
    expect(props.onOpenFrames).not.toHaveBeenCalled();
    resolveFocus(false);
    await pending;
    expect(props.onOpenFrames).toHaveBeenCalledTimes(1);
    expect(props.onFocused).not.toHaveBeenCalled();
  });
});
