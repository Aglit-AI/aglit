import { getPublicAppOrigin } from '../../config/service-endpoints';
import { isRemoteClientUpdateRequired } from '@/utils/remoteClientCompatibility';
import { isRemoteDeviceEnrollmentRequired } from '@/utils/remoteBootstrapFailurePolicy';
import { buildRemoteAccessViewPath } from '@/config/api';
import { useRemoteRouteStore } from '@/stores/remoteRouteStore';
import { navigateToRemoteScopedChatSession } from '@/utils/remoteScopedNavigation';

import { useState } from 'react';

import { RecentConversationsPanel } from '../RecentConversationsPanel';
import type { RemoteHeaderDeviceOption } from './RemoteDeviceSelector';
import { RemoteEmployeeSelector, toEmployeeNameFromDevice } from './RemoteEmployeeSelector';
import { EmployeePageHeader } from './EmployeePageHeader';

export function RemoteEmployeeUnavailable({
  devices,
  selectedDeviceId,
  onSelect,
  onRefresh,
  onRetry,
  retryLabel = 'Retry connection',
  authError,
  error,
  connecting = false,
}: {
  devices: readonly RemoteHeaderDeviceOption[];
  selectedDeviceId: string | null;
  onSelect: (deviceId: string) => void;
  onRefresh: () => void | Promise<void>;
  onRetry: () => void;
  retryLabel?: string;
  authError?: string | null;
  error?: string | null;
  connecting?: boolean;
}) {
  const [chatsOpen, setChatsOpen] = useState(false);
  const routeView = useRemoteRouteStore(state => state.view);
  const routeSessionId = useRemoteRouteStore(state => state.sessionId);
  const pushRoute = useRemoteRouteStore(state => state.pushRoute);
  const selectedDevice = devices.find(device => device.deviceId === selectedDeviceId);
  const employeeName = selectedDevice ? toEmployeeNameFromDevice(selectedDevice) : undefined;
  const updateRequired = isRemoteClientUpdateRequired(error);
  const enrollmentRequired = isRemoteDeviceEnrollmentRequired(error);
  const name = employeeName || 'This employee';
  const noComputers = error === 'No remote devices are available for this account.' &&
    devices.length === 0 && !selectedDeviceId;
  const newChatHref = selectedDeviceId
    ? buildRemoteAccessViewPath(selectedDeviceId, { page: 'new-chat' })
    : '/chats';
  const tasksHref = selectedDeviceId
    ? buildRemoteAccessViewPath(selectedDeviceId, { page: 'tasks' })
    : '/tasks';
  const openPage = (view: 'new-chat' | 'tasks') => {
    setChatsOpen(false);
    pushRoute({
      deviceId: selectedDeviceId,
      view,
      sessionId: null,
      employeeId: null,
      sessionInitEmployeeId: null,
    });
  };
  const selectEmployee = (deviceId: string) => {
    setChatsOpen(false);
    onSelect(deviceId);
  };
  const selector = (
    <RemoteEmployeeSelector
      devices={devices}
      selectedDeviceId={selectedDeviceId ?? ''}
      onSelectDevice={selectEmployee}
      onRefreshDevices={onRefresh}
    />
  );
  return (
    <div className="safe-area-container aglit-new-chat-surface relative flex min-h-screen flex-col overflow-hidden bg-[#fbfbfc] text-neutral-950">
      <div className="aglit-new-chat-main-shell aglit-new-chat-main-shell-padded relative z-20 flex min-h-0 w-full flex-1 flex-col px-2 pt-2 sm:px-7 sm:pt-4">
        <EmployeePageHeader
          selector={selector}
          recentChatDeviceId={selectedDeviceId ?? undefined}
          chatsOpen={chatsOpen}
          chatsPanel={
            <RecentConversationsPanel
              hideHeader={true}
              employeeStreams={devices}
              selectedEmployeeDeviceId={selectedDeviceId ?? undefined}
              onEmployeeSelect={selectEmployee}
              onConversationClick={summary => {
                const sessionId = summary.id?.trim();
                if (!sessionId) return;
                setChatsOpen(false);
                const context = summary.sessionContext as Record<string, unknown> | undefined;
                navigateToRemoteScopedChatSession(sessionId, {
                  mode: 'text',
                  employeeId: summary.employeeId ?? undefined,
                  deviceId:
                    typeof context?.deviceId === 'string' ? context.deviceId : selectedDeviceId,
                  fullScreen: true,
                });
              }}
            />
          }
          tasksOpen={routeView === 'tasks'}
          chatMode={routeSessionId ? 'existing' : 'new'}
          onToggleChats={() => setChatsOpen(open => !open)}
          brandHref={newChatHref}
          onBrandClick={() => openPage('new-chat')}
          newChatHref={newChatHref}
          onNewChat={() => openPage('new-chat')}
          tasksHref={tasksHref}
          onToggleTasks={() => openPage('tasks')}
        />
        <main className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
          <h1 className="text-xl font-semibold" role="status">
            {noComputers ? 'Set up a computer' : authError ? 'Sign-in didn’t finish' : enrollmentRequired ? `${name} needs to reconnect` : updateRequired ? 'An app update is required' : connecting ? `Connecting to ${name}…` : `${name} is unavailable`}
          </h1>
          <p className="max-w-md text-sm text-neutral-600">
            {noComputers
              ? 'Open Aglit on your mobile device to use its computer, or install Aglit on your desktop and set up a computer. Sign in with the same account to see it here.'
              : authError || (enrollmentRequired
              ? 'This computer’s secure connection needs to be set up again. Open Aglit on that computer and reconnect it to your account, then try again. You can also switch employees above.'
              : updateRequired
              ? 'Your installed app needs a newer version to connect. You can use the web app in Safari or Chrome while waiting for the update.'
              : connecting ? 'Trying the connection again.'
                : 'We can’t connect right now. You can switch employees above or try connecting again.')}
          </p>
          {noComputers && <a className="text-sm font-medium underline" href="https://aglit.ai/">Get Aglit for mobile or desktop</a>}
          {updateRequired && selectedDeviceId ? (
            <a className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-700"
              href={`${getPublicAppOrigin()}/devices/${encodeURIComponent(selectedDeviceId)}/chats`}
              target="_blank" rel="noopener noreferrer">Open web app</a>
          ) : null}
          <button
            type="button"
            disabled={connecting}
            onClick={onRetry}
            className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-700"
          >
            {noComputers ? 'Check again' : connecting ? 'Connecting…' : retryLabel}
          </button>
        </main>
      </div>
    </div>
  );
}
