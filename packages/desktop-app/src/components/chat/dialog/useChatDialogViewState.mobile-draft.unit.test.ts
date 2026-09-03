import fs from 'node:fs';
import path from 'node:path';

describe('mobile chat draft persistence', () => {
  const source = fs.readFileSync(path.resolve(__dirname, './useChatDialogViewState.ts'), 'utf8');

  it('uses durable storage only for the embedded mobile client', () => {
    expect(source).toContain('mobileEmbedded ? window.localStorage : window.sessionStorage');
    expect(source).toContain("window.addEventListener('aglitMobileBridgeReady'");
    expect(source).toContain("window.addEventListener('aglitMobileBridgeRuntimeUpdated'");
    expect(source).toContain('getChatDraftStorage(mobileEmbedded)');
    expect(source).toContain('getChatDraftStorage()?.getItem');
    expect(source).toContain('draftStorageKeyRef.current !== storageKey');
    expect(source).toContain('const storedDraft = storage.getItem(storageKey)');
    expect(source).toContain('setMessageState(storedDraft)');
    expect(source).toContain('requestMobileComposerDraftFromNative(storageKey)');
    expect(source).toContain('persistMobileComposerDraftToNative(storageKey, message)');
    expect(source).toContain('storage.setItem(storageKey, message)');
    expect(source).toContain('storage.removeItem(storageKey)');
  });

  it('persists each composer change synchronously before React can unmount the dialog', () => {
    const persistIndex = source.indexOf(
      'persistSessionDraft(draftSessionIdRef.current, nextMessage, detectMobileEmbed())'
    );
    const stateIndex = source.indexOf('setMessageState(nextMessage)');

    expect(source).toContain('messageRef.current = nextMessage');
    expect(persistIndex).toBeGreaterThan(-1);
    expect(stateIndex).toBeGreaterThan(persistIndex);
  });

  it('does not carry the previous session draft into a newly selected chat', () => {
    expect(source).toContain('const previousStorageKey = draftStorageKeyRef.current');
    expect(source).toContain("setMessageState('')");
    expect(source).toContain('if (previousStorageKey !== null)');
  });
});
