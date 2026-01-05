/**
 * Download Utilities
 *
 * Helper functions for downloading data as files.
 */

import type { SessionConversation } from '@aglit-ai/types';

/**
 * Build session export data payload from a session conversation.
 * Removes system messages for cleaner export.
 */
export function buildSessionExportData(
  session: SessionConversation,
  providerLabel?: string | null
): object {
  const sanitizedMessages = session.messages?.filter(message => message.role !== 'system') ?? [];

  const exportSession: SessionConversation = {
    ...session,
    messages: sanitizedMessages,
  };

  return {
    exportedAt: new Date().toISOString(),
    provider: providerLabel ?? 'unknown',
    model: session.sessionContext?.providerSettings?.chatModel ?? 'default',
    session: exportSession,
  };
}

/**
 * Download data as a JSON file.
 */
export function downloadJson(data: unknown, filename: string): void {
  try {
    const json = JSON.stringify(data, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  } catch (error) {
    console.error('Failed to download JSON:', error);
  }
}
