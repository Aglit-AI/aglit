import { getPublicAppOrigin } from '../../config/service-endpoints';
import { isRemoteClientUpdateRequired } from '@/utils/remoteClientCompatibility';
import { isRemoteDeviceEnrollmentRequired } from '@/utils/remoteBootstrapFailurePolicy';
import { buildRemoteAccessViewPath } from '@/config/api';
import { useRemoteRouteStore } from '@/stores/remoteRouteStore';
import { navigateToRemoteScopedChatSession } from '@/utils/remoteScopedNavigation';

import { useState } from 'react';
import { Paperclip, Send } from 'lucide-react';

import { RecentConversationsPanel } from '../RecentConversationsPanel';
import { CurrentDevicePill } from '../chat/live-stream/CurrentDevicePill';
import { NewChatProjectCard } from '../chat/new-chat/NewChatProjectCard';
import type { RemoteHeaderDeviceOption } from './RemoteDeviceSelector';
import { RemoteEmployeeSelector, toEmployeeNameFromDevice } from './RemoteEmployeeSelector';
import { EmployeePageHeader } from './EmployeePageHeader';

const unavailableAction = () => {};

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
  const showChatShell = Boolean(selectedDeviceId) && !authError && routeView !== 'tasks';
  const showComposerEmployeeSelector = showChatShell && !routeSessionId;
  const pushRoute = useRemoteRouteStore(state => state.pushRoute);
  const selectedDevice = devices.find(device => device.deviceId === selectedDeviceId);
  const employeeName = selectedDevice ? toEmployeeNameFromDevice(selectedDevice) : undefined;
  const updateRequired = isRemoteClientUpdateRequired(error);
  const enrollmentRequired = isRemoteDeviceEnrollmentRequired(error);
  const name = employeeName || 'This employee';
  const noComputers = error === 'No remote devices are available for this account.' &&
    devices.length === 0 && !selectedDeviceId;
  const newChatHref = selectedDeviceId
    ? buildRemoteAccessViewPath(selectedDeviceId, { page: 'new-chat', employeeId: selectedDevice?.employeeId })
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
  const feedback = (
    <div className="m-auto flex flex-col items-center gap-4 text-center">
      <div className="flex max-w-md flex-col gap-4" role="status">
        <h1 className="text-xl font-semibold">
          {noComputers ? 'Set up a computer' : authError ? 'Sign-in didn’t finish' : enrollmentRequired ? `${name} needs to reconnect` : updateRequired ? 'An app update is required' : connecting ? `Connecting to ${name}…` : `${name} is unavailable`}
        </h1>
        <p className="max-w-md text-sm text-neutral-600">
          {noComputers
            ? 'Open Aglit on your mobile device to use its computer, or install Aglit on your desktop and set up a computer. Sign in with the same account to see it here.'
            : authError || (enrollmentRequired
            ? 'This computer’s secure connection needs to be set up again. Open Aglit on that computer and reconnect it to your account, then try again. You can also switch employees.'
            : updateRequired
            ? 'Your installed app needs a newer version to connect. You can use the web app in Safari or Chrome while waiting for the update.'
            : connecting ? 'Trying the connection again.'
              : 'We can’t connect right now. You can switch employees or try connecting again.')}
        </p>
      </div>
      {noComputers && <a className="text-sm font-medium underline" href="https://aglit.ai/">Get Aglit for mobile or desktop</a>}
      {updateRequired && selectedDeviceId ? (
        <a className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-700"
          href={new URL(newChatHref, getPublicAppOrigin()).href}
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
    </div>
  );
  return (
    <div className="safe-area-container aglit-new-chat-surface relative flex min-h-screen flex-col overflow-hidden bg-[#fbfbfc] text-neutral-950">
      <div className="aglit-new-chat-main-shell aglit-new-chat-main-shell-padded relative z-20 flex min-h-0 w-full flex-1 flex-col px-2 pt-2 sm:px-7 sm:pt-4">
        <EmployeePageHeader
          selector={showComposerEmployeeSelector ? null : selector}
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
        {showChatShell ? (
          <main className="relative flex min-h-[24rem] flex-1 flex-col pt-3 sm:pt-4">
            <section className="aglit-new-chat-desktop-frame relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-[12px] bg-white sm:rounded-[20px]">
              <div className="aglit-new-chat-stream-stage !bg-[#f3f4f7]" aria-label="Desktop stream">
                <div className="absolute inset-x-0 bottom-28 top-0 flex overflow-y-auto px-6 py-4 [html[data-aglit-mobile-layout=false]_&]:bottom-0 [html[data-aglit-mobile-layout=false]_&]:top-[max(8rem,33.333%)]">
                  {feedback}
                </div>
              </div>
              <div className="aglit-new-chat-composer-dock pointer-events-none flex w-full justify-center px-4">
                <div className="aglit-new-chat-composer-surface pointer-events-auto relative w-full max-w-[960px]">
                  <NewChatProjectCard
                    employeeSelector={showComposerEmployeeSelector ? selector : null}
                    deviceSelector={
                      <CurrentDevicePill device={{
                        displayName: selectedDevice?.deviceName || 'Current device',
                        platform: selectedDevice?.platform,
                      }} />
                    }
                    employeeId=""
                    value={null}
                    disabled
                    onSelect={unavailableAction}
                    onOpenChange={unavailableAction}
                  />
                  <UnavailableMessageComposer employeeName={employeeName} />
                </div>
              </div>
            </section>
          </main>
        ) : (
          <main className="flex flex-1 flex-col px-6 py-4">{feedback}</main>
        )}
      </div>
    </div>
  );
}

function UnavailableMessageComposer({ employeeName }: { employeeName?: string }) {
  return (
    <div className="aglit-new-chat-composer relative min-h-[68px] rounded-[20px] border border-neutral-300 bg-white px-3 py-2">
      <textarea
        aria-label="Message composer"
        className="aglit-new-chat-composer-input block min-h-[52px] w-full resize-none bg-transparent py-[13px] pl-4 pr-24 text-[15px] leading-6 placeholder:text-neutral-500"
        disabled
        placeholder={employeeName ? `Message ${employeeName}` : 'Message'}
        rows={1}
      />
      <div className="aglit-new-chat-composer-actions absolute bottom-3 right-3 flex items-center gap-2">
        <button
          type="button"
          aria-label="Attach content"
          className="inline-flex h-10 w-10 items-center justify-center rounded-full text-neutral-400"
          disabled
        >
          <Paperclip size={14} />
        </button>
        <button
          type="button"
          aria-label="Send message"
          className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-neutral-200 bg-neutral-100 text-neutral-400 opacity-70"
          disabled
        >
          <Send size={14} />
        </button>
      </div>
    </div>
  );
}
