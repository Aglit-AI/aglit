import React from 'react';
import { Monitor } from 'lucide-react';

interface TerminalProfile {
  id: string;
  name: string;
  description?: string;
  defaultWorkingDirectory?: string;
  createdAt: string;
  lastUsed?: string;
  isActive?: boolean;
}

interface ProfileInfoTabProps {
  item: TerminalProfile;
}

function formatRelativeTime(dateString: string): string {
  const date = new Date(dateString);
  const now = new Date();
  const diffInSeconds = Math.floor((now.getTime() - date.getTime()) / 1000);

  if (diffInSeconds < 60) return 'Just now';
  if (diffInSeconds < 3600) return `${Math.floor(diffInSeconds / 60)} minutes ago`;
  if (diffInSeconds < 86400) return `${Math.floor(diffInSeconds / 3600)} hours ago`;

  const days = Math.floor(diffInSeconds / 86400);
  if (days < 7) return `${days} days ago`;
  return date.toLocaleDateString();
}

export function ProfileInfoTab({ item }: ProfileInfoTabProps) {
  return (
    <div className="p-6">
      <div className="space-y-6">
        <div>
          <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-4 flex items-center gap-2">
            <Monitor size={20} className="text-blue-500" />
            Profile Information
          </h3>
          <div className="grid grid-cols-2 gap-4 text-sm">
            <div>
              <span className="text-neutral-600 dark:text-neutral-400">Profile Name:</span>
              <div className="text-neutral-900 dark:text-neutral-100 mt-1 font-medium">
                {item.name}
              </div>
            </div>
            <div>
              <span className="text-neutral-600 dark:text-neutral-400">Status:</span>
              <div className="text-neutral-900 dark:text-neutral-100 mt-1">
                {item.isActive ? (
                  <span className="text-green-600 dark:text-green-400">Active</span>
                ) : (
                  <span className="text-neutral-500">Inactive</span>
                )}
              </div>
            </div>
            <div>
              <span className="text-neutral-600 dark:text-neutral-400">Created:</span>
              <div className="text-neutral-900 dark:text-neutral-100 mt-1">
                {new Date(item.createdAt).toLocaleDateString()}
              </div>
            </div>
            <div>
              <span className="text-neutral-600 dark:text-neutral-400">Last Used:</span>
              <div className="text-neutral-900 dark:text-neutral-100 mt-1">
                {item.lastUsed ? formatRelativeTime(item.lastUsed) : 'Never'}
              </div>
            </div>
            <div className="col-span-2">
              <span className="text-neutral-600 dark:text-neutral-400">Working Directory:</span>
              <div className="text-neutral-900 dark:text-neutral-100 font-mono text-xs mt-1 bg-neutral-50 dark:bg-neutral-800 p-2 rounded">
                {item.defaultWorkingDirectory || '~ (home directory)'}
              </div>
            </div>
            {item.description && (
              <div className="col-span-2">
                <span className="text-neutral-600 dark:text-neutral-400">Description:</span>
                <div className="text-neutral-900 dark:text-neutral-100 mt-1">
                  {item.description}
                </div>
              </div>
            )}
          </div>
        </div>

        <div>
          <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-4">
            Terminal Information
          </h3>
          <div className="grid grid-cols-2 gap-4">
            <div className="bg-neutral-50 dark:bg-neutral-700/50 p-4 rounded-lg">
              <div className="text-sm text-neutral-600 dark:text-neutral-400">Shell Type</div>
              <div className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mt-1">
                bash
              </div>
            </div>
            <div className="bg-neutral-50 dark:bg-neutral-700/50 p-4 rounded-lg">
              <div className="text-sm text-neutral-600 dark:text-neutral-400">Execution Mode</div>
              <div className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mt-1">
                Interactive
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}