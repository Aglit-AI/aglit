import React from 'react';

import { Clock, Globe, Key, Settings2, Shield, Tag } from 'lucide-react';

import type { ToolListItem } from '../types';

interface FlagsTabProps {
  tool: ToolListItem;
}

export function FlagsTab({ tool }: FlagsTabProps) {
  const securityNotes =
    typeof tool.security === 'string'
      ? tool.security
      : tool.security
        ? JSON.stringify(tool.security, null, 2)
        : undefined;

  const flagSections = [
    {
      title: 'Authentication & Security',
      icon: <Shield size={16} />,
      items: [
        {
          label: 'Requires Authentication',
          value: tool.requiresAuth ? 'Yes' : 'No',
          type: tool.requiresAuth ? 'warning' : 'success',
        },
        tool.providerId && {
          label: 'Provider ID',
          value: tool.providerId,
          type: 'info',
        },
      ].filter(Boolean),
    },
    {
      title: 'Configuration',
      icon: <Settings2 size={16} />,
      items: [
        {
          label: 'Category',
          value: tool.categories?.[0] || 'Uncategorized',
          type: 'info',
        },
        tool.type && {
          label: 'Tool Type',
          value: tool.type === 'browser' ? 'Browser Automation' : 'Code',
          type: 'info',
        },
        securityNotes && {
          label: 'Security Notes',
          value: securityNotes,
          type: 'warning',
        },
        {
          label: 'Custom Tool',
          value: tool.isCustom ? 'Yes' : 'No',
          type: tool.isCustom ? 'info' : 'neutral',
        },
      ].filter(Boolean),
    },
    tool.isCustom &&
      tool.metadata && {
        title: 'Custom Tool Metadata',
        icon: <Tag size={16} />,
        items: [
          tool.metadata?.language && {
            label: 'Programming Language',
            value: tool.metadata.language,
            type: 'info',
          },
          tool.metadata?.maxTimeout && {
            label: 'Maximum Timeout',
            value: `${tool.metadata.maxTimeout}ms`,
            type: 'warning',
          },
          tool.metadata?.replayMode && {
            label: 'Replay Mode',
            value: tool.metadata.replayMode,
            type: 'info',
          },
          tool.metadata?.createdAt && {
            label: 'Created At',
            value: new Date(tool.metadata.createdAt).toLocaleString(),
            type: 'neutral',
          },
          tool.metadata?.updatedAt && {
            label: 'Last Updated',
            value: new Date(tool.metadata.updatedAt).toLocaleString(),
            type: 'neutral',
          },
        ].filter(Boolean),
      },
  ].filter(Boolean);

  const getTagStyles = (type: string) => {
    switch (type) {
      case 'success':
        return 'bg-green-100 dark:bg-green-900/20 text-green-700 dark:text-green-400';
      case 'warning':
        return 'bg-orange-100 dark:bg-orange-900/20 text-orange-700 dark:text-orange-400';
      case 'error':
        return 'bg-red-100 dark:bg-red-900/20 text-red-700 dark:text-red-400';
      case 'info':
        return 'bg-blue-100 dark:bg-blue-900/20 text-blue-700 dark:text-blue-400';
      default:
        return 'bg-gray-100 dark:bg-gray-900/20 text-gray-700 dark:text-gray-400';
    }
  };

  return (
    <div className="flex-1 p-8 overflow-y-auto">
      <div className="max-w-4xl space-y-6">
        <div>
          <h3 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100 mb-3">
            Tool Configuration & Flags
          </h3>
          <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-4">
            Configuration options and metadata for this tool.
          </p>
        </div>

        <div className="space-y-6">
          {flagSections.map((section, sectionIndex) => (
            <div key={`flag-section-${section.title}`} className="space-y-3">
              <div className="flex items-center gap-2">
                {section.icon}
                <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                  {section.title}
                </h4>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {section.items.map((item: any, itemIndex: number) => (
                  <div
                    key={`flag-item-${section.title}-${item.label}`}
                    className="border border-neutral-200 dark:border-neutral-700 rounded-lg p-4 bg-white dark:bg-neutral-800/50"
                  >
                    <div className="flex items-start justify-between">
                      <div className="flex-1">
                        <div className="text-sm font-medium text-neutral-900 dark:text-neutral-100 mb-1">
                          {item.label}
                        </div>
                        <div className="text-sm text-neutral-600 dark:text-neutral-400">
                          {item.value}
                        </div>
                      </div>
                      <span
                        className={`text-xs px-2 py-1 rounded flex-shrink-0 ml-2 ${getTagStyles(item.type)}`}
                      >
                        {item.type === 'success'
                          ? '✓'
                          : item.type === 'warning'
                            ? '⚠'
                            : item.type === 'error'
                              ? '✗'
                              : item.type === 'info'
                                ? 'ℹ'
                                : '•'}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}

          {/* Additional Metadata */}
          {tool.metadata && Object.keys(tool.metadata).length > 0 && (
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <Globe size={16} />
                <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                  Additional Metadata
                </h4>
              </div>

              <div className="bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 rounded-lg p-4">
                <pre className="text-sm text-neutral-800 dark:text-neutral-200 whitespace-pre-wrap overflow-x-auto">
                  {JSON.stringify(
                    Object.fromEntries(
                      Object.entries(tool.metadata).filter(
                        ([key]) =>
                          ![
                            'createdAt',
                            'updatedAt',
                            'language',
                            'maxTimeout',
                            'replayMode',
                            'setup',
                          ].includes(key)
                      )
                    ),
                    null,
                    2
                  )}
                </pre>
              </div>
            </div>
          )}
        </div>

        {/* No flags message */}
        {flagSections.length === 0 && (
          <div className="text-center py-12">
            <div className="text-neutral-500 dark:text-neutral-400 mb-2">
              No configuration flags available
            </div>
            <div className="text-sm text-neutral-400 dark:text-neutral-500">
              This tool has minimal configuration options.
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
