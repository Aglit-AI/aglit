/**
 * STT Corrections Card
 *
 * Settings card for managing speech-to-text corrections.
 * Allows users to add/edit/remove corrections for commonly misheard words.
 */
import { memo, useCallback, useEffect, useState } from 'react';

import { MessageSquareText, Plus, Trash2 } from 'lucide-react';

import { getApiUrl } from '../../config/api';
import { useTypedTranslation } from '../../i18n';
import { Dialog } from '../Dialog';

interface SttCorrection {
  misheard: string;
  corrected: string;
}

interface SttCorrectionsCardProps {
  agentId?: string;
}

export const SttCorrectionsCard = memo(function SttCorrectionsCard({
  agentId = 'root-agent',
}: SttCorrectionsCardProps) {
  const { t } = useTypedTranslation();
  const [corrections, setCorrections] = useState<Record<string, string>>({});
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [editingCorrections, setEditingCorrections] = useState<SttCorrection[]>([]);
  const [newMisheard, setNewMisheard] = useState('');
  const [newCorrected, setNewCorrected] = useState('');

  // Load corrections on mount
  useEffect(() => {
    const loadCorrections = async () => {
      setIsLoading(true);
      try {
        const response = await fetch(
          `${getApiUrl()}/system/voice/stt/corrections?agentId=${encodeURIComponent(agentId)}`
        );
        const data = await response.json();
        if (data.success && data.corrections) {
          setCorrections(data.corrections);
        }
      } catch (error) {
        console.error(t('settings.sttCorrections.errors.loadFailed'), error);
      } finally {
        setIsLoading(false);
      }
    };
    loadCorrections();
  }, [agentId]);

  // Convert corrections object to array for editing
  useEffect(() => {
    if (isDialogOpen) {
      const correctionList = Object.entries(corrections).map(([misheard, corrected]) => ({
        misheard,
        corrected,
      }));
      setEditingCorrections(correctionList);
    }
  }, [isDialogOpen, corrections]);

  const handleOpenDialog = useCallback(() => {
    setIsDialogOpen(true);
    setNewMisheard('');
    setNewCorrected('');
  }, []);

  const handleCloseDialog = useCallback(() => {
    setIsDialogOpen(false);
    setEditingCorrections([]);
    setNewMisheard('');
    setNewCorrected('');
  }, []);

  const handleAddCorrection = useCallback(() => {
    if (!newMisheard.trim() || !newCorrected.trim()) return;

    setEditingCorrections(prev => [
      ...prev,
      { misheard: newMisheard.trim().toLowerCase(), corrected: newCorrected.trim() },
    ]);
    setNewMisheard('');
    setNewCorrected('');
  }, [newMisheard, newCorrected]);

  const handleRemoveCorrection = useCallback((index: number) => {
    setEditingCorrections(prev => prev.filter((_, i) => i !== index));
  }, []);

  const handleUpdateCorrection = useCallback(
    (index: number, field: 'misheard' | 'corrected', value: string) => {
      setEditingCorrections(prev =>
        prev.map((c, i) => (i === index ? { ...c, [field]: value } : c))
      );
    },
    []
  );

  const handleSave = useCallback(async () => {
    setIsSaving(true);
    try {
      // Convert array back to object
      const correctionsObj: Record<string, string> = {};
      for (const { misheard, corrected } of editingCorrections) {
        if (misheard.trim() && corrected.trim()) {
          correctionsObj[misheard.trim().toLowerCase()] = corrected.trim();
        }
      }

      await fetch(`${getApiUrl()}/system/voice/stt/corrections`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentId,
          corrections: correctionsObj,
        }),
      });

      setCorrections(correctionsObj);
      handleCloseDialog();
    } catch (error) {
      console.error(t('settings.sttCorrections.errors.saveFailed'), error);
    } finally {
      setIsSaving(false);
    }
  }, [agentId, editingCorrections, handleCloseDialog]);

  const correctionCount = Object.keys(corrections).length;

  return (
    <>
      <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
        <div className="flex items-center gap-2.5 mb-3">
          <div className="w-8 h-8 rounded-lg bg-violet-500/10 flex items-center justify-center">
            <MessageSquareText size={16} className="text-violet-400" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium text-slate-100">
              {t('settings.sttCorrections.title')}
            </p>
            <p className="text-[11px] text-slate-400">{t('settings.sttCorrections.subtitle')}</p>
          </div>
        </div>
        <div className="flex items-center justify-between mb-3">
          <span className="text-xs text-slate-400">
            {isLoading
              ? t('common.status.loading')
              : correctionCount === 0
                ? t('settings.sttCorrections.noCorrectionsConfigured')
                : t('settings.sttCorrections.correctionCount', { count: correctionCount })}
          </span>
        </div>
        <button
          type="button"
          onClick={handleOpenDialog}
          disabled={isLoading}
          className="w-full px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40 rounded-lg transition-colors disabled:opacity-50"
        >
          {correctionCount > 0 ? t('common.action.edit') : t('common.action.configure')}
        </button>
      </div>

      {/* Edit Dialog */}
      <Dialog
        isOpen={isDialogOpen}
        onClose={handleCloseDialog}
        title={t('settings.sttCorrections.title')}
        maxWidth="md"
      >
        <div className="p-4 space-y-4">
          <p className="text-xs text-slate-400">{t('settings.sttCorrections.dialogDescription')}</p>

          {/* Existing corrections */}
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {editingCorrections.map((correction, index) => (
              <div key={index} className="flex items-center gap-2">
                <input
                  type="text"
                  value={correction.misheard}
                  onChange={e => handleUpdateCorrection(index, 'misheard', e.target.value)}
                  placeholder={t('settings.sttCorrections.fields.misheard')}
                  className="flex-1 px-2 py-1.5 text-xs bg-slate-800 border border-slate-600/50 rounded-md text-slate-200 placeholder:text-slate-500 focus:border-violet-500/50 focus:outline-none"
                />
                <span className="text-slate-500 text-xs">&rarr;</span>
                <input
                  type="text"
                  value={correction.corrected}
                  onChange={e => handleUpdateCorrection(index, 'corrected', e.target.value)}
                  placeholder={t('settings.sttCorrections.fields.corrected')}
                  className="flex-1 px-2 py-1.5 text-xs bg-slate-800 border border-slate-600/50 rounded-md text-slate-200 placeholder:text-slate-500 focus:border-violet-500/50 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => handleRemoveCorrection(index)}
                  className="p-1.5 text-slate-400 hover:text-red-400 transition-colors"
                  title={t('settings.sttCorrections.actions.removeCorrection')}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>

          {/* Add new correction */}
          <div className="pt-3 border-t border-slate-700/50">
            <p className="text-xs text-slate-300 mb-2">
              {t('settings.sttCorrections.actions.addNewCorrection')}
            </p>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={newMisheard}
                onChange={e => setNewMisheard(e.target.value)}
                placeholder={t('settings.sttCorrections.fields.misheardWord')}
                className="flex-1 px-2 py-1.5 text-xs bg-slate-800 border border-slate-600/50 rounded-md text-slate-200 placeholder:text-slate-500 focus:border-violet-500/50 focus:outline-none"
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddCorrection();
                  }
                }}
              />
              <span className="text-slate-500 text-xs">&rarr;</span>
              <input
                type="text"
                value={newCorrected}
                onChange={e => setNewCorrected(e.target.value)}
                placeholder={t('settings.sttCorrections.fields.correctWord')}
                className="flex-1 px-2 py-1.5 text-xs bg-slate-800 border border-slate-600/50 rounded-md text-slate-200 placeholder:text-slate-500 focus:border-violet-500/50 focus:outline-none"
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddCorrection();
                  }
                }}
              />
              <button
                type="button"
                onClick={handleAddCorrection}
                disabled={!newMisheard.trim() || !newCorrected.trim()}
                className="p-1.5 text-violet-400 hover:text-violet-300 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                title={t('settings.sttCorrections.actions.addCorrection')}
              >
                <Plus size={14} />
              </button>
            </div>
          </div>

          {/* Actions */}
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-700/50">
            <button
              type="button"
              onClick={handleCloseDialog}
              className="px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-slate-100 transition-colors"
            >
              {t('common.action.cancel')}
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving}
              className="px-3 py-1.5 text-xs font-medium text-white bg-violet-600 hover:bg-violet-500 rounded-md transition-colors disabled:opacity-50"
            >
              {isSaving ? t('common.status.saving') : t('common.action.save')}
            </button>
          </div>
        </div>
      </Dialog>
    </>
  );
});
