import fs from 'node:fs';
import path from 'node:path';

const tasksPageSource = fs.readFileSync(path.resolve(__dirname, './TasksPage.tsx'), 'utf8');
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
    expect(tasksPageSource).toContain('<span className="hidden sm:inline">Filter</span>');
  });

  it('uses an unambiguous account icon instead of a derived text initial', () => {
    expect(remoteHeaderSource).toContain('<User className="h-4 w-4" aria-hidden="true" />');
    expect(remoteHeaderSource).not.toContain('getInitials');
    expect(remoteHeaderSource).not.toContain('{initials}');
  });

  it('compacts only the attachment trigger, not attachment menu rows', () => {
    expect(attachmentControlsSource).toContain('data-chat-attachment-trigger="true"');
    expect(indexCss).toContain(
      ".aglit-new-chat-composer-actions [data-chat-attachment-trigger='true']"
    );
    expect(indexCss).not.toContain('.aglit-new-chat-composer-actions > div button');
  });
});
