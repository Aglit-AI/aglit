import fs from 'node:fs';
import path from 'node:path';

describe('chat dialog draft preservation', () => {
  const source = fs.readFileSync(path.resolve(__dirname, './ChatDialog.tsx'), 'utf8');

  it('does not clear the composer when the dialog or stream surface closes', () => {
    const resetStart = source.indexOf('const resetAndClose = useCallback(() => {');
    const resetEnd = source.indexOf('const streamEventOwnerIdRef', resetStart);
    const resetAndClose = source.slice(resetStart, resetEnd);

    expect(resetStart).toBeGreaterThan(-1);
    expect(resetEnd).toBeGreaterThan(resetStart);
    expect(resetAndClose).not.toContain("setMessage('')");
    expect(resetAndClose).toContain('onClose()');
  });

  it('still removes the draft after the user explicitly deletes the chat', () => {
    const deleteStart = source.indexOf('const deleteDialog = (');
    const deleteEnd = source.indexOf('const dismissApprovalDialog', deleteStart);
    const deleteDialog = source.slice(deleteStart, deleteEnd);

    expect(deleteStart).toBeGreaterThan(-1);
    expect(deleteEnd).toBeGreaterThan(deleteStart);
    expect(deleteDialog).toContain("setMessage('')");
  });

  it('clears the composer after a send has been accepted', () => {
    const sendStart = source.indexOf('const handleSend = useCallback(');
    const sendEnd = source.indexOf('const handleQueue = useCallback(', sendStart);
    const handleSend = source.slice(sendStart, sendEnd);
    const optimisticMessage = handleSend.indexOf('addLocalOptimisticTextMessage(');
    const clearComposer = handleSend.indexOf("setMessage('');", optimisticMessage);
    const dispatchMessage = handleSend.indexOf('await handleSendMessage({', clearComposer);

    expect(sendStart).toBeGreaterThan(-1);
    expect(sendEnd).toBeGreaterThan(sendStart);
    expect(optimisticMessage).toBeGreaterThan(-1);
    expect(clearComposer).toBeGreaterThan(optimisticMessage);
    expect(dispatchMessage).toBeGreaterThan(clearComposer);
  });
});
