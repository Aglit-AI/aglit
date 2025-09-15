import React, { useState } from 'react';

import { ArrowLeft, ArrowRight, Code, FileText, Flag, Settings } from 'lucide-react';

import { AllTool } from '../../pages/ToolsPage';
import { TabNavigation } from '../universal/TabNavigation';
import { DescriptionTab } from './tabs/DescriptionTab';
import { FlagsTab } from './tabs/FlagsTab';
import { ImplementationTab } from './tabs/ImplementationTab';
import { InputParametersTab } from './tabs/InputParametersTab';
import { OutputStructureTab } from './tabs/OutputStructureTab';

interface ToolDetailTabsProps {
  tool: AllTool;
  getToolIcon: (tool: AllTool) => React.ReactNode;
  getProviderName: (tool: AllTool) => string;
  onTestTool: (toolId: string) => void;
  onDeleteTool: (toolId: string) => void;
}

export function ToolDetailTabs({
  tool,
  getToolIcon,
  getProviderName,
  onTestTool,
  onDeleteTool,
}: ToolDetailTabsProps) {
  const [activeTab, setActiveTab] = useState<
    'description' | 'input' | 'output' | 'flags' | 'implementation'
  >('description');

  // Determine if this is a native tool (browser, CLI, Google)
  const isNativeTool =
    !tool.isCustom &&
    (tool.providerId?.includes('browser') ||
      tool.providerId?.includes('google') ||
      tool.category === 'system' ||
      tool.category === 'agent-builder');

  // Build tabs array based on tool type
  const tabs = [
    { id: 'description', name: 'Description', icon: <FileText size={14} /> },
    { id: 'input', name: 'Input Parameters', icon: <ArrowRight size={14} /> },
    { id: 'output', name: 'Output Structure', icon: <ArrowLeft size={14} /> },
    { id: 'flags', name: 'Flags', icon: <Flag size={14} /> },
  ];

  // Only add implementation tab for custom tools
  if (!isNativeTool && tool.isCustom) {
    tabs.push({ id: 'implementation', name: 'Implementation', icon: <Code size={14} /> });
  }

  return (
    <>
      {/* Tab Navigation */}
      <TabNavigation
        tabs={tabs}
        activeTab={activeTab}
        onTabChange={tabId => setActiveTab(tabId as any)}
      />

      {/* Tab Content */}
      <div className="flex-1 min-h-0 flex flex-col">
        {activeTab === 'description' && (
          <DescriptionTab
            tool={tool}
            getToolIcon={getToolIcon}
            getProviderName={getProviderName}
            onTestTool={onTestTool}
            onDeleteTool={onDeleteTool}
          />
        )}

        {activeTab === 'input' && <InputParametersTab tool={tool} />}

        {activeTab === 'output' && <OutputStructureTab tool={tool} />}

        {activeTab === 'flags' && <FlagsTab tool={tool} />}

        {activeTab === 'implementation' && !isNativeTool && tool.isCustom && (
          <ImplementationTab tool={tool} />
        )}
      </div>
    </>
  );
}
