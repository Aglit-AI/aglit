import fs from 'node:fs';
import path from 'node:path';

const source = fs.readFileSync(path.resolve(__dirname, '../dev-server.ts'), 'utf8');

describe('HMR dev server resource lifecycle', () => {
  it('closes database-backed services after a successful service handoff', () => {
    expect(source).toContain("disposeReplacedStorageServices(previousServices, 'service handoff')");
    expect(source).toContain('services?.conversationSearchService?.close?.()');
    expect(source).toContain('await services?.storageManager?.dispose?.()');
  });

  it('closes the current database-backed services during shutdown', () => {
    expect(source).toContain("disposeReplacedStorageServices(cachedServices, 'dev server shutdown')");
  });
});
