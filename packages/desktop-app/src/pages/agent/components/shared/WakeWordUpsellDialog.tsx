import { useTypedTranslation } from '@/i18n';

import { Mic, Sparkles } from 'lucide-react';

import { Dialog } from '../../../../components/Dialog';
import { GradientButton } from '../../../../components/GradientButton';

interface WakeWordUpsellDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onEnable: () => void;
  onOpenSettings?: () => void;
}

export function WakeWordUpsellDialog({
  isOpen,
  onClose,
  onEnable,
  onOpenSettings,
}: WakeWordUpsellDialogProps) {
  const { t } = useTypedTranslation();

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={t('agents.wakeWordUpsell.title')}
      description={t('agents.wakeWordUpsell.description')}
    >
      <div className="space-y-4 text-sm text-slate-200">
        <p>
          {t('agents.wakeWordUpsell.introPrefix')}{' '}
          <span className="font-semibold text-sky-300">
            {t('agents.wakeWordUpsell.examplePhrase')}
          </span>{' '}
          {t('agents.wakeWordUpsell.introSuffix')}
        </p>
        <div className="rounded-xl border border-slate-700/60 bg-slate-900/60 p-3">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 inline-flex h-8 w-8 items-center justify-center rounded-lg bg-sky-500/10 text-sky-300">
              <Mic size={16} />
            </span>
            <div className="space-y-1">
              <p className="text-xs font-semibold text-slate-100">
                {t('agents.wakeWordUpsell.whatYouGetTitle')}
              </p>
              <ul className="space-y-1 text-xs text-slate-300">
                <li className="flex items-center gap-2">
                  <Sparkles size={12} className="text-emerald-300" />
                  {t('agents.wakeWordUpsell.benefits.handsFree')}
                </li>
                <li className="flex items-center gap-2">
                  <Sparkles size={12} className="text-emerald-300" />
                  {t('agents.wakeWordUpsell.benefits.customizePhrases')}
                </li>
                <li className="flex items-center gap-2">
                  <Sparkles size={12} className="text-emerald-300" />
                  {t('agents.wakeWordUpsell.benefits.alwaysOn')}
                </li>
              </ul>
            </div>
          </div>
        </div>
        <p className="text-xs text-slate-400">{t('agents.wakeWordUpsell.settingsHint')}</p>
        <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-800/70">
          {onOpenSettings ? (
            <button
              type="button"
              onClick={onOpenSettings}
              className="rounded-lg border border-slate-700/60 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800/60"
            >
              {t('agents.wakeWordUpsell.actions.openSettings')}
            </button>
          ) : null}
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-700/60 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800/60"
          >
            {t('agents.wakeWordUpsell.actions.notNow')}
          </button>
          <GradientButton onClick={onEnable} size="sm">
            {t('agents.wakeWordUpsell.actions.enable')}
          </GradientButton>
        </div>
      </div>
    </Dialog>
  );
}
