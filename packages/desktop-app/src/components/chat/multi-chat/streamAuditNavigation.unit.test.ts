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
    onFocused: jest.fn(),
    onOpenHistory: jest.fn(),
    onError: jest.fn(),
  });
  beforeEach(() => focus.mockReset());

  it('focuses a legacy Chrome app tile in its employee and chat scope', async () => {
    const props = context();
    const stream = {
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
    expect(props.onOpenHistory).not.toHaveBeenCalled();
  });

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
    expect(props.onOpenHistory).toHaveBeenCalledTimes(1);
    expect(props.onFocused).not.toHaveBeenCalled();
  });

  it('shows a focus rejection without closing the dialog or reporting success', async () => {
    const props = context();
    focus.mockRejectedValue(new Error('Tab no longer exists'));
    await openStreamAuditTarget({ ...props, stream: { type: 'browser' } as LiveStream });
    expect(props.onError).toHaveBeenCalledWith('Tab no longer exists');
    expect(props.onFocused).not.toHaveBeenCalled();
    expect(props.onOpenHistory).not.toHaveBeenCalled();
  });
});
