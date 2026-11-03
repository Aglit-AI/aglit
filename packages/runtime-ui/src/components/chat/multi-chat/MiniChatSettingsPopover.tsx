import { isMobileNativeRuntimeView } from '../../../api/private-native-runtime';
import { type ReactNode, useEffect, useMemo, useState } from 'react';

import {
  DEFAULT_CODEX_MODEL,
  type LiveStream,
  type Provider,
  type ToolExecutionRecord,
  type VisualFrame,
  getProviderModels,
  normalizeParticipantEmail,
  normalizeParticipantEmails,
  participantDisplayName,
} from '@aglit-ai/types';
import {
  Bot,
  CalendarClock,
  Check,
  Copy,
  History,
  Image as ImageIcon,
  LockKeyhole,
  Plus,
  ShieldCheck,
  Trash2,
  UserPlus,
} from 'lucide-react';

import apiClient from '../../../api/api-client';
import { ProviderModelSelector } from '../../settings/ProviderModelSelector';

import { buildRemoteAccessViewPath } from '../../../config/api';
import { useChatSettingsIdentity } from '../../../hooks/useChatSettingsIdentity';
import { executeTool } from '../../../hooks/useToolsAPI';
import { useLiveStreamStore } from '../../../stores/liveStreamStore';
import {
  selectScopedConversation,
  useSessionConversationStore,
} from '../../../stores/sessionConversationStore';
import { type MiniChatDescriptor, useWebChatDockStore } from '../../../stores/webChatDockStore';
import { participantsFromSession } from '../../../utils/sessionParticipants';
import { getVisualFrameAssetPath } from '../../../utils/visualFrameAsset';
import { Dialog } from '../../Dialog';
import { SecureImage } from '../../shared/SecureMedia';
import { ProjectSettingsTasksTab } from '../ProjectSettingsTasksTab';
import { TaskProjectSettingsCard } from '../TaskProjectSettingsCard';
import { TaskTriggerSettingsCard } from '../TaskTriggerSettingsCard';
import { ActivityStreamDialog } from '../dialog/ActivityStreamDialog';
import { ChatNameEditor } from './ChatNameEditor';
import { openStreamAuditTarget } from './streamAuditNavigation';

type Props = {
  chat: MiniChatDescriptor;
  children: ReactNode;
  buttonClassName: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};
type Tab = 'participants' | 'tasks' | 'task' | 'audit' | 'models' | 'permissions' | 'approvals';
type AgentConfig = {
  connectionId?: string | null;
  useModelProxy?: boolean;
  model?: string;
  provider?: string;
  toolIds?: string[];
  enableAutopilotByDefault?: boolean;
};
type AuditAction = ToolExecutionRecord & {
  displayName?: string;
  actionLabel?: string;
  toolReason?: string;
};

const chatUrl = (chat: MiniChatDescriptor) => {
  if (typeof window === 'undefined') return '';
  if (!chat.deviceId) return window.location.href;
  return new URL(
    buildRemoteAccessViewPath(chat.deviceId, {
      page: 'chat',
      sessionId: chat.sessionId,
    }),
    window.location.origin
  ).toString();
};
const formatTime = (value: unknown) => {
  const date = value instanceof Date ? value : new Date(value as string | number);
  return Number.isNaN(date.getTime()) ? 'Unknown time' : date.toLocaleString();
};
const latestFrame = (stream: LiveStream): VisualFrame | null => {
  for (let index = (stream.frames?.length ?? 0) - 1; index >= 0; index -= 1) {
    const frame = stream.frames?.[index];
    if (frame?.type === 'visual' && getVisualFrameAssetPath(frame)) return frame;
  }
  return null;
};
const textValue = (value: unknown): string =>
  typeof value === 'string' && value.trim() ? value.trim() : '';
const actionName = (item: AuditAction): string =>
  textValue(item.displayName) ||
  textValue(item.actionLabel) ||
  textValue(item.toolName) ||
  textValue(item.toolId) ||
  'Agent action';

function ActionHistory({
  open,
  onClose,
  items,
}: {
  open: boolean;
  onClose: () => void;
  items: AuditAction[];
}) {
  return (
    <Dialog
      isOpen={open}
      onClose={onClose}
      title="Action history"
      description="Every recorded tool action for this chat"
      maxWidth="2xl"
      zIndex={100020}
    >
      <div className="max-h-[65dvh] space-y-2 overflow-y-auto pr-1">
        {items.length ? (
          items
            .slice()
            .reverse()
            .map((item, index) => (
              <div
                key={item.id || `${item.toolId || item.toolName}-${index}`}
                className="flex justify-between gap-4 rounded-xl border border-neutral-200 p-3"
              >
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold">{actionName(item)}</div>
                  {item.toolReason ? (
                    <div className="mt-1 text-[11px] text-neutral-600">{item.toolReason}</div>
                  ) : null}
                  <div className="mt-1 text-[10px] text-neutral-400">
                    {formatTime(item.timestamp)}
                  </div>
                </div>
                <span className="h-fit rounded-full bg-neutral-100 px-2 py-1 text-[10px] capitalize text-neutral-600">
                  {textValue(item.status) || 'recorded'}
                </span>
              </div>
            ))
        ) : (
          <div className="rounded-xl border border-dashed p-10 text-center text-xs text-neutral-500">
            No recorded actions yet.
          </div>
        )}
      </div>
    </Dialog>
  );
}

export function MiniChatSettingsPopover({ chat, buttonClassName, children, open: controlledOpen, onOpenChange }: Props) {
  const identity = useChatSettingsIdentity(chat);
  const updateChat = useWebChatDockStore(state => state.updateChat);
  const conversation = useSessionConversationStore(state =>
    selectScopedConversation(state.conversations, chat.sessionId, chat)
  );
  const streamMap = useLiveStreamStore(state => state.streams[chat.sessionId]);
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = onOpenChange ?? setInternalOpen;
  const [tab, setTab] = useState<Tab>('task');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [activityStream, setActivityStream] = useState<LiveStream | null>(null);
  const [email, setEmail] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [config, setConfig] = useState<AgentConfig | null>(null);
  const [provider, setProvider] = useState<Provider>('codex');
  const [model, setModel] = useState(DEFAULT_CODEX_MODEL);
  const [useModelProxy, setUseModelProxy] = useState(false);
  const [connectionId, setConnectionId] = useState<string | null>(null);
  const [accountSelectionSupported, setAccountSelectionSupported] = useState(false);
  const [modelsValid, setModelsValid] = useState(false);
  const [nativeModels, setNativeModels] = useState<boolean | null>(null);
  const [approvalMode, setApprovalMode] = useState<'intelligent' | 'read_only' | 'all'>(
    'intelligent'
  );
  const [savedApprovalMode, setSavedApprovalMode] = useState<typeof approvalMode | null>(null);
  const inviteUrl = useMemo(() => chatUrl(chat), [chat]);
  const streams = useMemo(() => Object.values(streamMap ?? {}), [streamMap]);
  const actions = (conversation?.toolExecutions ?? []) as AuditAction[];
  const emails = useMemo(
    () =>
      chat.participants
        .map(participant => normalizeParticipantEmail(participant.id))
        .filter(Boolean),
    [chat.participants]
  );

  useEffect(() => {
    if (!open) {
      setTab('task');
      setNotice(null);
      return;
    }
    let disposed = false;
    setNativeModels(null);
    setConfig(null);
    void (async () => {
      const view = await apiClient.call<{ success: boolean; catalog: unknown; accounts?: unknown[]; settings: { provider: Provider | null; model: string | null; useModelProxy?: boolean; connectionId?: string | null } }>({
        method: 'GET', path: `/agents/${encodeURIComponent(chat.agentId)}/model-catalog`, skipCache: true,
      });
      if (disposed) return;
      if (!view?.success || !Object.hasOwn(view, 'catalog')) throw Error('Could not check model account.');
      setNativeModels(view.catalog !== null);
      setAccountSelectionSupported(Array.isArray(view.accounts));
      if (view.catalog !== null) {
        if (!view.settings || typeof view.settings.provider !== 'string' || typeof view.settings.model !== 'string')
          throw Error('Configured model unavailable.');
        const next = { provider: view.settings.provider, model: view.settings.model, useModelProxy: view.settings.useModelProxy === true, connectionId: view.settings.connectionId ?? null };
        setConfig(next); setProvider(next.provider); setModel(next.model); setUseModelProxy(next.useModelProxy); setConnectionId(next.connectionId); return;
      }
      const result = await executeTool({
        agentId: 'root-agent',
        toolName: 'p1_agent',
        args: { action: 'get', agentId: chat.agentId },
        x_aglit_ai_tool_reason: 'UI: Load agent settings',
      });
      if (disposed) return;
      if (!result.success || !result.data) {
        setNotice(result.error || 'Could not load agent settings.');
        return;
      }
      const next = (result.data as { agent?: AgentConfig }).agent ?? null;
      setConfig(next);
      setUseModelProxy(next?.useModelProxy === true);
      setConnectionId(next?.connectionId ?? null);
      const nextProvider = (next?.provider as Provider | undefined) ?? 'codex';
      setProvider(nextProvider);
      setModel(next?.model || getProviderModels(nextProvider)[0]?.id || '');

    })().catch(error => {
      if (!disposed) setNotice(error instanceof Error ? error.message : 'Could not load agent settings.');
    });
    return () => {
      disposed = true;
    };
  }, [chat.agentId, open]);

  useEffect(() => {
    const mode = conversation?.sessionContext?.toolApprovalMode ?? 'intelligent';
    setApprovalMode(mode);
    setSavedApprovalMode(conversation?.sessionContext?.toolApprovalMode ?? null);
  }, [conversation?.sessionContext?.toolApprovalMode, chat.sessionId]);

  const saveApprovalMode = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const result = await executeTool({
        toolName: 'p1_chat',
        agentId: chat.agentId,
        deviceId: chat.deviceId ?? undefined,
        args: {
          action: 'set_agent_mode',
          session_id: chat.sessionId,
          agent_id: chat.agentId,
          auto_approve_tools: false,
          tool_approval_mode: approvalMode,
        },
        x_aglit_ai_tool_reason: 'UI: Save approval method',
        x_aglit_ai_risk_score: 40,
      });
      if (!result.success) throw new Error(result.error || 'Could not save approval method.');
      const store = useSessionConversationStore.getState();
      const current = store.conversations[chat.sessionId];
      if (current && current.agentId === chat.agentId)
        store.updateConversation(chat.sessionId, {
          ...current,
          sessionContext: {
            ...current.sessionContext,
            autoApproveTools: false,
            toolApprovalMode: approvalMode,
          },
        });
      setSavedApprovalMode(approvalMode);
      setNotice('Approval method saved for this chat.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not save approval method.');
    } finally {
      setBusy(false);
    }
  };

  const persistEmails = (participantEmails: string[]) =>
    updateChat(chat, {
      participants: participantsFromSession({
        agentId: chat.agentId,
        agentName: chat.participants.find(item => item.id === chat.agentId)?.name,
        agentImageUrl: chat.participants.find(item => item.id === chat.agentId)?.imageUrl,
        sessionContext: { participantEmails },
        existing: chat.participants,
      }),
    });

  const mutateParticipant = async (
    action: 'add_participant' | 'remove_participant',
    value: string
  ) => {
    setBusy(true);
    setNotice(null);
    try {
      const participantTaskId = action === 'add_participant' ? chat.taskId : null;
      const requestContext = {
        agentId: chat.agentId,
        x_aglit_ai_tool_reason:
          action === 'add_participant'
            ? 'UI: Invite chat participant'
            : 'UI: Remove chat participant',
      };
      const result = participantTaskId
        ? await executeTool({
            ...requestContext,
            toolName: 'p1_task',
            args: { action: 'add_participant', task_id: participantTaskId, email: value },
          })
        : await executeTool({
            ...requestContext,
            toolName: 'p1_chat',
            args:
              action === 'add_participant'
                ? {
                    action: 'add_participant',
                    session_id: chat.sessionId,
                    agent_id: chat.agentId,
                    email: value,
                  }
                : {
                    action: 'remove_participant',
                    session_id: chat.sessionId,
                    agent_id: chat.agentId,
                    email: value,
                  },
          });
      if (!result.success) throw new Error(result.error || 'Participant update failed');
      const fallback =
        action === 'add_participant' ? [...emails, value] : emails.filter(item => item !== value);
      persistEmails(
        normalizeParticipantEmails(
          (result.data as { participant_emails?: unknown })?.participant_emails ?? fallback
        )
      );
      setEmail('');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Participant update failed');
    } finally {
      setBusy(false);
    }
  };

  const addParticipant = () => {
    const next = normalizeParticipantEmail(email);
    if (!next) {
      setNotice('Enter a valid email address.');
      return;
    }
    void mutateParticipant('add_participant', next);
  };

  const saveConfig = async (changes: AgentConfig, message: string) => {
    setBusy(true);
    setNotice(null);
    try {
      if (nativeModels && changes.provider && changes.model) {
        const result = await apiClient.call<{ success: boolean }>({
          method: 'PUT', path: `/agents/${encodeURIComponent(chat.agentId)}/model-catalog`,
          body: { provider: changes.provider, model: changes.model, useModelProxy: changes.useModelProxy === true, ...(accountSelectionSupported ? { connectionId: changes.connectionId ?? null } : {}) },
        });
        if (!result.success) throw Error('Could not save account model.');
      } else {
      const result = await executeTool({
        agentId: 'root-agent',
        toolName: 'p1_agent',
        args: { action: 'update', agentId: chat.agentId, ...changes } as any,
        x_aglit_ai_tool_reason: 'UI: Update agent settings',
      });
      if (!result.success) throw new Error(result.error || 'Could not save agent settings');
      }
      setConfig(current => ({ ...(current ?? {}), ...changes }));
      setNotice(message);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not save agent settings');
    } finally {
      setBusy(false);
    }
  };

  const tabs: Array<{ id: Tab; label: string; Icon: typeof UserPlus }> = [
    { id: 'task', label: identity.label, Icon: CalendarClock },
    { id: 'participants', label: 'Participants', Icon: UserPlus },
    ...(identity.kind === 'project'
      ? [{ id: 'tasks' as const, label: 'Tasks', Icon: CalendarClock }]
      : []),
    { id: 'audit', label: 'Audit history', Icon: History },
    { id: 'models', label: 'Models', Icon: Bot },
    { id: 'permissions', label: 'Permissions', Icon: LockKeyhole },
    { id: 'approvals', label: 'Approval method', Icon: ShieldCheck },
  ];

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={buttonClassName}
        aria-label={identity.settingsLabel}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={identity.settingsLabel}
      >
        {children}
      </button>
      <Dialog
        isOpen={open}
        onClose={() => setOpen(false)}
        title={identity.settingsLabel}
        description={chat.title || 'Manage this chat and its employee'}
        maxWidth={tab === 'tasks' ? '5xl' : '3xl'}
        zIndex={100015}
      >
        <div className="grid gap-4 sm:min-h-[430px] sm:grid-cols-[170px_minmax(0,1fr)]">
          <nav className="flex gap-1 overflow-x-auto border-b pb-2 sm:flex-col sm:border-b-0 sm:border-r sm:pr-3">
            {tabs.filter(({ id }) => !isMobileNativeRuntimeView() || !['participants', 'permissions', 'approvals'].includes(id)).map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                aria-current={tab === id ? 'page' : undefined}
                onClick={() => {
                  setTab(id);
                  setNotice(null);
                }}
                className={`flex min-h-10 items-center gap-2 whitespace-nowrap rounded-lg px-3 text-xs font-semibold ${tab === id ? 'bg-neutral-950 text-white' : 'text-neutral-600 hover:bg-neutral-100'}`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </nav>
          <section className="min-w-0">
            {notice ? (
              <div className="mb-3 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-[11px] text-neutral-700">
                {notice}
              </div>
            ) : null}
            {tab === 'tasks' && identity.kind === 'project' ? (
              <ProjectSettingsTasksTab
                projectId={identity.taskId}
                agentId={chat.agentId}
                deviceId={chat.deviceId}
                onClose={() => setOpen(false)}
              />
            ) : null}
            {tab === 'task' ? (
              <div className="space-y-3">
                <ChatNameEditor chat={chat} />
                <header>
                  <h3 className="text-sm font-semibold">{identity.settingsLabel}</h3>
                  <p className="mt-1 text-[11px] text-neutral-500">
                    {identity.kind === 'project'
                      ? 'Review this project’s planning cycle and settings.'
                      : identity.kind === 'task'
                        ? 'Review this task’s Project, planning cycle, and scheduled triggers.'
                        : 'Manage this chat’s name and settings.'}
                  </p>
                </header>
                {identity.taskId ? (
                  <>
                    <TaskProjectSettingsCard
                      taskId={identity.taskId}
                      sessionId={chat.sessionId}
                      agentId={chat.agentId}
                      deviceId={chat.deviceId}
                    />
                    <TaskTriggerSettingsCard
                      taskId={identity.taskId}
                      sessionId={chat.sessionId}
                      agentId={chat.agentId}
                      deviceId={chat.deviceId}
                    />
                  </>
                ) : null}
              </div>
            ) : null}
            {tab === 'participants' ? (
              <div className="space-y-3">
                <header>
                  <h3 className="text-sm font-semibold">People in this chat</h3>
                  <p className="mt-1 text-[11px] text-neutral-500">
                    Invite people by email so they can open and reply in this same chat.
                  </p>
                </header>
                <div className="flex gap-2">
                  <input
                    type="email"
                    value={email}
                    onChange={event => setEmail(event.target.value)}
                    onKeyDown={event => event.key === 'Enter' && addParticipant()}
                    placeholder="allen@aglit.ai"
                    className="h-10 min-w-0 flex-1 rounded-lg border bg-neutral-50 px-3 text-xs"
                    disabled={busy}
                  />
                  <button
                    type="button"
                    onClick={addParticipant}
                    disabled={busy}
                    className="flex h-10 items-center gap-1 rounded-lg bg-neutral-950 px-3 text-xs font-semibold text-white"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add
                  </button>
                </div>
                <div className="max-h-56 space-y-1.5 overflow-y-auto">
                  {emails.length ? (
                    emails.map(value => (
                      <div
                        key={value}
                        className="flex items-center justify-between rounded-xl border bg-neutral-50 px-3 py-2"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-xs font-medium">
                            {participantDisplayName(value)}
                          </div>
                          <div className="truncate text-[10px] text-neutral-500">{value}</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void mutateParticipant('remove_participant', value)}
                          aria-label={`Remove ${value}`}
                          className="rounded-full p-2 text-neutral-500 hover:bg-neutral-200"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))
                  ) : (
                    <div className="rounded-xl border border-dashed p-8 text-center text-xs text-neutral-400">
                      No invited emails yet.
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void navigator.clipboard.writeText(inviteUrl).then(() => {
                      setCopied(true);
                      window.setTimeout(() => setCopied(false), 1600);
                    })
                  }
                  className="flex h-10 w-full items-center justify-center gap-2 rounded-lg border text-xs font-semibold"
                >
                  {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied ? 'Link copied' : 'Copy chat link'}
                </button>
              </div>
            ) : null}
            {tab === 'audit' ? (
              <div className="space-y-3">
                <header className="flex justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold">Audit history</h3>
                    <p className="mt-1 text-[11px] text-neutral-500">
                      Live surfaces used in this chat and its complete action record.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setHistoryOpen(true)}
                    className="h-9 shrink-0 rounded-lg border px-3 text-[11px] font-semibold"
                  >
                    View all actions
                  </button>
                </header>
                {streams.length ? (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {streams.map(stream => {
                      const frame = latestFrame(stream);
                      const src = frame ? getVisualFrameAssetPath(frame) : null;
                      return (
                        <button
                          key={stream.streamId}
                          type="button"
                          onClick={() =>
                            void openStreamAuditTarget({
                              stream,
                              agentId: chat.agentId,
                              sessionId: chat.sessionId,
                              deviceId: chat.deviceId,
                              onOpening: () => setNotice('Opening tab or window…'),
                              onOpenFrames: () => {
                                setNotice(null);
                                setOpen(false);
                                setActivityStream(stream);
                              },
                              onFocused: () => {
                                setNotice(null);
                                setOpen(false);
                                setActivityStream(current =>
                                  current?.streamId === stream.streamId ? null : current
                                );
                              },
                              onOpenHistory: () => setHistoryOpen(true),
                              onError: message => setNotice(message),
                            })
                          }
                          className="overflow-hidden rounded-xl border bg-neutral-50 text-left"
                        >
                          <div className="flex aspect-video items-center justify-center overflow-hidden bg-neutral-100">
                            {src ? (
                              <SecureImage
                                src={src}
                                alt={stream.displayName || stream.appName || 'Audit stream'}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <ImageIcon className="h-5 w-5 text-neutral-400" />
                            )}
                          </div>
                          <div className="px-3 py-2">
                            <div className="truncate text-xs font-semibold">
                              {stream.displayName ||
                                stream.appName ||
                                stream.windowName ||
                                'Live stream'}
                            </div>
                            <div className="text-[10px] text-neutral-500">
                              {stream.frames?.length ?? 0} captured frames
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="rounded-xl border border-dashed p-10 text-center text-xs text-neutral-500">
                    No live-stream captures yet.
                  </div>
                )}
              </div>
            ) : null}
            {tab === 'models' ? (
              <div className="space-y-4">
                <header>
                  <h3 className="text-sm font-semibold">Employee models</h3>
                  <p className="mt-1 text-[11px] text-neutral-500">
                    Choose the provider and model used for new runs.
                  </p>
                </header>
                <div className="rounded-xl border p-4">
                  <ProviderModelSelector appearance="light" agentId={chat.agentId} provider={provider} model={model}
                    disabled={busy || nativeModels === null || !config}
                    connectionId={connectionId} onConnectionChange={accountSelectionSupported ? setConnectionId : undefined} onValidityChange={setModelsValid}
                    useModelProxy={useModelProxy} onModelProxyChange={nativeModels ? setUseModelProxy : undefined}
                    onChange={(nextProvider, nextModel) => { setProvider(nextProvider); setModel(nextModel); }} />
                  <button
                    type="button"
                    disabled={
                      busy || !modelsValid || !config || nativeModels === null || !model || (model === config?.model && provider === config?.provider && connectionId === (config?.connectionId ?? null) && useModelProxy === (config?.useModelProxy === true))
                    }
                    onClick={() =>
                      void saveConfig(
                        { provider, model, connectionId, ...(nativeModels ? { useModelProxy } : {}) },
                        'Model saved. New runs will use this model.'
                      )
                    }
                    className="mt-3 h-9 rounded-lg bg-neutral-950 px-3 text-[11px] font-semibold text-white disabled:opacity-40"
                  >
                    Save model
                  </button>
                </div>
              </div>
            ) : null}
            {tab === 'permissions' ? (
              <div className="space-y-4">
                <header>
                  <h3 className="text-sm font-semibold">Employee permissions</h3>
                  <p className="mt-1 text-[11px] text-neutral-500">
                    Capabilities available to this employee.
                  </p>
                </header>
                <div className="rounded-xl border p-4">
                  <div className="text-xs font-semibold">Available tools</div>
                  {config?.toolIds?.length ? (
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {config.toolIds.map(id => (
                        <span
                          key={id}
                          className="rounded-full bg-neutral-100 px-2.5 py-1 text-[10px]"
                        >
                          {id}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="mt-2 text-[11px] text-neutral-500">
                      No explicit tool permissions are configured.
                    </p>
                  )}
                </div>
              </div>
            ) : null}
            {tab === 'approvals' ? (
              <div className="space-y-4">
                <header>
                  <h3 className="text-sm font-semibold">Approval method</h3>
                  <p className="mt-1 text-[11px] text-neutral-500">
                    Choose when actions in this chat ask for your approval.
                  </p>
                </header>
                {[
                  {
                    value: 'intelligent' as const,
                    title: 'Smart approval',
                    description: 'Ask only for risky actions.',
                  },
                  {
                    value: 'read_only' as const,
                    title: 'Auto-approve read-only actions',
                    description: 'Ask for every action that is not read-only.',
                  },
                  {
                    value: 'all' as const,
                    title: 'Manually approve all actions',
                    description: 'Ask for every action.',
                  },
                ].map(option => (
                  <button
                    key={option.title}
                    type="button"
                    onClick={() => setApprovalMode(option.value)}
                    disabled={busy}
                    aria-pressed={approvalMode === option.value}
                    className={`flex w-full gap-3 rounded-xl border p-4 text-left ${approvalMode === option.value ? 'border-neutral-950 bg-neutral-50' : 'border-neutral-200'}`}
                  >
                    <span
                      className={`mt-0.5 flex h-4 w-4 items-center justify-center rounded-full border ${approvalMode === option.value ? 'border-neutral-950 bg-neutral-950 text-white' : ''}`}
                    >
                      {approvalMode === option.value ? <Check className="h-2.5 w-2.5" /> : null}
                    </span>
                    <span>
                      <span className="block text-xs font-semibold">{option.title}</span>
                      <span className="mt-1 block text-[11px] text-neutral-500">
                        {option.description}
                      </span>
                    </span>
                  </button>
                ))}
                <button
                  type="button"
                  disabled={busy || approvalMode === savedApprovalMode}
                  onClick={() => void saveApprovalMode()}
                  className="flex h-10 items-center gap-2 rounded-lg bg-neutral-950 px-4 text-xs font-semibold text-white disabled:opacity-40"
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Save approval method
                </button>
              </div>
            ) : null}
          </section>
        </div>
      </Dialog>
      <ActionHistory open={historyOpen} onClose={() => setHistoryOpen(false)} items={actions} />
      <ActivityStreamDialog
        isOpen={activityStream != null}
        stream={activityStream}
        sessionId={chat.sessionId}
        agentId={chat.agentId}
        deviceId={chat.deviceId}
        interactionBlocked
        onClose={() => setActivityStream(null)}
      />
    </>
  );
}
