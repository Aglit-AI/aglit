import { useTypedTranslation } from '@/i18n';

import { memo, useCallback, useEffect, useId, useState } from 'react';

import analyticsService from '../../../analytics';
import { stripPastedTags } from '../PastedContentInput';

export const SessionNameTab = memo(function SessionNameTab({
  label,
  displaySessionId,
  chatTitle,
  onSaveChatTitle,
  renameSaving = false,
}: {
  label: string;
  displaySessionId: string;
  chatTitle?: string;
  onSaveChatTitle?: (title: string) => Promise<void>;
  renameSaving?: boolean;
}) {
  const { t } = useTypedTranslation();
  const nameInputId = useId();
  // Local state for chat title editing
  const [localTitle, setLocalTitle] = useState(stripPastedTags(chatTitle ?? ''));
  const [titleDirty, setTitleDirty] = useState(false);

  // Sync local title when chatTitle prop changes (e.g., after save)
  useEffect(() => {
    if (!titleDirty) {
      setLocalTitle(stripPastedTags(chatTitle ?? ''));
    }
  }, [chatTitle, titleDirty]);

  const handleTitleChange = useCallback((value: string) => {
    setLocalTitle(value);
    setTitleDirty(true);
  }, []);

  const handleSaveTitle = useCallback(async () => {
    const nextTitle = localTitle.trim();
    if (!onSaveChatTitle || !nextTitle) return;
    analyticsService.trackEvent('chat_title_save_clicked', {
      session_id: displaySessionId,
      title_length: nextTitle.length,
    });
    try {
      await onSaveChatTitle(nextTitle);
      analyticsService.trackEvent('chat_title_save_succeeded', {
        session_id: displaySessionId,
      });
      setTitleDirty(false);
    } catch (error) {
      analyticsService.trackEvent('chat_title_save_failed', {
        session_id: displaySessionId,
        error_message: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }, [displaySessionId, localTitle, onSaveChatTitle]);

  return (
    <div className="space-y-3 text-xs sm:text-sm text-neutral-950">
      {/* Chat name field */}
      {onSaveChatTitle ? (
        <div className="rounded-lg border border-neutral-200 bg-white px-3 py-2 flex items-center gap-2">
          <label htmlFor={nameInputId} className="text-[11px] sm:text-xs text-neutral-600 shrink-0">
            {label} name
          </label>
          <input
            id={nameInputId}
            type="text"
            value={localTitle}
            onChange={e => handleTitleChange(e.target.value)}
            onFocus={() => {
              analyticsService.trackEvent('chat_title_edit_started', {
                session_id: displaySessionId,
              });
            }}
            disabled={renameSaving}
            placeholder={t('common.sessionSettings.namePlaceholder')}
            className="min-w-0 flex-1 rounded-md border border-neutral-300 bg-neutral-50 px-2.5 py-1.5 text-[11px] sm:text-xs text-neutral-950 placeholder:text-neutral-400 focus:border-neutral-950 focus:outline-none focus:ring-1 focus:ring-neutral-950/20 disabled:opacity-60"
          />
          {titleDirty && localTitle.trim() ? (
            <button
              type="button"
              onClick={() => void handleSaveTitle()}
              disabled={renameSaving}
              className="rounded-md bg-neutral-950 px-2.5 py-1.5 text-[11px] sm:text-xs font-semibold text-white transition hover:bg-neutral-800 disabled:opacity-60"
            >
              {renameSaving ? t('common.sessionSettings.saving') : t('common.sessionSettings.save')}
            </button>
          ) : null}
        </div>
      ) : null}

      {!onSaveChatTitle ? (
        <div className="text-neutral-600">{chatTitle || 'Name unavailable'}</div>
      ) : null}
    </div>
  );
});
