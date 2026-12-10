import { buildPresentationToolReason } from '../../tool/tool-reason';
import { createHash } from 'crypto';
import { execFile } from 'child_process';
import { bindOpenAutomationTarget, type OpenAutomationNativeCall } from '../../core/open-automation-evidence';
import { openAutomationInventoryPreview } from '../../core/open-automation-inventory-preview';
import { openAutomationErrorPreview } from '../../core/open-automation-error-preview';
import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import {resolveNativeWindowsApp} from '../../core/window/windows-native-app';
import { container } from 'tsyringe';
import * as path from 'path';
import { getDefaultAppName, type CallToolResult } from '@aglit-ai/types';
import { PathManager } from '../../../utils/path-manager';
import { LiveStreamControllerService } from '../../live-stream/live-stream-controller-service';
import { resolveUniqueNativeAppWindow } from '../../core/desktop/codex-cua-service';
import { CodexNativeControlService } from '../codex-native-control-service';
import type { AdapterInvocationContext } from '@aglit-ai/runtime-api/provider/contracts';

let service: CodexNativeControlService | undefined;
const taskLabels = new Map<string, Promise<string | undefined>>();

async function resolveTaskLabel(employeeId: string, sessionId: string): Promise<string | undefined> {
  const key = `${employeeId}/${sessionId}`;
  if (!taskLabels.has(key)) {
    if (taskLabels.size >= 128) taskLabels.delete(taskLabels.keys().next().value!);
    taskLabels.set(key, (async () => {
      const { TaskService } = await import('../../task/task-service');
      const task = await container.resolve(TaskService).resolveTaskBySessionId(sessionId);
      if (!task) return undefined;
      // Ticket metadata comes from the persisted task catalogue, never the native result.
      const ticket = (task as unknown as Record<string, unknown>).ticketId;
      return typeof ticket === 'string' && ticket.trim() ? `${ticket.trim()} · ${task.name}`.slice(0, 80) : undefined;
    })().catch(() => undefined));
  }
  return taskLabels.get(key)!;
}

/** Kept separate from the adapter so execution never enters p1_browser's capture/recovery loop. */
export function getCodexNativeControlService(): CodexNativeControlService {
  service ??= new CodexNativeControlService({
    async publish(context, snapshot) {
      const controller = container.resolve(LiveStreamControllerService);
      if (snapshot.appName === snapshot.appId) snapshot.appName = getDefaultAppName(snapshot.appId);
      const taskLabel = await resolveTaskLabel(context.employeeId, context.sessionId);
      // The session owns task grouping; a target thumbnail needs its captured title.
      const targetLabel = snapshot.tabName?.trim() || snapshot.windowName?.trim();
      if (targetLabel) snapshot.displayName = targetLabel;
      else if (!snapshot.displayName?.trim() && taskLabel) {
        snapshot.displayName = taskLabel;
      }
      // Persist before broadcasting so history/thumbnails already resolve the original asset.
      await controller.persistStreamSnapshot({ ...context, streamId: snapshot.streamId,
        streamType: snapshot.type === 'browser' ? 'browser' : 'app', snapshot });
      await controller.publishEvent(context.employeeId, context.sessionId, snapshot,
        { forceFrameBroadcast: true });
    },
    async record(context, projection) {
      // Resolve lazily to avoid a provider/agent service import cycle at startup.
      const { EmployeeManagementService } = await import('../../agent/employee-management-service');
      await container.resolve(EmployeeManagementService).recordProviderNativeToolResult({
        ...context, ...projection, result: projection.result as unknown as CallToolResult,
      });
    },
    async focusChromeTab() {
      return { success: false, error: 'Use the scoped open browser focus adapter.' };
    },
    async activateApp(appId) {
      // Explicit user focus only. LaunchServices may activate an app on the user's
      // behalf; the extension still verifies the exact tab and window afterwards.
      if (process.platform !== 'darwin') return;
      if (!/^[A-Za-z0-9][A-Za-z0-9.-]{0,254}$/.test(appId)) throw new Error('Invalid native browser app identity.');
      await new Promise<void>((resolve, reject) => {
        execFile('/usr/bin/open', ['-b', appId], { timeout: 5_000 }, error =>
          error ? reject(new Error(`Could not bring ${appId} to the front: ${error.message}`)) : resolve());
      });
    },
    async focusAppWindow(windowId, appId, assertCurrent) {
      const { DesktopService } = await import('../../core/desktop-automation-service');
      const desktop = container.resolve(DesktopService);
      const numericId = Number(windowId);
      if (!/^[1-9]\d*$/.test(String(windowId)) || !Number.isSafeInteger(numericId)) {
        throw new Error('Invalid native app window identity.');
      }
      if(process.platform==='win32'){
        const target=await resolveNativeWindowsApp(numericId,appId);
        if(!target)throw Object.assign(new Error('Original native Windows app is unavailable.'),{code:'native_target_unavailable'});
        await assertCurrent?.();
        if(!await desktop.focusWindow(target.executablePath,numericId,target.processName,target.pid))throw Error('Original native Windows window focus failed.');
        return;
      }
      const window = await desktop.getWindowById(numericId, appId);
      if (window?.id !== numericId || window.appId !== appId) {
        throw Object.assign(new Error('Native app window is closed or unavailable.'), { code: 'native_target_unavailable' });
      }
      await assertCurrent?.();
      if (!await desktop.focusWindow(appId, numericId, window.ownerName, window.ownerProcessId)) {
        throw new Error('Native app window is no longer available for focus.');
      }
    },
    async resolveAppCaptureWindow(appId, capturedWindowName) {
      const { DesktopService } = await import('../../core/desktop-automation-service');
      const desktop = container.resolve(DesktopService);
      const windows = await desktop.getWindows(appId);
      // CUA provides an app selector, not a selected-window handle. Multiple windows
      // require a future explicit native binding, even if one happens to be frontmost.
      return resolveUniqueNativeAppWindow(appId, windows, capturedWindowName);
    },
    async resolveAppIcon(appId) {
      const { getAppIconBase64 } = await import('../../core/window');
      return getAppIconBase64(appId);
    },
    onError(error) { console.warn('[CodexNativeControl] Evidence projection failed:',
      error instanceof Error ? error.message : 'Unknown projection failure'); },
  });
  return service;
}

export function nativeControlContext(context: Pick<AdapterInvocationContext,
  'employeeId' | 'sessionId' | 'sessionPath'>) {
  const expected = employeeStoragePath(PathManager.getUserDataPath(), context.employeeId, 'sessions', context.sessionId);
  // Do not accept a model-authored or alternate session path for proof writes.
  if (path.resolve(context.sessionPath) !== path.resolve(expected)) {
    throw new Error('Native evidence requires the canonical invocation session path.');
  }
  return { employeeId: context.employeeId, sessionId: context.sessionId, sessionPath: context.sessionPath };
}

/** Records each host-brokered action, including actions inside one JavaScript cell.
 * Raw typed values and images are not duplicated into audit JSON. */
export async function recordOpenAutomationNativeCall(call: OpenAutomationNativeCall): Promise<void> {
  if (!['open-computer-use', 'open-browser-use'].includes(call.backend) ||
      !/^[a-zA-Z0-9_-]{1,160}$/.test(call.invocationId) ||
      !/^[a-zA-Z0-9_-]{1,160}$/.test(call.callId) ||
      !/^[a-zA-Z0-9_./-]{1,160}$/.test(call.tool)) throw new Error('Invalid host-native action receipt.');
  const context = nativeControlContext({
    employeeId: call.employeeId, sessionId: call.sessionId,
    sessionPath: employeeStoragePath(PathManager.getUserDataPath(), call.employeeId, 'sessions', call.sessionId),
  });
  const scoped = { ...context, invocationId: call.invocationId };
  const isError = Boolean(call.result.isError);
  const failure = isError ? openAutomationErrorPreview(call) : undefined;
  const title = buildPresentationToolReason(call.toolReason, 'execute', { toolId: call.backend === 'open-browser-use' ? 'p1_browser_use' : 'p1_computer_use' });
  const controller = getCodexNativeControlService();
  // The host populated this target only after a native action succeeded. Publish
  // its identity even if the bounded screenshot capture is deferred or fails.
  const observedBrowserTarget = call.backend === 'open-browser-use' && call.target?.tabId && !isError &&
    !['attach', 'detach', 'closeTab'].includes(call.tool)
    ? bindOpenAutomationTarget(call.backend, call.target)
    : undefined;
  const browserTarget = observedBrowserTarget?.streamType === 'browser' ? observedBrowserTarget : undefined;
  const evidence = { ...controller.describeRegistryTarget(scoped, call.target), ...await controller.projectRegistryResult(scoped, {
    type: 'mcp_tool_call', server: call.backend, tool: call.tool, id: call.callId,
    status: isError ? 'failed' : 'completed', arguments: { title }, result: call.result,
  }, browserTarget) };
  const closedTab = call.backend === 'open-browser-use' && !isError && call.target?.tabId &&
    (call.tool === 'closeTab' || call.tool === 'executeCdp' && call.arguments.method === 'Page.close');
  if (closedTab && typeof evidence.streamId === 'string') {
    await controller.closeRegistryTarget(scoped, evidence.streamId);
    evidence.focusSupported = false;
  }
  const nativeWords = call.tool.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_./-]+/g, ' ').trim();
  const nativeActionLabel = nativeWords.charAt(0).toUpperCase() + nativeWords.slice(1);
  const { EmployeeManagementService } = await import('../../agent/employee-management-service');
  await container.resolve(EmployeeManagementService).recordProviderNativeToolResult({
    ...context, executionId: `${call.invocationId}:${call.callId}`,
    toolName: call.backend === 'open-browser-use' ? 'p1_browser_use' : 'p1_computer_use',
    arguments: { action: 'native_action', native_tool: call.tool, x_aglit_ai_tool_reason: title,
      arguments_sha256: createHash('sha256').update(JSON.stringify(call.arguments)).digest('hex') },
    result: { content: [{ type: 'text', text: failure?.message ?? openAutomationInventoryPreview(call) ?? title }],
      isError, _meta: { toolReason: title }, structuredContent: {
        success: !isError, ...(failure ? { error: failure.message, errorCode: failure.code } : {}), ...evidence,
      } } as any,
    metadata: { provider: call.backend, source: call.actionContext?.source ?? 'open_automation',
      nativeActionAudit: true, parentExecutionId: call.actionContext?.parentExecutionId,
      actionLabel: title, toolReason: title,
      openAutomationInvocationId: call.invocationId,
      nativeTool: call.tool, nativeActionLabel, nativeCallId: call.callId, ...evidence },
  });
}
