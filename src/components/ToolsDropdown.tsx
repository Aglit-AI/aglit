import React, { useRef, useEffect } from 'react';
import { Calendar, Users, Database, Code, MessageSquare, Bell, Activity } from 'lucide-react';
import { useToolsStore } from '../stores/toolsStore';

interface ToolsDropdownProps {
  isOpen: boolean;
  onClose: () => void;
  agent: string;
  position?: 'top' | 'bottom';
}

export function ToolsDropdown({ isOpen, onClose, agent, position = 'bottom' }: ToolsDropdownProps) {
  const dropdownRef = useRef<HTMLDivElement>(null);
  const { enabledTools, toggleTool, setDefaultToolsForAgent } = useToolsStore();

  // Set default tools when agent changes
  useEffect(() => {
    setDefaultToolsForAgent(agent);
  }, [agent, setDefaultToolsForAgent]);

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Element)) {
        onClose();
      }
    };

    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen, onClose]);

  // Get tools based on agent
  const getAgentTools = (agentName: string) => {
    switch (agentName) {
      case 'Executive Assistant':
        return [
          { name: 'Google Calendar', description: 'Schedule and manage meetings', icon: Calendar },
          { name: 'Google Directory', description: 'Access company directory', icon: Users }
        ];
      case 'Data Analyst':
        return [
          { name: 'Redash', description: 'Query and visualize data', icon: Database },
          { name: 'Snowflake', description: 'Data warehouse access', icon: Database },
          { name: 'Coding', description: 'Run code snippets', icon: Code }
        ];
      case 'Support Engineer':
        return [
          { name: 'Datadog', description: 'Monitor logs and metrics', icon: Activity },
          { name: 'PagerDuty', description: 'Incident management', icon: Bell },
          { name: 'Slack', description: 'Team communication', icon: MessageSquare }
        ];
      default:
        return [
          { name: 'Google Calendar', description: 'Schedule and manage meetings', icon: Calendar },
          { name: 'Google Directory', description: 'Access company directory', icon: Users }
        ];
    }
  };

  const agentTools = getAgentTools(agent);

  if (!isOpen) return null;

  return (
    <div 
      ref={dropdownRef} 
      className={`absolute left-0 bg-[#1a1a1d] border border-[#2b2b2e] rounded-lg shadow-xl p-3 min-w-[280px] max-h-[300px] overflow-y-auto z-10 ${
        position === 'top' 
          ? 'top-full mt-2' 
          : 'bottom-full mb-2'
      }`}
    >
      {/* Agent Tools Section */}
      <div className="mb-3">
        <div className="text-xs text-zinc-500 mb-2 px-1 font-medium">{agent} Tools</div>
        {agentTools.map((tool) => {
          const IconComponent = tool.icon;
          return (
            <div key={tool.name} className="flex items-center justify-between px-2 py-1.5 rounded-md hover:bg-[#2a2a2d] transition-colors">
              <div className="flex items-center gap-3 flex-1">
                <IconComponent size={16} className="text-zinc-400" />
                <div>
                  <div className="text-sm text-zinc-300 font-medium">{tool.name}</div>
                  <div className="text-xs text-zinc-500">{tool.description}</div>
                </div>
              </div>
              <label className="relative inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  checked={enabledTools.has(tool.name)}
                  onChange={() => toggleTool(tool.name)}
                  className="sr-only peer"
                />
                <div className="w-8 h-4 bg-[#2b2b2e] peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[0px] after:left-[0px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-[#9c1c2a]"></div>
              </label>
            </div>
          );
        })}
      </div>

      {/* Additional Tools Section */}
      <div className="border-t border-[#2b2b2e] pt-3">
        <div className="text-xs text-zinc-500 mb-2 px-1 font-medium">Additional Tools</div>
        {[
          { name: 'Web Search', description: 'Search the web for information', icon: Activity },
          { name: 'File Browser', description: 'Browse and read files', icon: Database },
          { name: 'API Integration', description: 'Connect to external APIs', icon: Code }
        ].map((tool) => {
          const IconComponent = tool.icon;
          return (
            <div key={tool.name} className="flex items-center justify-between px-2 py-1.5 rounded-md hover:bg-[#2a2a2d] transition-colors">
              <div className="flex items-center gap-3 flex-1">
                <IconComponent size={16} className="text-zinc-400" />
                <div>
                  <div className="text-sm text-zinc-300 font-medium">{tool.name}</div>
                  <div className="text-xs text-zinc-500">{tool.description}</div>
                </div>
              </div>
              <label className="relative inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  checked={enabledTools.has(tool.name)}
                  onChange={() => toggleTool(tool.name)}
                  className="sr-only peer"
                />
                <div className="w-8 h-4 bg-[#2b2b2e] peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[0px] after:left-[0px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-[#9c1c2a]"></div>
              </label>
            </div>
          );
        })}
      </div>
    </div>
  );
}
