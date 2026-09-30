import fs from 'node:fs';
import path from 'node:path';

describe('assistant final response card presentation', () => {
  const source = fs.readFileSync(path.join(__dirname, 'TextMessageItem.tsx'), 'utf8');
  const reasoningToolRowSource = fs.readFileSync(
    path.join(__dirname, '../AssistantReasoningToolRow.tsx'),
    'utf8'
  );
  const newChatSource = fs.readFileSync(
    path.join(__dirname, '../../../pages/NewChatPage.tsx'),
    'utf8'
  );
  const chatDialogSource = fs.readFileSync(
    path.join(__dirname, '../dialog/ChatDialog.tsx'),
    'utf8'
  );
  const timelinePreviewContextSource = fs.readFileSync(
    path.join(__dirname, '../tool-previews/TimelineToolPreviewContext.tsx'),
    'utf8'
  );

  it('renders the shared request and response preview on the nicer compact timeline card', () => {
    expect(source).toContain('showRequest={true}');
    expect(source).toContain('showResponse={true}');
    expect(source).not.toContain('overflow-hidden rounded-[14px] text-neutral-900');
    expect(source).not.toContain(
      'rounded-[14px] border border-neutral-200 bg-white p-3 text-neutral-900 shadow-sm'
    );
    expect(source).toContain('TIMELINE_TOOL_PREVIEW_MAX_HEIGHT_CLASS');
    expect(timelinePreviewContextSource).toContain(
      "TIMELINE_TOOL_PREVIEW_MAX_HEIGHT_CLASS = 'max-h-[144px]'"
    );
    expect(source).toContain('max-w-[56rem] overflow-hidden text-neutral-900');
    expect(reasoningToolRowSource).toContain(
      'w-full overflow-hidden ${TIMELINE_TOOL_PREVIEW_MAX_HEIGHT_CLASS}'
    );
    expect(source).toContain('data-timeline-tool-preview-card');
    expect(source).not.toContain('aria-label="Open tool details"');
    expect(source).not.toContain('preferImageOnly');
  });

  it('pins a clicked tool pill onto the shared timeline request and response card', () => {
    expect(source).toContain('userPinnedPreviewKeyRef');
    expect(source).toContain('userPinnedAtLatestPreviewKeyRef');
    expect(source).toContain('showToolPreviewInTimeline(clickedTool)');
    expect(source).not.toContain('TOOL_PREVIEW_MIN_VISIBLE_MS');
  });

  it('keeps the last meaningful preview when a wait execution finishes', () => {
    expect(source).toContain('!isWaitPreviewExecution(candidate)');
    expect(source).toContain('hasWaitPreviewTarget');
    expect(source).not.toContain('retainedWaitPreview');
  });

  it('limits markdown rendering to assistant model cards', () => {
    expect(source).toContain(
      ') : isAssistantMessage && hasMarkdown(messageText) && !isThinkingAssistant ? ('
    );
  });

  it('renders playable video and audio controls for persisted completion proof media', () => {
    expect(source).toContain('item.proofAssetPath || item.proofImagePath ? (');
    expect(source).toContain("item.proofMimeType?.startsWith('video/')");
    expect(source).toMatch(/<ExpandableSecureVideo[\s\S]*?dialogTitle=/);
    expect(source).toContain("item.proofMimeType?.startsWith('audio/')");
    expect(source).toMatch(/<SecureAudio[\s\S]*?controls[\s\S]*?preload="metadata"/);
    expect(source).toMatch(/item\.proofImagePath \? \([\s\S]*?<ExpandableSecureImage/);
  });

  it('keeps green completion chrome for todos and renders respond_to_user proof on the reply', () => {
    expect(source).not.toContain('resolveCompletedTaskProofItemFromMetadata');
    expect(source).toContain(
      'collectAssistantMessageAttachments(message.attachments, messageMetadata)'
    );
    expect(source).toContain("data-completion-kind={item.kind ?? 'todo'}");
    expect(source).toContain('isTodoCompletionCard');
    expect(source).toContain('isRespondToUserReply');
    expect(source).toContain(
      'if (!isTodoCompletionCard || isRespondToUserReply || truncateToOneLine) return [];'
    );
    expect(source).not.toContain('Proof: {item.proofLabel}');
  });

  it('opens reply image and video attachments in the full-screen media dialog', () => {
    expect(source).toMatch(/renderKind === 'image'[\s\S]*?<ExpandableSecureImage/);
    expect(source).toMatch(/renderKind === 'video'[\s\S]*?<ExpandableSecureVideo/);
    expect(source).toContain('data-prevent-assistant-dialog');
  });

  it('keeps optimistic attachment previews valid after the composer revokes its object URL', () => {
    expect(newChatSource).toContain('localUri: `data:${mimeType};base64,${base64}`');
    expect(
      chatDialogSource.match(/localUri: `data:\$\{mimeType\};base64,\$\{base64\}`/g)
    ).toHaveLength(2);
    expect(newChatSource).not.toContain('localUri: attachment.previewUrl ?? undefined');
    expect(chatDialogSource).not.toContain('localUri: pendingAttachment.previewUrl ?? undefined');
  });

  it('suppresses a duplicate markdown player for the same completed proof asset', () => {
    expect(source).toContain('inlineMediaExclusions={completedTodoProofItems');
    expect(source).toContain('.map(item => item.proofAssetPath)');
  });

  it('suppresses attachment aliases for the same completed proof asset', () => {
    expect(source).toContain('completionProofAssetIdentities');
    expect(source).toContain('.map(getSessionMediaIdentity)');
    expect(source).toContain(
      'completionProofAssetIdentities.has(getSessionMediaIdentity(candidate))'
    );
  });

  it('suppresses an attachment when the final markdown already renders the same media', () => {
    expect(source).toContain('getSessionMediaIdentitiesFromMarkdown(messageText)');
    expect(source).toContain(
      'inlineMessageMediaIdentities.has(getSessionMediaIdentity(candidate))'
    );
  });
});
