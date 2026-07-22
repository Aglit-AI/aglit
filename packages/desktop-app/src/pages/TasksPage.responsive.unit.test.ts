import fs from 'node:fs';
import path from 'node:path';

const tasksPageSource = fs.readFileSync(path.resolve(__dirname, './TasksPage.tsx'), 'utf8');
const settingsDialogSource = fs.readFileSync(
  path.resolve(__dirname, '../components/settings/SettingsDialog.tsx'),
  'utf8'
);
const remoteHeaderSource = fs.readFileSync(
  path.resolve(__dirname, '../components/aglit/RemoteWorkspaceHeader.tsx'),
  'utf8'
);
const attachmentControlsSource = fs.readFileSync(
  path.resolve(__dirname, '../components/chat/shared/ChatAttachmentControls.tsx'),
  'utf8'
);
const taskReviewSummarySource = fs.readFileSync(
  path.resolve(__dirname, '../components/tasks/WorkspaceTaskReviewSummary.tsx'),
  'utf8'
);
const taskReviewStorageSource = fs.readFileSync(
  path.resolve(__dirname, '../utils/workspaceTaskReviewStorage.ts'),
  'utf8'
);
const taskToolSource = fs.readFileSync(
  path.resolve(
    __dirname,
    '../../api/src/services/tool/first-party-providers/system/tools/task-tool.ts'
  ),
  'utf8'
);
const indexCss = fs.readFileSync(path.resolve(__dirname, '../index.css'), 'utf8');

describe('TasksPage responsive controls', () => {
  it('collapses heading, search, and filter labels on small screens', () => {
    expect(tasksPageSource).toContain('className="hidden min-w-0 flex-1 sm:block"');
    expect(tasksPageSource).toContain(
      "aria-label={mobileTaskSearchOpen ? 'Close task search' : 'Search tasks'}"
    );
    expect(tasksPageSource).toContain('sm:hidden');
    expect(tasksPageSource).toContain('hidden h-10 min-w-[220px]');
    expect(tasksPageSource).not.toContain('aria-label="Filter tasks"');
    expect(tasksPageSource).not.toContain('setTaskFiltersOpen');
  });

  it('uses the selected date range and compact update controls on small screens', () => {
    expect(tasksPageSource).toContain(
      '<span className="sm:hidden">{formatWeekRange(selectedWeekStartMs)}</span>'
    );
    expect(tasksPageSource).toContain('<span className="hidden sm:inline">This week</span>');
    expect(taskReviewSummarySource).toContain(
      '<span className="hidden xl:inline">Get Update</span>'
    );
    expect(taskReviewSummarySource).toContain('title="Get task status update"');
    expect(tasksPageSource).toContain('data-mobile-task-update-button="true"');
    expect(tasksPageSource).toContain('reviewSummary={taskReviewSummary}');
    expect(tasksPageSource).not.toContain('mobileReviewSummary=');
    expect(tasksPageSource).toContain('onOpen={() => setTaskSummaryOpen(true)}');
    expect(tasksPageSource).toContain('void handleRefreshTaskSummary();');
    expect(tasksPageSource).toContain(
      "tasksView === 'board' ? 'Switch to list view' : 'Switch to board view'"
    );
    expect(tasksPageSource).not.toContain('aria-label="Board view"');
    expect(tasksPageSource).not.toContain('aria-label="List view"');
  });
  it('removes the task progress summary from the mobile layout', () => {
    expect(remoteHeaderSource).not.toContain('mobileReviewSummary');
    expect(remoteHeaderSource).toContain(
      'className="hidden min-w-0 items-center justify-center gap-2 lg:flex lg:flex-1"'
    );
    expect(remoteHeaderSource.match(/\{reviewSummary\}/g)).toHaveLength(1);
  });

  it('keeps notification settings in user settings instead of the Tasks toolbar', () => {
    expect(tasksPageSource).toContain(
      'aglit-tasks-actions flex min-w-0 flex-wrap items-center gap-1.5 sm:gap-2'
    );
    expect(tasksPageSource).not.toContain('aria-label="Notification settings"');
    expect(settingsDialogSource).toContain("id: 'account-notifications'");
    expect(settingsDialogSource).toContain('data-testid="user-notification-preferences"');
  });

  it('uses an unambiguous account icon instead of a derived text initial', () => {
    expect(remoteHeaderSource).toContain('<User className="h-4 w-4" aria-hidden="true" />');
    expect(remoteHeaderSource).not.toContain('getInitials');
    expect(remoteHeaderSource).not.toContain('{initials}');
  });

  it('keeps the New Chat action visible even when New Chat is already active', () => {
    expect(remoteHeaderSource).toContain('{onNewChat || newChatHref ? (');
    expect(remoteHeaderSource).not.toContain('&& !newChatActive');
    expect(remoteHeaderSource).toContain(
      "aria-current={chatMode === 'new' && !tasksOpen ? 'page' : undefined}"
    );
  });

  it('compacts only the attachment trigger, not attachment menu rows', () => {
    expect(attachmentControlsSource).toContain('data-chat-attachment-controls="true"');
    expect(attachmentControlsSource).toContain('data-chat-attachment-trigger="true"');
    expect(indexCss).toContain(
      ".aglit-new-chat-composer-actions\n    [data-chat-attachment-controls='true']"
    );
    expect(indexCss).toContain("> [data-chat-attachment-trigger='true'] {");
    expect(indexCss).not.toContain('.aglit-new-chat-composer-actions > div button');
  });

  it('returns a current task progress snapshot even when the live audit transport is unavailable', () => {
    expect(taskReviewSummarySource).toContain("'Get a task progress update'");
    expect(tasksPageSource).toContain('const applyLocalProgressSnapshot = (reason?: string) =>');
    const immediateSnapshotIndex = tasksPageSource.indexOf('    applyLocalProgressSnapshot();');
    const liveReviewIndex = tasksPageSource.indexOf('withTaskProgressReviewTimeout(');
    expect(immediateSnapshotIndex).toBeGreaterThan(0);
    expect(liveReviewIndex).toBeGreaterThan(immediateSnapshotIndex);
    expect(tasksPageSource).toContain('applyLocalProgressSnapshot(transportStatusReason)');
    expect(tasksPageSource).toContain(
      "applyLocalProgressSnapshot(error instanceof Error ? error.message : 'Live audit unavailable')"
    );
    expect(tasksPageSource).toContain("action: 'summarize_workspace'");
  });

  it('keys persisted updates by workspace and agent while retaining the selected range', () => {
    expect(taskReviewStorageSource).toContain(
      "const STORAGE_KEY_PREFIX = 'aglit:workspace-task-review:v1'"
    );
    expect(taskReviewStorageSource).toContain("normalizeScopePart(workspaceId, 'workspace')");
    expect(tasksPageSource).toContain('persistWorkspaceTaskReviewUpdate(');
    expect(tasksPageSource).toContain('rangeStartMs: selectedWeekStartMs');
    expect(tasksPageSource).not.toContain('taskReviewRangeRef');
    expect(tasksPageSource).toContain("toolName: 'p1_task'");
    expect(tasksPageSource).toContain("action: 'summarize_workspace'");
    expect(tasksPageSource).toContain('workspaceId,');
    expect(tasksPageSource).toContain('rangeLabel: formatWeekRange(selectedWeekStartMs)');
    expect(tasksPageSource).not.toContain("agentId: taskAgentId || 'root-agent'");
    expect(taskToolSource).toContain('resolveManagedWorkspacePrimaryAgentId(');
    expect(taskToolSource).toContain('All canonical task records (${taskEvidence.length}):');
    expect(taskToolSource).toContain('Bounded recent session summaries');
    expect(taskToolSource).toContain('Do not create a summary task or duplicate any run.');
    expect(taskToolSource).toContain("action: 'continue'");
    expect(tasksPageSource).not.toContain('...active.slice(0, 5)');
  });

  it('recovers task navigation when a task summary route has no resolved chat session', () => {
    expect(tasksPageSource).toContain('const handleTaskClick = React.useCallback(');
    expect(tasksPageSource).toContain('getSummaryChatSessionId(summary) ??');
    expect(tasksPageSource).toContain(
      '(taskId ? sessionSummaryByTaskId.get(taskId)?.id?.trim() : undefined) ??'
    );
    expect(tasksPageSource).toContain('(!context?.task ? summary.id?.trim() : undefined);');
    expect(tasksPageSource).toContain('navigateToRemoteScopedChatSession(sessionId, {');
  });
});
