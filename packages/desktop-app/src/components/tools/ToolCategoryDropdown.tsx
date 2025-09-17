import React from 'react';
import { ChevronDown, Globe, Shield, Zap, Code } from 'lucide-react';

interface AllTool {
  id: string;
  name: string;
  description?: string;
  category: string;
  providerId?: string;
  requiresAuth?: boolean;
  inputSchema?: any;
  outputSchema?: any;
  type?: 'script' | 'web_automation';
  toolCode?: string;
  integrationInstructions?: string;
  testCases?: any[];
  metadata?: any;
  isCustom?: boolean;
}

interface ToolCategory {
  name: string;
  tools: AllTool[];
  count: number;
}

interface ToolCategoryDropdownProps {
  category: ToolCategory;
  isSelected: boolean;
  isExpanded: boolean;
  selectedTool: AllTool | null;
  onCategoryClick: (categoryName: string) => void;
  onToolSelect: (tool: AllTool) => void;
  getToolIcon: (tool: AllTool) => React.ReactNode;
  getProviderName: (tool: AllTool) => string;
}

export function ToolCategoryDropdown({
  category,
  isSelected,
  isExpanded,
  selectedTool,
  onCategoryClick,
  onToolSelect,
  getToolIcon,
  getProviderName
}: ToolCategoryDropdownProps) {
  
  const handleCategoryClick = () => {
    onCategoryClick(category.name);
  };

  return (
    <div className="mb-6">
      <div 
        className={`mb-3 p-3 rounded-lg cursor-pointer transition-all duration-200 ${
          isSelected 
            ? 'sidebar-selected text-white shadow-lg' 
            : 'glass-light border border-primary-200/30 hover:bg-primary-50/80 dark:hover:bg-primary-900/20 hover:shadow-sm'
        }`}
        onClick={handleCategoryClick}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <ChevronDown className={`w-4 h-4 transition-transform duration-200 ${
              isExpanded ? 'rotate-180' : 'rotate-0'
            } ${
              isSelected ? 'text-white' : 'text-neutral-500 dark:text-neutral-400'
            }`} />
            <span className={`font-medium text-sm ${
              isSelected ? 'text-white' : 'text-neutral-700 dark:text-neutral-300'
            }`}>
              {category.name}
            </span>
          </div>
          <span className={`text-xs px-2 py-1 rounded-full font-medium ${
            isSelected 
              ? 'bg-white/20 text-white' 
              : 'bg-primary-100 dark:bg-primary-900/30 text-primary-600 dark:text-primary-400'
          }`}>
            {category.count}
          </span>
        </div>
      </div>
      
      {isExpanded && (
        <div className="space-y-2 ml-4 animate-in slide-in-from-top-2 duration-200">
          {category.tools.map(tool => (
            <div
              key={tool.id}
              className={`p-2 rounded-lg cursor-pointer transition-all duration-200 text-sm ${
                selectedTool?.id === tool.id
                  ? 'bg-primary-100 dark:bg-primary-900/30 text-primary-800 dark:text-primary-200 border-l-2 border-primary-500'
                  : 'hover:bg-primary-50/60 dark:hover:bg-primary-900/20 text-neutral-600 dark:text-neutral-400'
              }`}
              onClick={() => onToolSelect(tool)}
            >
              <div className="flex items-center gap-2 mb-1">
                {getToolIcon(tool)}
                <div className="font-medium truncate" title={tool.name}>
                  {tool.name}
                </div>
              </div>
              <div className="text-xs opacity-75 truncate" title={tool.description}>
                {tool.description || 'No description available'}
              </div>
              <div className="text-xs mt-1">
                <span className="px-1 py-0.5 bg-warm-100 dark:bg-dark-surface-200 text-warm-600 dark:text-dark-surface-600 rounded text-xs">
                  {getProviderName(tool)}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}