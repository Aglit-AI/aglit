import type { TypedToolId } from '@aglit-ai/types';

import { shouldUseRemoteRuntimeForToolExecution } from './useToolsAPITransport';

describe('shouldUseRemoteRuntimeForToolExecution', () => {
  it('uses remote runtime for p1_task run even when Electron IPC is present', () => {
    expect(
      shouldUseRemoteRuntimeForToolExecution({
        toolName: 'p1_task' as TypedToolId,
        args: { action: 'run', taskId: 'task-1' },
        isRemoteChatMode: false,
        remoteRuntimeEnabled: true,
        remoteDeviceId: 'device-1',
        hasElectronInvoke: true,
      })
    ).toBe(true);
  });

  it('keeps ordinary local desktop tools on Electron IPC when remote runtime is absent', () => {
    expect(
      shouldUseRemoteRuntimeForToolExecution({
        toolName: 'p1_desktop' as TypedToolId,
        args: { action: 'view' },
        isRemoteChatMode: false,
        remoteRuntimeEnabled: false,
        remoteDeviceId: null,
        hasElectronInvoke: true,
      })
    ).toBe(false);
  });
});
