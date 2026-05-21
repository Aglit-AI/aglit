import type { Task, TaskTrigger, UpdateTaskRequest } from '@/hooks/useTasks';
import { useUpdateTask } from '@/hooks/useTasks';
import { useToast } from '@/hooks/useToast';
import { useTypedTranslation } from '@/i18n';
import { useAgentStore } from '@/stores/agentStore';

import { type ReactNode, useEffect, useMemo, useState } from 'react';

import type {
  TaskSequenceGraph,
  TimeBasedTaskFrequency,
  TimeBasedTrigger,
  ToolActionNode,
} from '@aglit-ai/types';
import { CalendarClock, RefreshCw, Save, Sparkles, Wrench } from 'lucide-react';

import { Dialog } from '../Dialog';
import {
  SettingsSectionShell,
  type SettingsSectionShellItem,
} from '../settings/SettingsSectionShell';

type HomeTaskSettingsSectionKey = 'details' | 'trigger' | 'action';
type ActionMode = 'send_message' | 'call_tool' | 'execute_app_js';

interface HomeTaskSettingsDialogProps {
  task: Task | null;
  isOpen: boolean;
  onClose: () => void;
}

const inputClassName =
  'w-full rounded-2xl border border-slate-700/70 bg-slate-950/70 px-4 py-3 text-[13px] text-slate-100 outline-none transition placeholder:text-slate-500 focus:border-sky-400/60';
const textareaClassName = `${inputClassName} min-h-[120px] resize-y`;
const primaryButtonClassName =
  'inline-flex items-center justify-center gap-2 rounded-xl border border-sky-300/30 bg-gradient-to-r from-sky-400 via-blue-400 to-cyan-300 px-3 py-2 text-[13px] font-semibold text-slate-950 shadow-[0_16px_30px_-20px_rgba(125,211,252,0.85)] transition hover:from-sky-300 hover:via-blue-300 hover:to-cyan-200 disabled:cursor-not-allowed disabled:opacity-50';
const mutedButtonClassName =
  'inline-flex items-center justify-center gap-2 rounded-xl border border-slate-700/70 bg-slate-900/70 px-3 py-2 text-[13px] font-medium text-slate-200 transition hover:border-slate-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-50';

const sectionItems: SettingsSectionShellItem[] = [
  {
    id: 'details',
    label: 'Details',
    description: '',
    Icon: Sparkles,
  },
  {
    id: 'trigger',
    label: 'Trigger',
    description: '',
    Icon: CalendarClock,
  },
  {
    id: 'action',
    label: 'Action',
    description: '',
    Icon: Wrench,
  },
];

const defaultTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Los_Angeles';

type UpdateTaskTrigger = NonNullable<UpdateTaskRequest['trigger']>[number];
type UpdateTaskEmailTrigger = Extract<UpdateTaskTrigger, { type: 'email' }>;

const createDefaultTimeTrigger = (): TimeBasedTrigger => ({
  type: 'time',
  frequency: 'daily',
  startDate: new Date().toISOString().slice(0, 10),
  timeOfDay: '06:00',
  timezone: defaultTimezone,
  runOnNextAvailability: true,
});

const parseJsonRecord = (raw: string, fallback: Record<string, unknown> = {}) => {
  const trimmed = raw.trim();
  if (!trimmed) {
    return fallback;
  }
  const parsed = JSON.parse(trimmed);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Arguments must be a JSON object.');
  }
  return parsed as Record<string, unknown>;
};

const parseActionMode = (task: Task | null): ActionMode => {
  const node = task?.sequence?.tool as ToolActionNode | undefined;
  const toolId = node?.config?.toolId;
  const action =
    typeof node?.config?.arguments?.action === 'string'
      ? String(node.config.arguments.action).trim().toLowerCase()
      : '';

  if (toolId === 'p1_chat' && action === 'send_message') {
    return 'send_message';
  }
  if (toolId === 'p1_system' && action === 'execute_app_js') {
    return 'execute_app_js';
  }
  return 'call_tool';
};

const normalizePreservedEmailTriggers = (triggers: TaskTrigger[]): UpdateTaskEmailTrigger[] =>
  triggers
    .filter(
      (trigger): trigger is Extract<TaskTrigger, { type: 'email' }> => trigger.type === 'email'
    )
    .map(trigger => {
      const normalized = {
        type: 'email',
        provider: 'gmail',
        ...(typeof trigger.mailbox === 'string' ? { mailbox: trigger.mailbox } : {}),
        ...(typeof trigger.from === 'string' ? { from: trigger.from } : {}),
        ...(typeof trigger.to === 'string' ? { to: trigger.to } : {}),
        ...(Array.isArray(trigger.allowedFromEmailPatterns)
          ? { allowedFromEmailPatterns: trigger.allowedFromEmailPatterns }
          : {}),
        ...(Array.isArray(trigger.allowedToEmailPatterns)
          ? { allowedToEmailPatterns: trigger.allowedToEmailPatterns }
          : {}),
        ...(typeof trigger.subjectIncludes === 'string'
          ? { subjectIncludes: trigger.subjectIncludes }
          : {}),
        ...(typeof trigger.query === 'string' ? { query: trigger.query } : {}),
        allowPolicy: (trigger.allowPolicy ?? 'match_only') as NonNullable<
          UpdateTaskEmailTrigger['allowPolicy']
        >,
        ...(trigger.onDenied ? { onDenied: trigger.onDenied } : {}),
        ...(typeof trigger.consumeMessage === 'boolean'
          ? { consumeMessage: trigger.consumeMessage }
          : {}),
      } as UpdateTaskEmailTrigger;
      return normalized;
    });

function HomeDialogActions({
  onClose,
  onSave,
  saveDisabled,
  saving,
}: {
  onClose: () => void;
  onSave: () => void;
  saveDisabled?: boolean;
  saving?: boolean;
}) {
  const { t } = useTypedTranslation();

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <button type="button" onClick={onClose} className={mutedButtonClassName}>
        {t('common.action.cancel')}
      </button>
      <button
        type="button"
        onClick={onSave}
        disabled={Boolean(saveDisabled || saving)}
        className={primaryButtonClassName}
      >
        {saving ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
        {t('common.action.save')}
      </button>
    </div>
  );
}

function SectionIntro({ title, description }: { title: string; description: string }) {
  return (
    <div className="mb-5">
      <h2 className="text-base font-semibold text-slate-50">{title}</h2>
      <p className="mt-1 text-[13px] leading-5 text-slate-400">{description}</p>
    </div>
  );
}

function SectionCard({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="rounded-2xl border border-slate-800/75 bg-slate-950/55 p-4">
      <div className="mb-3">
        <h3 className="text-sm font-semibold text-slate-100">{title}</h3>
        {description ? <p className="mt-1 text-[12px] text-slate-400">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

export function HomeTaskSettingsDialog({ task, isOpen, onClose }: HomeTaskSettingsDialogProps) {
  const toast = useToast();
  const updateTask = useUpdateTask();
  const agents = useAgentStore(state => state.agents);
  const [activeSection, setActiveSection] = useState<HomeTaskSettingsSectionKey>('details');

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');

  const [timeTriggerEnabled, setTimeTriggerEnabled] = useState(false);
  const [timeFrequency, setTimeFrequency] = useState<TimeBasedTaskFrequency>('daily');
  const [startDate, setStartDate] = useState('');
  const [timeOfDay, setTimeOfDay] = useState('06:00');
  const [timezone, setTimezone] = useState(defaultTimezone);
  const [daysOfWeek, setDaysOfWeek] = useState('1,2,3,4,5');
  const [cronExpression, setCronExpression] = useState('');
  const [runOnNextAvailability, setRunOnNextAvailability] = useState(false);

  const [webhookEvents, setWebhookEvents] = useState('');
  const [scenarioId, setScenarioId] = useState('');
  const [scenarioInitialInput, setScenarioInitialInput] = useState('{}');

  const [actionMode, setActionMode] = useState<ActionMode>('send_message');
  const [chatAgentId, setChatAgentId] = useState('root-agent');
  const [chatMessage, setChatMessage] = useState('');
  const [toolId, setToolId] = useState('');
  const [toolArguments, setToolArguments] = useState('{}');
  const [appJsCode, setAppJsCode] = useState('');

  const visibleAgents = useMemo(
    () =>
      agents
        .filter(agent => !agent.hidden)
        .sort((left, right) => (left.name || left.id).localeCompare(right.name || right.id)),
    [agents]
  );

  useEffect(() => {
    if (!task) {
      return;
    }

    setActiveSection('details');
    setName(task.name ?? '');
    setDescription(task.description ?? '');

    const timeTrigger = task.trigger.find(trigger => trigger.type === 'time') as
      | TimeBasedTrigger
      | undefined;
    const webhookTriggers = task.trigger.filter(trigger => trigger.type === 'webhook') as Array<{
      eventType: string;
    }>;
    const scenarioTrigger = task.trigger.find(trigger => trigger.type === 'scenario') as
      | ({ scenarioId?: string; initialInput?: Record<string, unknown> } & TaskTrigger)
      | undefined;

    const defaultTimeTrigger = timeTrigger ?? createDefaultTimeTrigger();
    setTimeTriggerEnabled(Boolean(timeTrigger));
    setTimeFrequency(defaultTimeTrigger.frequency);
    setStartDate(defaultTimeTrigger.startDate);
    setTimeOfDay(defaultTimeTrigger.timeOfDay);
    setTimezone(defaultTimeTrigger.timezone || defaultTimezone);
    setDaysOfWeek((defaultTimeTrigger.daysOfWeek ?? []).join(','));
    setCronExpression(defaultTimeTrigger.cronExpression ?? '');
    setRunOnNextAvailability(defaultTimeTrigger.runOnNextAvailability === true);

    setWebhookEvents(webhookTriggers.map(trigger => trigger.eventType).join('\n'));
    setScenarioId(
      typeof scenarioTrigger?.scenarioId === 'string' ? scenarioTrigger.scenarioId : ''
    );
    setScenarioInitialInput(
      JSON.stringify((scenarioTrigger?.initialInput as Record<string, unknown>) ?? {}, null, 2)
    );

    const node = task.sequence.tool as ToolActionNode | undefined;
    const mode = parseActionMode(task);
    const nodeArgs = (node?.config?.arguments as Record<string, unknown> | undefined) ?? {};
    const nodeAgentId =
      typeof node?.config?.agentId === 'string' && node.config.agentId.trim().length > 0
        ? node.config.agentId.trim()
        : 'root-agent';
    setActionMode(mode);
    setChatAgentId(nodeAgentId);
    setChatMessage(typeof nodeArgs.message === 'string' ? nodeArgs.message : '');
    setToolId(typeof node?.config?.toolId === 'string' ? node.config.toolId : '');
    setToolArguments(JSON.stringify(nodeArgs, null, 2));
    setAppJsCode(typeof nodeArgs.code === 'string' ? nodeArgs.code : '');
  }, [task]);

  const handleSave = async () => {
    if (!task) {
      return;
    }

    try {
      const nextTriggers: UpdateTaskTrigger[] = [...normalizePreservedEmailTriggers(task.trigger)];
      if (timeTriggerEnabled) {
        nextTriggers.push({
          type: 'time',
          frequency: timeFrequency,
          startDate: startDate || new Date().toISOString().slice(0, 10),
          timeOfDay: timeOfDay || '06:00',
          timezone: timezone || defaultTimezone,
          ...(timeFrequency === 'weekly' && daysOfWeek.trim()
            ? {
                daysOfWeek: daysOfWeek
                  .split(',')
                  .map(value => Number.parseInt(value.trim(), 10))
                  .filter(value => Number.isInteger(value) && value >= 0 && value <= 6),
              }
            : {}),
          ...(timeFrequency === 'custom' && cronExpression.trim()
            ? { cronExpression: cronExpression.trim() }
            : {}),
          ...(runOnNextAvailability ? { runOnNextAvailability: true } : {}),
        });
      }

      for (const eventType of webhookEvents
        .split(/\r?\n/)
        .map(value => value.trim())
        .filter(Boolean)) {
        nextTriggers.push({ type: 'webhook', eventType });
      }

      if (scenarioId.trim()) {
        nextTriggers.push({
          type: 'scenario',
          scenarioId: scenarioId.trim(),
          initialInput: parseJsonRecord(scenarioInitialInput, {}),
        });
      }

      const currentNode = task.sequence.tool as ToolActionNode | undefined;
      let nextSequence: TaskSequenceGraph;
      if (actionMode === 'send_message') {
        nextSequence = {
          tool: {
            id: currentNode?.id ?? `call-tool-${task.id}`,
            type: 'call-tool',
            label: currentNode?.label ?? 'Create chat',
            description: 'Send a message to an agent.',
            config: {
              toolId: 'p1_chat',
              agentId: chatAgentId.trim() || 'root-agent',
              arguments: {
                action: 'send_message',
                message: chatMessage,
              },
            },
          },
        };
      } else if (actionMode === 'execute_app_js') {
        nextSequence = {
          tool: {
            id: currentNode?.id ?? `call-tool-${task.id}`,
            type: 'call-tool',
            label: currentNode?.label ?? 'Run app JS',
            description: 'Execute app JS for this task.',
            config: {
              toolId: 'p1_system',
              agentId: chatAgentId.trim() || 'root-agent',
              arguments: {
                action: 'execute_app_js',
                code: appJsCode,
                timeout: 30000,
              },
            },
          },
        };
      } else {
        nextSequence = {
          tool: {
            id: currentNode?.id ?? `call-tool-${task.id}`,
            type: 'call-tool',
            label: currentNode?.label,
            description: currentNode?.description,
            config: {
              toolId: toolId.trim(),
              agentId:
                chatAgentId.trim() ||
                (typeof currentNode?.config?.agentId === 'string'
                  ? currentNode.config.agentId
                  : 'root-agent'),
              arguments: parseJsonRecord(toolArguments, {}),
            },
          },
        };
      }

      const updates: UpdateTaskRequest = {
        name: name.trim() || task.name,
        description: description.trim() || undefined,
        trigger: nextTriggers,
        sequence: nextSequence,
      };

      await updateTask.mutateAsync({ taskId: task.id, updates });
      toast.success('Task updated.');
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to update task.');
    }
  };

  const detailsContent = (
    <div className="space-y-5">
      <SectionIntro
        title="Details"
        description="Update the task name and description shown on the dashboard."
      />
      <SectionCard title="Name">
        <input
          value={name}
          onChange={event => setName(event.target.value)}
          className={inputClassName}
        />
      </SectionCard>
      <SectionCard title="Description">
        <textarea
          value={description}
          onChange={event => setDescription(event.target.value)}
          className={textareaClassName}
          placeholder="Describe what this task does."
        />
      </SectionCard>
    </div>
  );

  const triggerContent = (
    <div className="space-y-5">
      <SectionIntro
        title="Trigger"
        description="Configure when this task runs: scheduled, webhook, or scenario."
      />
      <SectionCard
        title="Scheduled"
        description="Set a time-based schedule. Optionally catch up missed runs when this laptop is available again."
      >
        <div className="space-y-3">
          <label className="flex items-center gap-2 text-[13px] text-slate-200">
            <input
              type="checkbox"
              checked={timeTriggerEnabled}
              onChange={event => setTimeTriggerEnabled(event.target.checked)}
              className="h-4 w-4 rounded border-slate-500/80 bg-slate-900/55 text-sky-400"
            />
            Enable scheduled runs
          </label>
          {timeTriggerEnabled ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <select
                  value={timeFrequency}
                  onChange={event => setTimeFrequency(event.target.value as TimeBasedTaskFrequency)}
                  className={inputClassName}
                >
                  <option value="once">Once</option>
                  <option value="hourly">Hourly</option>
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                  <option value="custom">Custom cron</option>
                </select>
                <input
                  type="date"
                  value={startDate}
                  onChange={event => setStartDate(event.target.value)}
                  className={inputClassName}
                />
                <input
                  type="time"
                  value={timeOfDay}
                  onChange={event => setTimeOfDay(event.target.value)}
                  className={inputClassName}
                />
                <input
                  value={timezone}
                  onChange={event => setTimezone(event.target.value)}
                  className={inputClassName}
                  placeholder="America/Los_Angeles"
                />
                {timeFrequency === 'weekly' ? (
                  <input
                    value={daysOfWeek}
                    onChange={event => setDaysOfWeek(event.target.value)}
                    className={inputClassName}
                    placeholder="0,1,2"
                  />
                ) : null}
                {timeFrequency === 'custom' ? (
                  <input
                    value={cronExpression}
                    onChange={event => setCronExpression(event.target.value)}
                    className={inputClassName}
                    placeholder="0 6 * * *"
                  />
                ) : null}
              </div>
              <label className="flex items-center gap-2 text-[13px] text-slate-200">
                <input
                  type="checkbox"
                  checked={runOnNextAvailability}
                  onChange={event => setRunOnNextAvailability(event.target.checked)}
                  className="h-4 w-4 rounded border-slate-500/80 bg-slate-900/55 text-sky-400"
                />
                Run missed schedules next time this laptop is available
              </label>
            </>
          ) : null}
        </div>
      </SectionCard>
      <SectionCard title="Webhook" description="Enter one webhook event type per line.">
        <textarea
          value={webhookEvents}
          onChange={event => setWebhookEvents(event.target.value)}
          className={textareaClassName}
          placeholder="order.created&#10;calendar.event.updated"
        />
      </SectionCard>
      <SectionCard
        title="Scenario"
        description="Set a scenario id and optional initial input payload."
      >
        <div className="space-y-3">
          <input
            value={scenarioId}
            onChange={event => setScenarioId(event.target.value)}
            className={inputClassName}
            placeholder="scenario-id"
          />
          <textarea
            value={scenarioInitialInput}
            onChange={event => setScenarioInitialInput(event.target.value)}
            className={textareaClassName}
            placeholder={`{\n  "foo": "bar"\n}`}
          />
        </div>
      </SectionCard>
    </div>
  );

  const actionContent = (
    <div className="space-y-5">
      <SectionIntro title="Action" description="Choose how this task executes when it runs." />
      <SectionCard title="Execution type">
        <div className="grid gap-2 sm:grid-cols-3">
          {[
            ['send_message', 'Send message'],
            ['call_tool', 'Call tool'],
            ['execute_app_js', 'Run app JS'],
          ].map(([value, label]) => {
            const selected = actionMode === value;
            return (
              <button
                key={value}
                type="button"
                onClick={() => setActionMode(value as ActionMode)}
                className={`rounded-2xl border px-3 py-3 text-left text-[13px] transition ${
                  selected
                    ? 'border-sky-400/60 bg-sky-500/12 text-sky-100'
                    : 'border-slate-800/80 bg-slate-950/55 text-slate-300 hover:border-slate-700 hover:text-white'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </SectionCard>
      {actionMode === 'send_message' ? (
        <SectionCard title="Send message" description="Choose the agent and message to send.">
          <div className="space-y-3">
            <select
              value={chatAgentId}
              onChange={event => setChatAgentId(event.target.value)}
              className={inputClassName}
            >
              {visibleAgents.map(agent => (
                <option key={agent.id} value={agent.id}>
                  {agent.name || agent.id}
                </option>
              ))}
            </select>
            <textarea
              value={chatMessage}
              onChange={event => setChatMessage(event.target.value)}
              className={textareaClassName}
              placeholder="What should the agent do?"
            />
          </div>
        </SectionCard>
      ) : null}
      {actionMode === 'call_tool' ? (
        <SectionCard title="Call tool" description="Set the tool id and JSON arguments.">
          <div className="space-y-3">
            <input
              value={toolId}
              onChange={event => setToolId(event.target.value)}
              className={inputClassName}
              placeholder="p1_browser"
            />
            <textarea
              value={toolArguments}
              onChange={event => setToolArguments(event.target.value)}
              className={textareaClassName}
              placeholder={`{\n  "action": "navigate"\n}`}
            />
          </div>
        </SectionCard>
      ) : null}
      {actionMode === 'execute_app_js' ? (
        <SectionCard title="Run app JS" description="Edit the code executed by this task.">
          <textarea
            value={appJsCode}
            onChange={event => setAppJsCode(event.target.value)}
            className={textareaClassName}
            placeholder="return { success: true };"
          />
        </SectionCard>
      ) : null}
    </div>
  );

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      maxWidth="6xl"
      showCloseButton={false}
      headerContent={null}
      contentClassName="p-0"
      contentScrollable={false}
    >
      <SettingsSectionShell
        activeItemId={activeSection}
        items={sectionItems}
        onItemSelect={itemId => setActiveSection(itemId as HomeTaskSettingsSectionKey)}
        onClose={onClose}
        footer={
          <HomeDialogActions
            onClose={onClose}
            onSave={() => void handleSave()}
            saveDisabled={!task || !name.trim()}
            saving={updateTask.isPending}
          />
        }
      >
        {activeSection === 'details'
          ? detailsContent
          : activeSection === 'trigger'
            ? triggerContent
            : actionContent}
      </SettingsSectionShell>
    </Dialog>
  );
}
