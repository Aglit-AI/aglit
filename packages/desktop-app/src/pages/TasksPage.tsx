import React from 'react';

import type { P1ChatConversationSummary } from '@aglit-ai/types';
import { buildRemoteBrowserRoutePath } from '@aglit-ai/types';
import { ChevronLeft, ChevronRight, Filter, Grid3X3, ListFilter, Plus, Search } from 'lucide-react';

import type { RemoteHeaderDeviceOption } from '../components/aglit/RemoteDeviceSelector';
import { RemoteWorkspaceDeviceSelector } from '../components/aglit/RemoteWorkspaceDeviceSelector';
import { RemoteWorkspaceHeader } from '../components/aglit/RemoteWorkspaceHeader';
import {
  type AglitWorkspace,
  deriveWorkspaceTaskIdPrefix,
  isDefaultWorkspace,
} from '../components/aglit/aglitWorkspaceModel';
import { TaskBoardPanel, buildTaskIssueKeyMap } from '../components/tasks/TaskBoardPanel';
import { TaskListPanel } from '../components/tasks/TaskListPanel';
import { type TaskStatusBucket, getTaskStatusBucket } from '../components/tasks/taskStatus';
import { buildRemoteAccessViewPath } from '../config/api';
import { useRemoteWorkspaceSelection } from '../hooks/useRemoteWorkspaceSelection';
import { type Task as UITask, useTasks } from '../hooks/useTasks';
import { usePageStore } from '../stores/pageStore';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useSessionHistoryStore } from '../stores/sessionHistoryStore';
import { useTasksSurfaceStore } from '../stores/tasksSurfaceStore';
import type { TasksSurfaceView } from '../stores/tasksSurfaceStore';
import { matchesWorkspace, resolveManagedTaskSource } from '../utils/aglitWorkspace';
import { navigateToRemoteScopedChatSession } from '../utils/remoteScopedNavigation';

const getSummaryContext = (summary: P1ChatConversationSummary): Record<string, unknown> | null =>
  summary.sessionContext && typeof summary.sessionContext === 'object'
    ? (summary.sessionContext as Record<string, unknown>)
    : null;

const getTaskAgentId = (task: UITask, fallbackAgentId: string): string => {
  const directAgentId = (task as Record<string, unknown>).agentId;
  if (typeof directAgentId === 'string' && directAgentId.trim().length > 0) {
    return directAgentId.trim();
  }
  const sequence = (task as Record<string, unknown>).sequence;
  const nodes =
    sequence &&
    typeof sequence === 'object' &&
    Array.isArray((sequence as { nodes?: unknown }).nodes)
      ? ((sequence as { nodes: unknown[] }).nodes as Record<string, unknown>[])
      : [];
  for (const node of nodes) {
    const config = node.config;
    if (config && typeof config === 'object') {
      const agentId = (config as Record<string, unknown>).agentId;
      if (typeof agentId === 'string' && agentId.trim().length > 0) {
        return agentId.trim();
      }
    }
  }
  return fallbackAgentId;
};

const taskStatusToSummaryStatus = (task: UITask): P1ChatConversationSummary['status'] => {
  if (task.status === 'paused') {
    return 'paused';
  }
  return task.status === 'draft' ? 'completed' : 'active';
};

const taskToSummary = (
  task: UITask,
  options: {
    fallbackAgentId: string;
    fallbackAgentName: string;
  }
): P1ChatConversationSummary => {
  const updatedAt = task.updatedAt || task.lastRunAt || task.createdAt || new Date().toISOString();
  const previewText = task.description?.trim() || task.preview?.subtitle?.trim() || '';
  const taskRecord = task as Record<string, unknown>;
  const ticketId =
    typeof taskRecord.ticketId === 'string' && taskRecord.ticketId.trim()
      ? taskRecord.ticketId.trim()
      : undefined;
  const ticketNumber =
    typeof taskRecord.ticketNumber === 'number' && Number.isInteger(taskRecord.ticketNumber)
      ? taskRecord.ticketNumber
      : undefined;
  const workspaceId =
    typeof taskRecord.workspaceId === 'string' && taskRecord.workspaceId.trim()
      ? taskRecord.workspaceId.trim()
      : undefined;
  const chatSessionId =
    typeof taskRecord.chatSessionId === 'string' && taskRecord.chatSessionId.trim()
      ? taskRecord.chatSessionId.trim()
      : undefined;
  const parentTaskId =
    typeof taskRecord.parentTaskId === 'string' && taskRecord.parentTaskId.trim()
      ? taskRecord.parentTaskId.trim()
      : undefined;
  const blockedByTaskIds = Array.isArray(taskRecord.blockedByTaskIds)
    ? taskRecord.blockedByTaskIds
        .map(value => (typeof value === 'string' ? value.trim() : ''))
        .filter(Boolean)
    : [];
  return {
    id: task.id,
    agentId: getTaskAgentId(task, options.fallbackAgentId),
    agentName: options.fallbackAgentName,
    title: task.name || task.preview?.title || task.id,
    lastActivity: updatedAt,
    messageCount: 0,
    toolExecutionCount: 0,
    hasErrors: false,
    hasPendingApproval: false,
    preview: previewText,
    status: taskStatusToSummaryStatus(task),
    sessionContext: {
      taskId: task.id,
      ...(ticketId ? { ticketId } : {}),
      ...(ticketNumber ? { ticketNumber } : {}),
      ...(workspaceId ? { workspaceId } : {}),
      ...(chatSessionId ? { chatSessionId } : {}),
      task,
      status: task.status,
      trigger: task.trigger,
      recentPreviewFirstMessage: previewText,
      recentPreviewLatestMessage: task.preview?.subtitle || previewText,
      recentPreviewLatestKind: task.status === 'draft' ? 'draft_task' : 'task_definition',
      isRecurring: Array.isArray(task.trigger) && task.trigger.length > 0,
      ...(parentTaskId ? { parentTaskId } : {}),
      ...(blockedByTaskIds.length > 0 ? { blockedByTaskIds } : {}),
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    } as P1ChatConversationSummary['sessionContext'],
  };
};

const summaryMatchesSearch = (summary: P1ChatConversationSummary, query: string): boolean => {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) {
    return true;
  }
  const context = getSummaryContext(summary);
  const searchable = [
    summary.id,
    summary.title,
    summary.agentId,
    summary.agentName,
    summary.preview,
    typeof context?.recentPreviewFirstMessage === 'string' ? context.recentPreviewFirstMessage : '',
    typeof context?.recentPreviewLatestMessage === 'string'
      ? context.recentPreviewLatestMessage
      : '',
  ]
    .filter((value): value is string => typeof value === 'string')
    .join(' ')
    .toLowerCase();
  return searchable.includes(normalizedQuery);
};

const getSummaryWorkspaceId = (summary: P1ChatConversationSummary): string => {
  const context = getSummaryContext(summary);
  const workspaceId = context?.workspaceId;
  return typeof workspaceId === 'string' ? workspaceId.trim() : '';
};

const summaryMatchesWorkspace = (
  summary: P1ChatConversationSummary,
  selectedWorkspace: AglitWorkspace
): boolean => {
  const context = getSummaryContext(summary);
  const contextTaskSource = resolveManagedTaskSource(context?.task);
  if (contextTaskSource) {
    return matchesWorkspace(contextTaskSource, selectedWorkspace);
  }

  const workspaceId = getSummaryWorkspaceId(summary);
  if (workspaceId) {
    return !isDefaultWorkspace(selectedWorkspace) && workspaceId === selectedWorkspace.id;
  }

  return isDefaultWorkspace(selectedWorkspace);
};

const startOfWeek = (date: Date): Date => {
  const result = new Date(date);
  result.setHours(0, 0, 0, 0);
  const day = result.getDay();
  result.setDate(result.getDate() - day);
  return result;
};

const addWeeks = (date: Date, weeks: number): Date => {
  const result = new Date(date);
  result.setDate(result.getDate() + weeks * 7);
  return result;
};

const getSummaryActivityMs = (summary: P1ChatConversationSummary): number => {
  const parsed = summary.lastActivity ? Date.parse(String(summary.lastActivity)) : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
};

const getSummaryWeekStartMs = (summary: P1ChatConversationSummary): number | null => {
  const activityMs = getSummaryActivityMs(summary);
  return activityMs > 0 ? startOfWeek(new Date(activityMs)).getTime() : null;
};

const formatWeekRange = (weekStartMs: number): string => {
  const start = new Date(weekStartMs);
  const end = addWeeks(start, 1);
  end.setDate(end.getDate() - 1);
  const sameYear = start.getFullYear() === end.getFullYear();
  const formatter = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
  const endFormatter = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  return `${formatter.format(start)} - ${endFormatter.format(end)}`;
};

type TaskStatusFilter = 'all' | TaskStatusBucket;

const TASK_STATUS_FILTER_OPTIONS: Array<{ id: TaskStatusFilter; label: string }> = [
  { id: 'all', label: 'All statuses' },
  { id: 'in-progress', label: 'In progress' },
  { id: 'blocked', label: 'Blocked' },
  { id: 'not-started', label: 'Not started' },
  { id: 'done', label: 'Completed' },
  { id: 'recurring', label: 'Recurring' },
];

export const TasksPage = React.memo(function TasksPage() {
  const tasksView = useTasksSurfaceStore(state => state.view);
  const setTasksView = useTasksSurfaceStore(state => state.setView);
  const focusedTaskId = useTasksSurfaceStore(state => state.focusedTaskId);
  const setFocusedTaskId = useTasksSurfaceStore(state => state.setFocusedTaskId);
  const hydrateTasksViewFromLocation = useTasksSurfaceStore(state => state.hydrateFromLocation);
  const setCurrentView = usePageStore(state => state.setCurrentView);
  const pendingTaskNavigation = usePageStore(state => state.pendingTaskNavigation);
  const consumeTaskNavigation = usePageStore(state => state.consumeTaskNavigation);
  const remoteHeaderDevices = useRemoteBootstrapStore(state => state.remoteHeaderDevices);
  const onRefreshRemoteHeaderDevices = useRemoteBootstrapStore(
    state => state.onRefreshRemoteHeaderDevices
  );
  const onSelectRemoteHeaderDevice = useRemoteBootstrapStore(
    state => state.onSelectRemoteHeaderDevice
  );
  const onDeleteRemoteHeaderDevice = useRemoteBootstrapStore(
    state => state.onDeleteRemoteHeaderDevice
  );
  const onSelectRemoteHeaderWorkspace = useRemoteBootstrapStore(
    state => state.onSelectRemoteHeaderWorkspace
  );
  const replaceRemoteRoute = useRemoteRouteStore(state => state.replaceRoute);
  const taskSummaries = useSessionHistoryStore(state => state.summaries);
  const sessionTasksLoading = useSessionHistoryStore(state => state.loading);
  const {
    selectedWorkspace,
    refreshWorkspaces,
    refreshing,
    setSelectedWorkspaceId,
    headerWorkspaces,
    selectedHeaderWorkspaceId,
    workspaceId: selectedWorkspaceTaskScopeId,
    deviceId: taskDeviceId,
    primaryAgentId: taskAgentId,
    primaryAgentName,
    isRemoteScopedPage,
    isResolvingRoutedWorkspace,
  } = useRemoteWorkspaceSelection();
  const [taskSearch, setTaskSearch] = React.useState('');
  const currentWeekStartMs = React.useMemo(() => startOfWeek(new Date()).getTime(), []);
  const [selectedWeekStartMs, setSelectedWeekStartMs] = React.useState(currentWeekStartMs);
  const [userSelectedWeek, setUserSelectedWeek] = React.useState(false);
  const [taskStatusFilter, setTaskStatusFilter] = React.useState<TaskStatusFilter>('all');
  const tasksAgentName = primaryAgentName?.trim() || 'Aglit AI';

  React.useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const updateView = () => {
      hydrateTasksViewFromLocation();
    };
    window.addEventListener('popstate', updateView);
    window.addEventListener('aglit:remote-route-change', updateView as EventListener);
    return () => {
      window.removeEventListener('popstate', updateView);
      window.removeEventListener('aglit:remote-route-change', updateView as EventListener);
    };
  }, [hydrateTasksViewFromLocation]);

  React.useEffect(() => {
    if (!pendingTaskNavigation?.taskId) {
      return;
    }
    const taskNavigation = consumeTaskNavigation();
    if (taskNavigation?.taskId) {
      setFocusedTaskId(taskNavigation.taskId);
    }
  }, [consumeTaskNavigation, pendingTaskNavigation, setFocusedTaskId]);

  const fallbackHeaderDeviceId = taskDeviceId?.trim() || 'task-device';
  const headerSelectorDevices = React.useMemo<RemoteHeaderDeviceOption[]>(() => {
    if (remoteHeaderDevices.length > 0) {
      return [...remoteHeaderDevices];
    }
    return [
      {
        deviceId: fallbackHeaderDeviceId,
        deviceName:
          selectedWorkspace.primaryAssistantName?.trim() || selectedWorkspace.label || 'Aglit',
        platform: 'mac',
        enabled: true,
        isHealthy: true,
        registrationType: 'managed',
      },
    ];
  }, [
    fallbackHeaderDeviceId,
    remoteHeaderDevices,
    selectedWorkspace.label,
    selectedWorkspace.primaryAssistantName,
  ]);
  const headerSelectorSelectedDeviceId =
    taskDeviceId?.trim() || headerSelectorDevices[0]?.deviceId || fallbackHeaderDeviceId;
  const workspaceDeviceLabels = React.useMemo(
    () =>
      Object.fromEntries(
        headerWorkspaces.map(workspace => [
          workspace.id,
          workspace.primaryAssistantName?.trim() || workspace.label,
        ])
      ),
    [headerWorkspaces]
  );
  const workspaceDeviceDescriptions = React.useMemo(
    () =>
      Object.fromEntries(
        headerWorkspaces.map(workspace => [
          workspace.id,
          workspace.primaryAssistantShortDescription?.trim() || '',
        ])
      ),
    [headerWorkspaces]
  );
  const devicePreviewSrcs = React.useMemo(
    () =>
      Object.fromEntries(
        headerSelectorDevices
          .map(device => {
            const previewUrl =
              typeof device.lastDesktopFrameUrl === 'string'
                ? device.lastDesktopFrameUrl.trim()
                : '';
            return previewUrl ? [device.deviceId, previewUrl] : null;
          })
          .filter((entry): entry is [string, string] => entry !== null)
      ),
    [headerSelectorDevices]
  );
  const taskIssuePrefix = React.useMemo(
    () => deriveWorkspaceTaskIdPrefix(selectedWorkspace),
    [selectedWorkspace]
  );
  const remoteScopedAgentReady =
    !isRemoteScopedPage || Boolean(!isResolvingRoutedWorkspace && selectedWorkspaceTaskScopeId);
  const shouldLoadTasks = isRemoteScopedPage
    ? Boolean(remoteScopedAgentReady && taskAgentId && selectedWorkspaceTaskScopeId)
    : true;
  const tasksQuery = useTasks({
    enabled: shouldLoadTasks,
    live: true,
    workspaceId: selectedWorkspaceTaskScopeId,
    agentId: taskAgentId,
    deviceId: taskDeviceId,
  });
  const taskDefinitionSummaries = React.useMemo(() => {
    if (!shouldLoadTasks) {
      return [];
    }
    return (tasksQuery.data ?? []).map(task =>
      taskToSummary(task, {
        fallbackAgentId: taskAgentId,
        fallbackAgentName: primaryAgentName,
      })
    );
  }, [primaryAgentName, shouldLoadTasks, taskAgentId, tasksQuery.data]);
  const combinedTaskSummaries = React.useMemo(() => {
    const taskIdsWithDefinitions = new Set(taskDefinitionSummaries.map(summary => summary.id));
    const sessionSummaries = taskSummaries.filter(summary => {
      if (!summaryMatchesWorkspace(summary, selectedWorkspace)) {
        return false;
      }
      const context = getSummaryContext(summary);
      const taskId = typeof context?.taskId === 'string' ? context.taskId.trim() : '';
      return !taskId || !taskIdsWithDefinitions.has(taskId);
    });
    return [...taskDefinitionSummaries, ...sessionSummaries];
  }, [selectedWorkspace, taskDefinitionSummaries, taskSummaries]);
  const tasksLoading =
    tasksQuery.isLoading || (sessionTasksLoading && combinedTaskSummaries.length === 0);

  const handleTaskClick = React.useCallback(
    (summary: P1ChatConversationSummary) => {
      const context = getSummaryContext(summary);
      if (context?.task && (summary.messageCount ?? 0) === 0) {
        return;
      }
      const sessionId = summary.id?.trim();
      if (!sessionId) {
        return;
      }
      navigateToRemoteScopedChatSession(sessionId, {
        mode: 'text',
        agentId: summary.agentId?.trim() || undefined,
      });
      setCurrentView('new-chat');
    },
    [setCurrentView]
  );

  const newChatHref = React.useMemo(() => {
    const deviceId = taskDeviceId?.trim();
    const workspaceId = selectedWorkspaceTaskScopeId?.trim();
    if (deviceId && workspaceId) {
      return buildRemoteAccessViewPath(deviceId, workspaceId, {
        page: 'new-chat',
        sessionId: null,
      });
    }
    if (deviceId) {
      return buildRemoteBrowserRoutePath('deviceChat', { deviceId });
    }
    return '/';
  }, [selectedWorkspaceTaskScopeId, taskDeviceId]);
  const handleOpenNewChatPage = React.useCallback(() => {
    replaceRemoteRoute({
      view: 'new-chat',
      sessionId: null,
      mode: 'text',
      agentId: null,
    });
    setCurrentView('new-chat');
  }, [replaceRemoteRoute, setCurrentView]);
  const handleNewTask = React.useCallback(() => {
    handleOpenNewChatPage();
  }, [handleOpenNewChatPage]);
  const tasksBoardHref = React.useMemo(() => {
    const deviceId = taskDeviceId?.trim();
    const workspaceId = selectedWorkspaceTaskScopeId?.trim();
    if (deviceId && workspaceId) {
      return buildRemoteAccessViewPath(deviceId, workspaceId, {
        page: 'tasks',
        sessionId: null,
      });
    }
    if (deviceId) {
      return buildRemoteBrowserRoutePath('deviceTasks', { deviceId });
    }
    return '/tasks';
  }, [selectedWorkspaceTaskScopeId, taskDeviceId]);
  const tasksListHref = React.useMemo(
    () => `${tasksBoardHref}${tasksBoardHref.includes('?') ? '&' : '?'}view=list`,
    [tasksBoardHref]
  );
  const filteredTaskSummaries = React.useMemo(
    () => combinedTaskSummaries.filter(summary => summaryMatchesSearch(summary, taskSearch)),
    [combinedTaskSummaries, taskSearch]
  );
  const availableWeekStarts = React.useMemo(() => {
    const starts = new Set<number>();
    for (const summary of filteredTaskSummaries) {
      const weekStart = getSummaryWeekStartMs(summary);
      if (weekStart != null) {
        starts.add(weekStart);
      }
    }
    return Array.from(starts).sort((a, b) => a - b);
  }, [filteredTaskSummaries]);
  React.useEffect(() => {
    if (userSelectedWeek) {
      return;
    }
    if (availableWeekStarts.includes(currentWeekStartMs)) {
      setSelectedWeekStartMs(currentWeekStartMs);
      return;
    }
    const latestWeek = availableWeekStarts[availableWeekStarts.length - 1];
    if (latestWeek != null) {
      setSelectedWeekStartMs(latestWeek);
    }
  }, [availableWeekStarts, currentWeekStartMs, userSelectedWeek]);
  const selectedWeekEndMs = React.useMemo(
    () => addWeeks(new Date(selectedWeekStartMs), 1).getTime(),
    [selectedWeekStartMs]
  );
  const selectedWeekTaskSummaries = React.useMemo(
    () =>
      filteredTaskSummaries.filter(summary => {
        const activityMs = getSummaryActivityMs(summary);
        return activityMs >= selectedWeekStartMs && activityMs < selectedWeekEndMs;
      }),
    [filteredTaskSummaries, selectedWeekEndMs, selectedWeekStartMs]
  );
  const issueKeyBySummaryId = React.useMemo(
    () => buildTaskIssueKeyMap(combinedTaskSummaries, taskIssuePrefix),
    [combinedTaskSummaries, taskIssuePrefix]
  );
  const statusFilteredTaskSummaries = React.useMemo(() => {
    if (taskStatusFilter === 'all') {
      return selectedWeekTaskSummaries;
    }
    return selectedWeekTaskSummaries.filter(
      summary =>
        getTaskStatusBucket(summary, {
          summaries: combinedTaskSummaries,
          issueKeyBySummaryId,
        }) === taskStatusFilter
    );
  }, [combinedTaskSummaries, issueKeyBySummaryId, selectedWeekTaskSummaries, taskStatusFilter]);
  const statusFilterCounts = React.useMemo(() => {
    const counts = new Map<TaskStatusFilter, number>([['all', selectedWeekTaskSummaries.length]]);
    for (const summary of selectedWeekTaskSummaries) {
      const bucket = getTaskStatusBucket(summary, {
        summaries: combinedTaskSummaries,
        issueKeyBySummaryId,
      });
      counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
    }
    return counts;
  }, [combinedTaskSummaries, issueKeyBySummaryId, selectedWeekTaskSummaries]);
  const previousTaskWeekStart = React.useMemo(() => {
    const previous = availableWeekStarts.filter(weekStart => weekStart < selectedWeekStartMs);
    return previous[previous.length - 1] ?? null;
  }, [availableWeekStarts, selectedWeekStartMs]);
  const nextTaskWeekStart = React.useMemo(
    () => availableWeekStarts.find(weekStart => weekStart > selectedWeekStartMs) ?? null,
    [availableWeekStarts, selectedWeekStartMs]
  );
  const handleSelectWeek = React.useCallback((weekStart: number | null) => {
    if (weekStart == null) {
      return;
    }
    setUserSelectedWeek(true);
    setSelectedWeekStartMs(weekStart);
  }, []);
  const handleSelectCurrentWeek = React.useCallback(() => {
    setUserSelectedWeek(true);
    setSelectedWeekStartMs(currentWeekStartMs);
  }, [currentWeekStartMs]);
  const handleTasksViewChange = React.useCallback(
    (nextView: TasksSurfaceView) => {
      setTasksView(nextView);
      if (typeof window === 'undefined') {
        return;
      }
      const url = new URL(window.location.href);
      if (nextView === 'list') {
        url.searchParams.set('view', 'list');
      } else {
        url.searchParams.delete('view');
      }
      window.history.replaceState(
        window.history.state,
        '',
        `${url.pathname}${url.search}${url.hash}`
      );
    },
    [setTasksView]
  );
  const headerSelector = (
    <RemoteWorkspaceDeviceSelector
      devices={headerSelectorDevices}
      selectedDeviceId={headerSelectorSelectedDeviceId}
      onRefreshDevices={onRefreshRemoteHeaderDevices ?? undefined}
      onSelectDevice={deviceId => {
        onSelectRemoteHeaderDevice?.(deviceId);
      }}
      onDeleteDevice={deviceId => {
        void onDeleteRemoteHeaderDevice?.(deviceId);
      }}
      workspaces={headerWorkspaces}
      selectedWorkspaceId={selectedHeaderWorkspaceId}
      onSelectWorkspace={workspaceId => {
        onSelectRemoteHeaderWorkspace?.(workspaceId);
        setSelectedWorkspaceId(workspaceId, { selectionMode: 'auto' });
      }}
      onRefresh={refreshWorkspaces}
      refreshing={refreshing}
      flattenWorkspaces={true}
      workspaceDeviceLabels={workspaceDeviceLabels}
      workspaceDeviceDescriptions={workspaceDeviceDescriptions}
      devicePreviewSrcs={devicePreviewSrcs}
    />
  );

  return (
    <div className="aglit-new-chat-surface relative flex h-full min-h-full flex-col overflow-hidden text-neutral-950">
      <div className="aglit-new-chat-grain pointer-events-none fixed inset-0" />
      <div className="relative z-20 flex h-full min-h-0 w-full flex-col px-5 pb-5 pt-4 sm:px-7 sm:pb-7">
        <RemoteWorkspaceHeader
          selector={headerSelector}
          chatsOpen={false}
          tasksOpen={true}
          todoCount={0}
          chatMode="new"
          showChatToggle={false}
          onToggleTasks={() => undefined}
          tasksHref={tasksBoardHref}
          brandHref={newChatHref}
          onBrandClick={handleOpenNewChatPage}
          onNewChat={handleOpenNewChatPage}
          newChatHref={newChatHref}
          onNewTask={handleNewTask}
          newTaskHref={newChatHref}
        />
        <main className="relative flex min-h-0 flex-1 flex-col pt-4">
          <div className="flex shrink-0 flex-wrap items-end justify-between gap-4 pb-5">
            <div>
              <h1 className="text-[28px] font-semibold leading-8 text-neutral-950">Tasks</h1>
              <p className="mt-1 text-[15px] font-medium leading-6 text-slate-700">
                Track work across {tasksAgentName}. Manage recurring work, scheduled work, and ad
                hoc work.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => handleSelectWeek(previousTaskWeekStart)}
                disabled={previousTaskWeekStart == null}
                className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-neutral-200 bg-white text-neutral-700 shadow-sm transition hover:border-neutral-300 hover:bg-neutral-50 disabled:cursor-not-allowed disabled:border-neutral-100 disabled:bg-neutral-50 disabled:text-neutral-300 disabled:shadow-none"
                aria-label="Previous week"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={handleSelectCurrentWeek}
                className="inline-flex h-10 items-center gap-2 rounded-lg border border-neutral-200 bg-white px-3 text-sm font-semibold text-neutral-900 shadow-sm transition hover:border-neutral-300 hover:bg-neutral-50"
              >
                <span>This week</span>
              </button>
              <button
                type="button"
                onClick={() => handleSelectWeek(nextTaskWeekStart)}
                disabled={nextTaskWeekStart == null}
                className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-neutral-200 bg-white text-neutral-700 shadow-sm transition hover:border-neutral-300 hover:bg-neutral-50 disabled:cursor-not-allowed disabled:border-neutral-100 disabled:bg-neutral-50 disabled:text-neutral-300 disabled:shadow-none"
                aria-label="Next week"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
              <span className="px-2 text-sm font-medium text-slate-500">
                {formatWeekRange(selectedWeekStartMs)}
              </span>
              <label className="inline-flex h-10 min-w-[210px] items-center gap-2 rounded-lg border border-neutral-200 bg-white px-3 text-sm font-medium text-neutral-900 shadow-sm focus-within:ring-2 focus-within:ring-neutral-900/10">
                <Search className="h-4 w-4 text-neutral-500" aria-hidden="true" />
                <input
                  value={taskSearch}
                  onChange={event => setTaskSearch(event.target.value)}
                  placeholder="Search"
                  className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-neutral-400"
                  aria-label="Search tasks"
                />
              </label>
              <label className="inline-flex h-10 min-w-[152px] items-center gap-2 rounded-lg border border-neutral-200 bg-white px-3 text-sm font-semibold text-neutral-900 shadow-sm focus-within:ring-2 focus-within:ring-neutral-900/10">
                <Filter className="h-4 w-4" />
                <select
                  value={taskStatusFilter}
                  onChange={event => setTaskStatusFilter(event.target.value as TaskStatusFilter)}
                  className="min-w-0 flex-1 appearance-none bg-transparent text-sm outline-none"
                  aria-label="Filter tasks by status"
                >
                  {TASK_STATUS_FILTER_OPTIONS.map(option => {
                    const count = statusFilterCounts.get(option.id) ?? 0;
                    return (
                      <option key={option.id} value={option.id}>
                        {option.label} ({count})
                      </option>
                    );
                  })}
                </select>
              </label>
              <a
                href={tasksBoardHref}
                onClick={event => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
                    return;
                  }
                  event.preventDefault();
                  handleTasksViewChange('board');
                }}
                className={`inline-flex h-10 w-10 items-center justify-center rounded-lg shadow-sm transition ${
                  tasksView === 'board'
                    ? 'bg-neutral-950 text-white'
                    : 'border border-neutral-200 bg-white text-neutral-700 hover:border-neutral-300 hover:bg-neutral-50'
                }`}
                aria-label="Board view"
                aria-current={tasksView === 'board' ? 'page' : undefined}
              >
                <Grid3X3 className="h-4 w-4" />
              </a>
              <a
                href={tasksListHref}
                onClick={event => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
                    return;
                  }
                  event.preventDefault();
                  handleTasksViewChange('list');
                }}
                className={`inline-flex h-10 w-10 items-center justify-center rounded-lg shadow-sm transition ${
                  tasksView === 'list'
                    ? 'bg-neutral-950 text-white'
                    : 'border border-neutral-200 bg-white text-neutral-700 hover:border-neutral-300 hover:bg-neutral-50'
                }`}
                aria-label="List view"
                aria-current={tasksView === 'list' ? 'page' : undefined}
              >
                <ListFilter className="h-4 w-4" />
              </a>
              <button
                type="button"
                onClick={handleNewTask}
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-neutral-950 px-4 text-sm font-semibold text-white shadow-sm transition hover:bg-neutral-800"
              >
                <Plus className="h-4 w-4" />
                <span>New task</span>
              </button>
            </div>
          </div>
          <section className="relative min-h-0 flex-1 overflow-hidden">
            {tasksView === 'board' ? (
              <TaskBoardPanel
                issuePrefix={taskIssuePrefix}
                agentName={tasksAgentName}
                issueKeyBySummaryId={issueKeyBySummaryId}
                focusedTaskId={focusedTaskId}
                onTaskClick={handleTaskClick}
                summaries={statusFilteredTaskSummaries}
                dependencySummaries={combinedTaskSummaries}
                searchQuery=""
                showHeader={false}
              />
            ) : (
              <TaskListPanel
                focusedTaskId={focusedTaskId}
                onTaskClick={handleTaskClick}
                summaries={statusFilteredTaskSummaries}
                issuePrefix={taskIssuePrefix}
                issueKeyBySummaryId={issueKeyBySummaryId}
                loading={tasksLoading}
              />
            )}
          </section>
        </main>
      </div>
    </div>
  );
});
