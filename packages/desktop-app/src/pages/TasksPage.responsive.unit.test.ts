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
    expect(tasksPageSource).toContain('mobileReviewSummary={taskReviewSummary}');
    expect(tasksPageSource).toContain('onOpen={() => setTaskSummaryOpen(true)}');
    expect(tasksPageSource).toContain('void handleRefreshTaskSummary();');
    expect(tasksPageSource).toContain(
      "tasksView === 'board' ? 'Switch to list view' : 'Switch to board view'"
    );
    expect(tasksPageSource).not.toContain('aria-label="Board view"');
    expect(tasksPageSource).not.toContain('aria-label="List view"');
  });
  it('mounts one responsive task progress summary instead of desktop and mobile copies', () => {
    expect(remoteHeaderSource).toContain(
      'const responsiveReviewSummary = mobileReviewSummary ?? reviewSummary;'
    );
    expect(remoteHeaderSource.match(/\{responsiveReviewSummary\}/g)).toHaveLength(1);
    expect(remoteHeaderSource).not.toContain('mt-3 lg:hidden');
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
    expect(tasksPageSource).toContain(
      "`workspace-task-review-${workspaceId || taskDeviceId || 'default'}-${Date.now()}`"
    );
  });

  it('keys persisted updates by workspace and agent while retaining the selected range', () => {
    expect(taskReviewStorageSource).toContain(
      "const STORAGE_KEY_PREFIX = 'aglit:workspace-task-review:v1'"
    );
    expect(taskReviewStorageSource).toContain("normalizeScopePart(workspaceId, 'workspace')");
    expect(tasksPageSource).toContain('persistWorkspaceTaskReviewUpdate(');
    expect(tasksPageSource).toContain('rangeStartMs: selectedWeekStartMs');
    expect(tasksPageSource).not.toContain('taskReviewRangeRef');
    expect(tasksPageSource).toContain(
      'This is a hidden, one-shot UI summary request. Do not create, update, run, or track a task or todo for this review.'
    );
    expect(tasksPageSource).toContain('rangeLabel: formatWeekRange(selectedWeekStartMs)');
    expect(tasksPageSource).toContain('Active task inventory (every item must be addressed):');
    expect(tasksPageSource).toContain('Do not omit tasks to keep the answer short.');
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
