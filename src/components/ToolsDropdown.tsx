import React, { useRef, useEffect, useState } from 'react';
import { Calendar, Users, Database, Code, MessageSquare, Bell, Activity, Search, Mail, Wrench, Settings } from 'lucide-react';
// Using visibility store for persistence of on/off per tool
import { mcpIntegrationService, MCPTool } from '../services/mcpIntegrationService';
import { useAgentStore } from '../stores/agentStore';
import { getFriendlyName, getToolIcon, getCompanyIcon, getCompanyName } from '../utils/toolsDisplay';
import { useToolVisibilityStore } from '../stores/toolVisibilityStore';

interface ToolsDropdownProps {
  isOpen: boolean;
  onClose: () => void;
  position?: 'top' | 'bottom';
  onSettingsClick?: () => void;
}

type UITool = MCPTool & { available: boolean; reason?: string; icon?: string };

export function ToolsDropdown({ isOpen, onClose, position = 'bottom', onSettingsClick }: ToolsDropdownProps) {
  const dropdownRef = useRef<HTMLDivElement>(null);
  // moved toggling to visibility store (persisted)
  const [tools, setTools] = useState<UITool[]>([]);
  const [loading, setLoading] = useState(false);

  // Icon mapping for tools
  const iconMap: Record<string, React.ComponentType<any>> = {
    Calendar,
    Users,
    Database,
    Code,
    MessageSquare,
    Bell,
    Activity,
    Search,
    Mail,
    Wrench
  };

  const pickIcon = (tool: UITool) => {
    if (tool.icon && iconMap[tool.icon]) return iconMap[tool.icon];
    return getToolIcon(tool.name);
  };

  const friendlyName = (tool: UITool) => {
    const n = tool.name;
    const parts = n.split('_');
    if (n.startsWith('gmail_')) return `Gmail: ${parts.slice(1).join(' ')}`.replace(/\b\w/g, l => l.toUpperCase());
    if (n.startsWith('calendar_')) return `Google Calendar: ${parts.slice(1).join(' ')}`.replace(/\b\w/g, l => l.toUpperCase());
    if (n.startsWith('drive_')) return `Google Drive: ${parts.slice(1).join(' ')}`.replace(/\b\w/g, l => l.toUpperCase());
    if (n.startsWith('outlook_')) return `Outlook: ${parts.slice(1).join(' ')}`.replace(/\b\w/g, l => l.toUpperCase());
    if (n.startsWith('onedrive_')) return `OneDrive: ${parts.slice(1).join(' ')}`.replace(/\b\w/g, l => l.toUpperCase());
    // Default: title-case underscores
    return n.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
  };

  // Fetch tools from API
  useEffect(() => {
    if (!isOpen) return;
    setLoading(true);
    (async () => {
      try {
        const agentId = useAgentStore.getState().currentAgentId || undefined;
        const list = await mcpIntegrationService.getAllTools(agentId);
        setTools(list.map(t => ({ ...t, available: true })));
      } catch (err) {
        console.error('Failed to fetch tools:', err);
        try {
          const agentId = useAgentStore.getState().currentAgentId || undefined;
          const all = await mcpIntegrationService.getAllTools(agentId);
          setTools(all.map(t => ({ ...t, available: true })));
        } catch (fallbackErr) {
          console.warn('Fallback tools fetch failed:', fallbackErr);
        }
      } finally {
        setLoading(false);
      }
    })();
  }, [isOpen]);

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

  const { hiddenCompanies, hiddenTools, toggleTool } = useToolVisibilityStore();

  if (!isOpen) return null;

  return (
    <div 
      ref={dropdownRef} 
      className={`absolute left-0 bg-cream-100 border border-warm-300 rounded-lg shadow-xl p-3 min-w-[280px] max-h-[300px] overflow-y-auto z-10 ${
        position === 'top' 
          ? 'top-full mt-2' 
          : 'bottom-full mb-2'
      }`}
    >
      {/* Available Tools Section */}
      <div className="mb-3 space-y-3">
        <div className="text-xs text-warm-600 mb-1 px-1 font-medium">Available</div>
        {Object.entries(
          tools
            .filter(t => 
              !hiddenCompanies.has(t.providerId) && 
              !hiddenTools.has(t.name) &&
              t.available && // Only show available tools
              t.name !== 'setup' // Exclude setup tool from selection
            )
            .reduce<Record<string, UITool[]>>((acc, t) => {
              const k = t.providerId || 'other';
              if (!acc[k]) acc[k] = [];
              acc[k].push(t);
              return acc;
            }, {})
        ).map(([providerId, list]) => {
          const CompanyIcon = getCompanyIcon(providerId);
          return (
            <div key={providerId}>
              <div className="flex items-center gap-2 px-2 py-1 text-[11px] uppercase tracking-wide text-warm-600">
                <CompanyIcon />
                <span>{getCompanyName(providerId)}</span>
              </div>
              {list.map(tool => {
                const IconComponent = pickIcon(tool);
                return (
                  <div key={tool.name} className="flex items-center justify-between px-2 py-1.5 rounded-md hover:bg-warm-200 transition-colors">
                    <div className="flex items-center gap-3 flex-1">
                      <IconComponent size={16} className="text-warm-600" />
                      <div>
                        <div className="text-sm text-warm-900 font-medium">{getFriendlyName(tool.name)}</div>
                        <div className="text-xs text-warm-600">{tool.description}</div>
                      </div>
                    </div>
                    <label className="relative inline-flex items-center cursor-pointer">
                      <input
                        type="checkbox"
                        checked={!hiddenTools.has(tool.name)}
                        onChange={() => toggleTool(tool.name)}
                        className="sr-only peer"
                      />
                      <div className="w-8 h-4 bg-[#2b2b2e] peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[0px] after:left-[0px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-accent-yellow"></div>
                    </label>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>

      {/* Settings Section */}
      {onSettingsClick && (
        <div className="border-t border-warm-300 pt-3 mt-3">
          <button
            onClick={() => {
              onSettingsClick();
              onClose();
            }}
            className="w-full flex items-center gap-3 px-2 py-2 rounded-md hover:bg-warm-200 transition-colors text-left"
          >
            <Settings size={16} className="text-warm-600" />
            <div>
              <div className="text-sm text-warm-900 font-medium">Settings</div>
              <div className="text-xs text-warm-600">Configure providers and preferences</div>
            </div>
          </button>
        </div>
      )}
    </div>
  );
}
