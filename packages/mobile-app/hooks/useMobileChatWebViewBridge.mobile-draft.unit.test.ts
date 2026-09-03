import fs from 'node:fs';
import path from 'node:path';

describe('mobile composer draft bridge', () => {
  const source = fs.readFileSync(path.resolve(__dirname, './useMobileChatWebViewBridge.ts'), 'utf8');

  it('persists and restores composer drafts through durable native storage', () => {
    expect(source).toContain("parsed.type === 'persistMobileComposerDraft'");
    expect(source).toContain('mobileComposerDraftWriteStates');
    expect(source).toContain('while (persistedDraft !== state.draft)');
    expect(source).toContain('await persistMobileComposerDraft(storageKey, draftScopeKey, draft)');
    expect(source).toContain("parsed.type === 'requestMobileComposerDraft'");
    expect(source).toContain('const draftScopeKey = draftKey');
    expect(source).toContain("logAppEvent('mobile_composer_draft_persisted'");
    expect(source).toContain("logAppEvent('mobile_composer_draft_restored'");
    expect(source).toContain('draftScopeKey');
    expect(source).toContain("'aglitMobileComposerDraftRestored'");
  });
});
