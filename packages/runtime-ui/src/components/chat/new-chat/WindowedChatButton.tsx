import { normalizeExamplePhraseList } from '@aglit-ai/types';
import { useRef, useState } from 'react';
import { runtimeAPI } from '../../../api/runtime-api';
import { isFloatingChatViewport } from '../../../constants/responsiveLayout';
import { useToast } from '../../../hooks/useToast';
import { useRemoteNewChatLaunchStore } from '../../../stores/remoteNewChatLaunchStore';
import { useRemoteBootstrapStore } from '../../../stores/remoteBootstrapStore';
import { deriveSessionActivityState, useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import { getDeviceEmployeeEmployeeId, isDeviceOffline, mergeCanonicalDeviceOptions, toEmployeeNameFromDevice } from '../../aglit/RemoteEmployeeSelector.model';
import { useAgentStore } from '../../../stores/agentStore';
import { useRemoteRouteStore } from '../../../stores/remoteRouteStore';
import { useRemoteScopeStore } from '../../../stores/remoteScopeStore';
import { type MiniChatDescriptor, useWebChatDockStore } from '../../../stores/webChatDockStore';

import { saveChatModelSelection, type ChatModelPickerProps } from '../shared/ChatModelPicker';

const defaultChatExamples = [
  'What can you help me with?',
  'Help me plan my next steps.',
  'Help me think through a problem.',
];

/** Opens a new windowed chat for the employee and device; shared by the header and employee picker. */
export function useOpenWindowedChat(employeeId?: string | null, deviceId?: string | null) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const { error: showError } = useToast();

  const openChatFor = async (employeeId?: string | null, deviceId?: string | null, name?: string,
    { source, model, onCreated }: {
      source?: MiniChatDescriptor;
      model?: ChatModelPickerProps['value'];
      onCreated?: (chat: MiniChatDescriptor) => void;
    } = {}
  ) => {
    const targetEmployeeId = employeeId?.trim();
    if (!targetEmployeeId || pending.current || !isFloatingChatViewport(window)) return;
    const accountScopeKey = useWebChatDockStore.getState().accountScopeKey;
    const returnView = useRemoteRouteStore.getState().view === 'tasks' ? 'tasks' : 'new-chat';
    pending.current = true;
    setBusy(true);
    try {
      const result = await runtimeAPI.initSession({
        employeeId: targetEmployeeId,
        deviceId: deviceId?.trim() || undefined,
        userInitiated: true,
        autoApproveTools: false,
        focus: false,
      });
      const sessionId = result.sessionId?.trim();
      if (!result.success || !sessionId) throw new Error(result.error || 'Could not open a chat.');
      const dock = useWebChatDockStore.getState();
      if (dock.accountScopeKey !== accountScopeKey) return;
      const ownerId = result.employeeId?.trim() || targetEmployeeId;
      const context = useRemoteScopeStore.getState().activeContext;
      const scopedContext = context?.deviceId === deviceId?.trim() && context?.resolvedEmployeeId === ownerId
        ? context
        : null;
      const agent = useAgentStore.getState().agents.find(candidate => candidate.id === ownerId);
      const configuredExamples = normalizeExamplePhraseList(scopedContext?.resolvedAgentExamplePhrases ?? agent?.examplePhrases);
      if (ownerId !== targetEmployeeId) throw new Error('Could not open the selected employee’s chat.');
      if (model && (model.chatModel || model.chatEndpointId || model.reasoningEffort))
        await saveChatModelSelection(ownerId, deviceId, sessionId, model);
      if (dock.accountScopeKey !== useWebChatDockStore.getState().accountScopeKey) return;
      const next: MiniChatDescriptor = {
        sessionId,
        isNewWindow: true,
        openReason: 'explicit',
        employeeId: ownerId,
        deviceId,
        title: '',
        participants: [{ id: ownerId, name: name || scopedContext?.resolvedAgentName || agent?.name || 'Assistant' }],
        examplePhrases: configuredExamples.length > 0 ? configuredExamples : normalizeExamplePhraseList(defaultChatExamples),
        returnView,
      };
      // Check again after the request. The original may have been closed or used meanwhile.
      const original = source && useWebChatDockStore.getState().chats.find(chat => chat.sessionId === source.sessionId &&
        chat.employeeId === source.employeeId && chat.deviceId === source.deviceId);
      if (source && !original) return;
      // The device just created an empty chat. Show the composer while the dock
      // confirms history, using the same scoped handoff as a first message.
      useRemoteNewChatLaunchStore.getState().setPendingLaunch({
        sessionId, employeeId: ownerId, deviceId, accountScopeKey,
        message: '', clientMessageId: null, dispatchState: 'dispatching', createdAt: Date.now(),
      });
      if (onCreated) { onCreated(next); return; }
      if (original?.isNewWindow) dock.replaceChat(original, next);
      else dock.openChat(next, { highlight: true });
    } catch (error) {
      showError(error instanceof Error ? error.message : 'Could not open a chat.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  return { openChat: () => openChatFor(employeeId, deviceId), openChatFor, busy };
}

// Read the latest presence and run snapshot synchronously. No per-device probes
// on the click path. Never carry a local project directory to a different Mac.
function pickOnlineEmployee(deviceId?: string | null) {
  const devices = mergeCanonicalDeviceOptions(useRemoteBootstrapStore.getState().remoteHeaderDevices);
  const current = devices.find(device => device.deviceId === deviceId);
  if (!current) return;
  const runs = Object.values(useSessionStreamingStore.getState().activeSessions)
    .filter(session => deriveSessionActivityState(session).isRunActive);
  const candidates = devices.flatMap(device => {
    if (device.employeeTeam?.id !== current.employeeTeam?.id || device.teamId !== current.teamId || device.organizationId !== current.organizationId ||
        device.companyId !== current.companyId || device.scopeId !== current.scopeId ||
        device.isDemoComputer || device.accountSignedOutAt || isDeviceOffline(device)) return [];
    const employeeId = device.employeeId?.trim() || getDeviceEmployeeEmployeeId(device);
    if (!employeeId) return [];
    const load = runs.filter(run => run.deviceId ? run.deviceId === device.deviceId : run.employeeId === employeeId).length;
    return [{ device, employeeId, load }];
  });
  return candidates.sort((a,b) => a.load - b.load ||
    Number(b.device.deviceId === deviceId) - Number(a.device.deviceId === deviceId))[0];
}

export function useNewChatAction(
  employeeId: string | null | undefined,
  deviceId: string | null | undefined,
  openPage: () => void
) {
  const { openChatFor } = useOpenWindowedChat(employeeId, deviceId);
  return () => {
    if (typeof window !== 'undefined' && isFloatingChatViewport(window) && employeeId?.trim()) {
      const target = pickOnlineEmployee(deviceId);
      if (target) void openChatFor(target.employeeId, target.device.deviceId, toEmployeeNameFromDevice(target.device));
      else void openChatFor(employeeId, deviceId);
    } else {
      openPage();
    }
  };
}
