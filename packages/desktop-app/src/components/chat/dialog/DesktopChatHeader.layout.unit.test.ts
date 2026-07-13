import fs from 'node:fs';
import path from 'node:path';

const desktopChatHeaderSource = fs.readFileSync(
  path.resolve(__dirname, './DesktopChatHeader.tsx'),
  'utf8'
);

describe('DesktopChatHeader compact public layout', () => {
  it('adds the extra notch spacing for compact mobile public chat headers', () => {
    expect(desktopChatHeaderSource).toContain(
      "pt-[calc(env(safe-area-inset-top)+0.75rem)] pl-[max(env(safe-area-inset-left),0.5rem)] pr-[max(env(safe-area-inset-right),0.5rem)]"
    );
    expect(desktopChatHeaderSource).not.toContain(
      "pt-[calc(env(safe-area-inset-top)+0.5rem)] pl-[max(env(safe-area-inset-left),0.5rem)] pr-[max(env(safe-area-inset-right),0.5rem)]"
    );
  });
});
