import type { TypedToolId } from '@aglit-ai/types';

export const shouldUseRemoteRuntimeForToolExecution = (input: {
  toolName: TypedToolId;
  args?: Record<string, unknown>;
  isRemoteChatMode: boolean;
  remoteRuntimeEnabled: boolean;
  remoteDeviceId?: string | null;
  hasElectronInvoke: boolean;
  isHostedBrowserApp: boolean;
}): boolean => {
  const action =
    typeof input.args?.action === 'string' ? input.args.action.trim().toLowerCase() : '';
  const hasRemoteDeviceId =
    typeof input.remoteDeviceId === 'string' && input.remoteDeviceId.trim().length > 0;
  const hasRemoteRuntime = input.remoteRuntimeEnabled || hasRemoteDeviceId;
  const isRemoteTaskReadOrRun =
    input.toolName === 'p1_task' &&
    (action === 'run' || action === 'get' || action === 'get_run') &&
    hasRemoteRuntime;

  return (
    input.isRemoteChatMode ||
    input.isHostedBrowserApp ||
    isRemoteTaskReadOrRun ||
    (!input.hasElectronInvoke && hasRemoteRuntime)
  );
};
