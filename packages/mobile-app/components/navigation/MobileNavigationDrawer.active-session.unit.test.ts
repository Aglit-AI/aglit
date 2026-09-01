import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const drawerSource = fs.readFileSync(
  path.join(testDirectory, 'MobileNavigationDrawer.tsx'),
  'utf8'
);

test('refreshes chat rows when canonical active-session state changes', () => {
  assert.match(
    drawerSource,
    /const chatListExtraData = useMemo\([\s\S]*activeSessions[\s\S]*chatPreviewImageBySessionId[\s\S]*\[activeSessions, chatPreviewImageBySessionId\]/
  );
  assert.match(drawerSource, /extraData=\{chatListExtraData\}/);
  assert.match(drawerSource, /sseSession\?\.status === 'active'/);
});
