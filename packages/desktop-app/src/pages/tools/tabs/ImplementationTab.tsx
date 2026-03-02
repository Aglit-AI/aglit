import { useTypedTranslation } from '@/i18n';

import { useMemo } from 'react';

import { FolderOpen, RefreshCw } from 'lucide-react';

import { DetailSectionCard } from '../../../components/DetailSectionCard';
import { executeTool } from '../../../hooks/useToolsAPI';
import type { ToolFormState, ToolListItem } from '../types';

interface ImplementationTabProps {
  tool: ToolListItem;
  formState?: ToolFormState | null;
  onFormChange?: (field: keyof ToolFormState, value: string) => void;
  onReload?: () => void;
  isLoading?: boolean;
  loadError?: string | null;
}

const SHELL_TEMPLATE = '#!/bin/bash\n\n';

export function ImplementationTab({
  tool,
  formState,
  onFormChange,
  onReload,
  isLoading = false,
  loadError = null,
}: ImplementationTabProps) {
  const { t } = useTypedTranslation();
  const isCustomTool = Boolean(tool.isCustom && formState && onFormChange);

  if (!isCustomTool || !formState || !onFormChange) {
    return (
      <DetailSectionCard
        title={t('toolManagement.implementation.title')}
        description={t('toolManagement.implementation.builtInDescription')}
        className="mt-8"
      >
        <p className="text-sm text-slate-400">{t('toolManagement.implementation.notAccessible')}</p>
      </DetailSectionCard>
    );
  }

  // All custom tools use main.sh
  const implementationPath = formState.codeFilePath?.trim() || 'main.sh';
  const toolDirectoryDisplay = useMemo(() => `~/.aglit-ai/tools/${tool.id}`, [tool.id]);

  const handleImplementationChange = (value: string) => {
    onFormChange('implementationContent', value);
  };

  const handleOpenDirectory = async () => {
    try {
      const result = await executeTool({
        toolName: 'p1_tool',
        args: { action: 'open_directory', toolId: tool.id },
        x_aglit_ai_tool_reason: 'UI: Open tool directory',
      });
      if (!result.success) {
        throw new Error(result.error || 'Failed to open tool directory');
      }
    } catch (error) {
      console.error('Failed to open tool directory:', error);
      alert(t('toolManagement.implementation.openDirectoryFailed'));
    }
  };

  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title={t('toolManagement.implementation.detailsTitle')}
        description={t('toolManagement.implementation.detailsDescription')}
      >
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm font-medium text-slate-300">
              {t('toolManagement.implementation.shellScript')}
            </div>

            {isLoading && (
              <span className="inline-flex items-center gap-2 px-2 py-1 text-xs text-slate-400 bg-slate-800 rounded-full">
                <RefreshCw size={12} className="animate-spin" /> {t('common.status.loading')}
              </span>
            )}
          </div>

          <div className="space-y-2">
            <label className="text-xs font-semibold uppercase tracking-wide text-slate-400">
              {t('toolManagement.implementation.filePath')} <span className="text-red-500">*</span>
            </label>
            <p className="text-xs text-slate-400">
              {t('toolManagement.implementation.filesStoredIn')}{' '}
              <code className="px-1 py-0.5 bg-slate-800 rounded text-slate-300">
                {toolDirectoryDisplay}
              </code>
            </p>
            <div className="flex flex-col sm:flex-row gap-3">
              <input
                type="text"
                value={implementationPath}
                onChange={e => onFormChange('codeFilePath', e.target.value)}
                className="flex-1 px-3 py-2 border border-slate-700 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-slate-100 placeholder-slate-500 bg-slate-900"
                placeholder={t('toolManagement.implementation.mainFilePlaceholder')}
                required
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={onReload}
                  disabled={isLoading}
                  className="inline-flex items-center justify-center gap-2 px-3 py-2 text-sm bg-slate-800 hover:bg-slate-700 text-slate-100 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <RefreshCw size={16} className={isLoading ? 'animate-spin' : ''} />
                  {t('toolManagement.implementation.reload')}
                </button>
                <button
                  type="button"
                  onClick={handleOpenDirectory}
                  className="inline-flex items-center justify-center gap-2 px-3 py-2 text-sm bg-sky-500 hover:bg-sky-600 text-white rounded-lg transition-colors"
                >
                  <FolderOpen size={16} />
                  {t('toolManagement.implementation.openFolder')}
                </button>
              </div>
            </div>
            {loadError && <p className="text-sm text-red-400">{loadError}</p>}
          </div>
        </div>
      </DetailSectionCard>

      <DetailSectionCard
        title={t('toolManagement.implementation.shellTitle')}
        description={t('toolManagement.implementation.shellDescription')}
      >
        <textarea
          className="w-full min-h-[420px] px-3 py-2 border border-slate-700 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-slate-100 placeholder-slate-500 bg-slate-900 font-mono"
          value={formState.implementationContent ?? ''}
          onChange={e => handleImplementationChange(e.target.value)}
          placeholder={`${SHELL_TEMPLATE}# ${t('toolManagement.implementation.addImplementation', { file: implementationPath || 'main.sh' })}`}
          spellCheck={false}
        />
      </DetailSectionCard>
    </div>
  );
}
