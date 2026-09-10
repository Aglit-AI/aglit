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

  it('uses the selected date range without a task summary section', () => {
    expect(tasksPageSource).toContain('className="min-w-0 truncate sm:hidden"');
    expect(tasksPageSource).toContain('{formatWeekRange(selectedWeekStartMs)}');
    expect(tasksPageSource).toContain('<span className="hidden lg:inline">This week</span>');
    expect(tasksPageSource).not.toContain('WorkspaceTaskReviewSummary');
    expect(tasksPageSource).not.toContain('data-tasks-review-summary-row="true"');
    expect(tasksPageSource).not.toContain('data-mobile-task-update-button="true"');
    expect(tasksPageSource).not.toContain('mobileReviewSummary=');
    expect(tasksPageSource).not.toContain('setTaskSummaryOpen');
    expect(tasksPageSource).not.toContain('handleRefreshTaskSummary');
    expect(tasksPageSource).toContain(
      "tasksView === 'board' ? 'Switch to list view' : 'Switch to board view'"
    );
    expect(tasksPageSource).not.toContain('aria-label="Board view"');
    expect(tasksPageSource).not.toContain('aria-label="List view"');
  });

  it('keeps user settings inline and uses the header employee filter', () => {
    expect(tasksPageSource).toContain('aria-label="Task display settings"');
    expect(tasksPageSource).toContain('<Settings2 className="h-4 w-4"');
    expect(tasksPageSource).toContain(
      'const [showOnlyCurrentUserTasks, setShowOnlyCurrentUserTasks]'
    );
    expect(tasksPageSource).toContain('selectTaskEmployeeDevice(deviceId)');
    expect(tasksPageSource).not.toContain('showOnlySelectedAgentTasks');
    expect(tasksPageSource).toContain("if (typeof window === 'undefined') return false;");
    expect(tasksPageSource).toContain('Show only your tasks');
    expect(tasksPageSource).toContain('selectedTaskEmployee?.deviceId');
    expect(tasksPageSource).not.toContain('Show chats without tasks');
    expect(tasksPageSource).toContain('checked={showOnlyCurrentUserTasks}');
    expect(tasksPageSource).not.toContain('scopes: universalTaskScopes');
  });

  it('keeps Recent Chats available from the Tasks header', () => {
    expect(tasksPageSource).toContain('const [chatsOpen, setChatsOpen] = React.useState(false)');
    expect(tasksPageSource).toContain('<RecentConversationsPanel');
    expect(tasksPageSource).toContain('onConversationClick={handleRecentChatClick}');
    expect(tasksPageSource).toContain('onToggleChats={() => setChatsOpen(open => !open)}');
    expect(tasksPageSource).not.toContain('showChatToggle={false}');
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
      'aglit-tasks-actions relative flex min-w-0 flex-nowrap items-center gap-1.5 lg:flex-wrap lg:gap-2'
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

  it('opens New Chat in a mini chat on wide screens and the page on small screens', () => {
    const handlerStart = tasksPageSource.indexOf('const handleOpenNewChatPage');
    const handlerEnd = tasksPageSource.indexOf('const handleNewTask', handlerStart);
    const handlerSource = tasksPageSource.slice(handlerStart, handlerEnd);

    expect(handlerSource).toContain('isFloatingChatViewport(window)');
    expect(handlerSource).toContain('.initSession({');
    expect(handlerSource).toContain('openMiniChat({');
    expect(tasksPageSource).toContain("view: 'new-chat'");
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

  it('maintains workspace review artifacts in the background for the selected range', () => {
    expect(tasksPageSource).toContain('const maintainArtifacts = async () => {');
    expect(tasksPageSource).toContain("source: 'system'");
    expect(tasksPageSource).toContain('userHidden: true');
    expect(tasksPageSource).toContain('hiddenFromConversation: true');
    expect(tasksPageSource).toContain("toolName: 'p1_task'");
    expect(tasksPageSource).toContain("action: 'summarize_workspace'");
    expect(tasksPageSource).toContain('workspaceId,');
    expect(tasksPageSource).toContain('rangeLabel: formatWeekRange(selectedWeekStartMs)');
    expect(tasksPageSource).toContain('setTaskReviewArtifactStatus(review?.status');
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
