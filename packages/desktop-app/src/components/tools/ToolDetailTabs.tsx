import React, { useMemo, useState } from 'react';

import { Code as CodeIcon, Globe, KeyRound, SlidersHorizontal, TestTube } from 'lucide-react';

import type { ToolListItem } from './types';
import { FlexibleTabs } from '../universal/FlexibleTabs';
import { GradientButton } from '../universal/GradientButton';
import { ImplementationTab } from './tabs/ImplementationTab';
import { InputParametersTab } from './tabs/InputParametersTab';
import { OutputStructureTab } from './tabs/OutputStructureTab';

interface ToolDetailTabsProps {
  tool: ToolListItem;
  getToolIcon: (tool: ToolListItem) => React.ReactNode;
  getProviderName: (tool: ToolListItem) => string;
  onTestTool: (toolId: string) => void;
  onDeleteTool: (toolId: string) => void;
}

function OverviewSection({
  tool,
  getToolIcon,
  getProviderName,
}: {
  tool: ToolListItem;
  getToolIcon: (tool: ToolListItem) => React.ReactNode;
  getProviderName: (tool: ToolListItem) => string;
}) {
  return (
    <div className="p-8 space-y-6">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-sm text-neutral-600 dark:text-neutral-300">
            {getToolIcon(tool)}
            <span>{getProviderName(tool)}</span>
          </div>
          <div className="text-sm text-neutral-600 dark:text-neutral-400">
            {tool.description || 'No description provided yet. Add one so your teammates know what this tool does.'}
          </div>
        </div>
        <div className="space-y-3 text-sm text-neutral-600 dark:text-neutral-400">
          <div>
            <span className="font-semibold text-neutral-700 dark:text-neutral-200">Category:</span>{' '}
            {tool.category || 'custom'}
          </div>
          {tool.type && (
            <div>
              <span className="font-semibold text-neutral-700 dark:text-neutral-200">Type:</span>{' '}
              {tool.type === 'browser' ? 'Browser Tool' : 'Code Tool'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function SecuritySection({ tool }: { tool: ToolListItem }) {
  const securityNote = tool.security || tool.metadata?.security;
  return (
    <div className="p-8 space-y-6">
      {securityNote ? (
        <div className="bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 rounded-lg p-4 text-sm text-emerald-800 dark:text-emerald-200 whitespace-pre-wrap">
          {securityNote}
        </div>
      ) : (
        <div className="text-center text-sm text-neutral-500 dark:text-neutral-400">
          No security guidance documented.
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs text-neutral-500 dark:text-neutral-400">
        {tool.metadata?.createdAt && (
          <div>
            <span className="font-semibold block text-neutral-600 dark:text-neutral-300">Created</span>
            <span>{new Date(tool.metadata.createdAt).toLocaleString()}</span>
          </div>
        )}
        {tool.metadata?.updatedAt && (
          <div>
            <span className="font-semibold block text-neutral-600 dark:text-neutral-300">Updated</span>
            <span>{new Date(tool.metadata.updatedAt).toLocaleString()}</span>
          </div>
        )}
      </div>
    </div>
  );
}

function TestingSection({
  tool,
  onTestTool,
}: {
  tool: ToolListItem;
  onTestTool: (toolId: string) => void;
}) {
  return (
    <div className="p-8 space-y-6">
      <div className="flex items-center gap-3">
        <GradientButton onClick={() => onTestTool(tool.id)} variant="subtle">
          {tool.isCustom ? 'Run Test' : 'Configure in Agent'}
        </GradientButton>
        {!tool.isCustom && (
          <span className="text-xs text-neutral-500 dark:text-neutral-400">
            Built-in tools can be exercised from an agent conversation.
          </span>
        )}
      </div>
    </div>
  );
}

export function ToolDetailTabs({
  tool,
  getToolIcon,
  getProviderName,
  onTestTool,
  onDeleteTool,
}: ToolDetailTabsProps) {
  const [activeTab, setActiveTab] = useState<
    'overview' | 'implementation' | 'input' | 'output' | 'security' | 'testing'
  >('overview');

  const isCodeTool = tool.type !== 'browser';
  const hasImplementation = tool.isCustom && !!tool.toolCode;

  const tabs = useMemo(() => {
    const base = [
      { id: 'overview', name: 'Overview', icon: <FileText size={14} /> },
      {
        id: 'implementation',
        name: isCodeTool ? 'Implementation' : 'Workflow',
        icon: isCodeTool ? <CodeIcon size={14} /> : <Globe size={14} />,
      },
      { id: 'input', name: 'Input', icon: <SlidersHorizontal size={14} /> },
      { id: 'output', name: 'Output', icon: <SlidersHorizontal size={14} /> },
      { id: 'security', name: 'Security', icon: <KeyRound size={14} /> },
      { id: 'testing', name: 'Testing', icon: <TestTube size={14} /> },
    ];

    if (!hasImplementation) {
      return base.filter(tab => tab.id !== 'implementation');
    }
    return base;
  }, [hasImplementation, isCodeTool]);

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-white dark:bg-dark-surface-100">
      <div className="px-6 pt-6 pb-4 border-b border-neutral-200/60 dark:border-neutral-800/60">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-2">
            <div className="text-2xl font-semibold text-neutral-900 dark:text-neutral-100">
              {tool.name}
            </div>
            <div className="text-xs text-neutral-500 dark:text-neutral-400 flex items-center gap-2">
              {getToolIcon(tool)}
              <span>{getProviderName(tool)}</span>
              <span>•</span>
              <span>{tool.type === 'browser' ? 'Browser Tool' : 'Code Tool'}</span>
            </div>
            {tool.description && (
              <p className="text-sm text-neutral-600 dark:text-neutral-400 max-w-2xl">
                {tool.description}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2">
            <GradientButton
              onClick={() => onTestTool(tool.id)}
              variant="subtle"
            >
              {tool.isCustom ? 'Run Test' : 'Configure in Agent'}
            </GradientButton>
            {tool.isCustom && (
              <button
                onClick={() => onDeleteTool(tool.id)}
                className="px-3 py-2 bg-red-50 dark:bg-red-900/20 hover:bg-red-100 dark:hover:bg-red-900/30 text-red-600 dark:text-red-400 rounded-lg transition-colors text-sm"
              >
                Delete
              </button>
            )}
          </div>
        </div>
      </div>

      <FlexibleTabs
        tabs={tabs}
        activeTab={activeTab}
        onTabChange={tabId => setActiveTab(tabId as typeof activeTab)}
      />

      <div className="flex-1 min-h-0 overflow-y-auto">
        {activeTab === 'overview' && (
          <OverviewSection
            tool={tool}
            getToolIcon={getToolIcon}
            getProviderName={getProviderName}
          />
        )}

        {activeTab === 'implementation' && hasImplementation && <ImplementationTab tool={tool} />}

        {activeTab === 'input' && <InputParametersTab tool={tool} />}

        {activeTab === 'output' && <OutputStructureTab tool={tool} />}

        {activeTab === 'security' && <SecuritySection tool={tool} />}

        {activeTab === 'testing' && <TestingSection tool={tool} onTestTool={onTestTool} />}
      </div>
    </div>
  );
}
