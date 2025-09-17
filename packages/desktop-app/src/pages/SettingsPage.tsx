import React, { useState } from 'react';
import ReactMarkdown from 'react-markdown';

import {
  Bell,
  CheckCircle,
  Database,
  Download,
  Palette,
  Settings,
  Shield,
  User,
} from 'lucide-react';
import remarkGfm from 'remark-gfm';

import { useAutoUpdater } from '../hooks/useAutoUpdater';

export function SettingsPage() {
  const { checkForUpdates, updateStatus, isElectron } = useAutoUpdater();
  const [isCheckingUpdates, setIsCheckingUpdates] = useState(false);

  const handleCheckForUpdates = async () => {
    setIsCheckingUpdates(true);
    try {
      await checkForUpdates();
    } finally {
      setTimeout(() => setIsCheckingUpdates(false), 2000); // Show for at least 2 seconds
    }
  };

  return (
    <div className="h-full overflow-auto">
      {/* Header */}
      <div className="px-6 py-4 border-b border-primary-200/30 dark:border-primary-700/30">
        <div className="flex items-center gap-3">
          <Settings size={24} className="text-primary-600 dark:text-primary-400" />
          <h1 className="text-2xl font-semibold text-neutral-900 dark:text-neutral-100">
            Settings
          </h1>
        </div>
        <p className="text-sm text-neutral-600 dark:text-neutral-400 mt-1">
          Manage your preferences and account settings
        </p>
      </div>

      {/* Settings Content */}
      <div className="p-6">
        <div className="max-w-3xl mx-auto space-y-8">
          {/* Profile Section */}
          <section>
            <div className="flex items-center gap-2 mb-4">
              <User size={20} className="text-neutral-700 dark:text-neutral-300" />
              <h2 className="text-lg font-medium text-neutral-900 dark:text-neutral-100">
                Profile
              </h2>
            </div>
            <div className="glass-light p-4 rounded-lg border border-primary-200/30 dark:border-primary-700/30">
              <div className="flex items-center gap-4 mb-4">
                <div className="w-16 h-16 bg-primary-500 rounded-full flex items-center justify-center text-white font-medium text-xl">
                  G
                </div>
                <div>
                  <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100">
                    Guest User
                  </h3>
                  <p className="text-sm text-neutral-600 dark:text-neutral-400">Free Plan</p>
                </div>
              </div>
            </div>
          </section>

          {/* Notifications Section */}
          <section>
            <div className="flex items-center gap-2 mb-4">
              <Bell size={20} className="text-neutral-700 dark:text-neutral-300" />
              <h2 className="text-lg font-medium text-neutral-900 dark:text-neutral-100">
                Notifications
              </h2>
            </div>
            <div className="glass-light p-4 rounded-lg border border-primary-200/30 dark:border-primary-700/30 space-y-3">
              <label className="flex items-center justify-between">
                <span className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
                  Desktop Notifications
                </span>
                <input
                  type="checkbox"
                  defaultChecked
                  className="w-4 h-4 text-primary-600 bg-gray-100 border-gray-300 rounded focus:ring-primary-500 dark:focus:ring-primary-600 dark:ring-offset-gray-800 focus:ring-2 dark:bg-gray-700 dark:border-gray-600"
                />
              </label>
              <label className="flex items-center justify-between">
                <span className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
                  Sound Notifications
                </span>
                <input
                  type="checkbox"
                  defaultChecked={false}
                  className="w-4 h-4 text-primary-600 bg-gray-100 border-gray-300 rounded focus:ring-primary-500 dark:focus:ring-primary-600 dark:ring-offset-gray-800 focus:ring-2 dark:bg-gray-700 dark:border-gray-600"
                />
              </label>
            </div>
          </section>

          {/* Privacy & Security Section */}
          <section>
            <div className="flex items-center gap-2 mb-4">
              <Shield size={20} className="text-neutral-700 dark:text-neutral-300" />
              <h2 className="text-lg font-medium text-neutral-900 dark:text-neutral-100">
                Privacy & Security
              </h2>
            </div>
            <div className="glass-light p-4 rounded-lg border border-primary-200/30 dark:border-primary-700/30 space-y-3">
              <label className="flex items-center justify-between">
                <span className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
                  Analytics & Telemetry
                </span>
                <input
                  type="checkbox"
                  defaultChecked
                  className="w-4 h-4 text-primary-600 bg-gray-100 border-gray-300 rounded focus:ring-primary-500 dark:focus:ring-primary-600 dark:ring-offset-gray-800 focus:ring-2 dark:bg-gray-700 dark:border-gray-600"
                />
              </label>
              <label className="flex items-center justify-between">
                <span className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
                  Crash Reports
                </span>
                <input
                  type="checkbox"
                  defaultChecked
                  className="w-4 h-4 text-primary-600 bg-gray-100 border-gray-300 rounded focus:ring-primary-500 dark:focus:ring-primary-600 dark:ring-offset-gray-800 focus:ring-2 dark:bg-gray-700 dark:border-gray-600"
                />
              </label>
            </div>
          </section>

          {/* Appearance Section */}
          <section>
            <div className="flex items-center gap-2 mb-4">
              <Palette size={20} className="text-neutral-700 dark:text-neutral-300" />
              <h2 className="text-lg font-medium text-neutral-900 dark:text-neutral-100">
                Appearance
              </h2>
            </div>
            <div className="glass-light p-4 rounded-lg border border-primary-200/30 dark:border-primary-700/30">
              <div className="space-y-3">
                <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-300">
                  Theme
                </label>
                <select className="w-full px-3 py-2 text-sm border border-primary-300 dark:border-primary-600 rounded-md bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100 focus:outline-none focus:ring-2 focus:ring-primary-500">
                  <option value="system">System</option>
                  <option value="light">Light</option>
                  <option value="dark">Dark</option>
                </select>
              </div>
            </div>
          </section>

          {/* Updates Section */}
          {isElectron && (
            <section>
              <div className="flex items-center gap-2 mb-4">
                <Download size={20} className="text-neutral-700 dark:text-neutral-300" />
                <h2 className="text-lg font-medium text-neutral-900 dark:text-neutral-100">
                  Updates
                </h2>
              </div>
              <div className="glass-light p-4 rounded-lg border border-primary-200/30 dark:border-primary-700/30 space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
                      Aglit AI v{process.env.REACT_APP_VERSION || '0.3.0'}
                    </p>
                    <p className="text-xs text-neutral-600 dark:text-neutral-400">
                      {updateStatus.updateDownloaded
                        ? 'Update ready to install'
                        : updateStatus.isChecking
                          ? 'Checking for updates...'
                          : 'Application is up to date'}
                    </p>
                  </div>
                  {updateStatus.updateDownloaded ? (
                    <CheckCircle size={20} className="text-green-600" />
                  ) : (
                    <button
                      onClick={handleCheckForUpdates}
                      disabled={isCheckingUpdates || updateStatus.isChecking}
                      className="px-4 py-2 text-sm bg-primary-600 hover:bg-primary-700 disabled:bg-primary-400 text-white rounded-md transition-colors flex items-center gap-2"
                    >
                      <Download
                        size={16}
                        className={
                          isCheckingUpdates || updateStatus.isChecking ? 'animate-pulse' : ''
                        }
                      />
                      {isCheckingUpdates || updateStatus.isChecking
                        ? 'Checking...'
                        : 'Check for Updates'}
                    </button>
                  )}
                </div>

                <div className="space-y-2">
                  <label className="flex items-center justify-between">
                    <span className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
                      Automatic Updates
                    </span>
                    <input
                      type="checkbox"
                      defaultChecked
                      className="w-4 h-4 text-primary-600 bg-gray-100 border-gray-300 rounded focus:ring-primary-500 dark:focus:ring-primary-600 dark:ring-offset-gray-800 focus:ring-2 dark:bg-gray-700 dark:border-gray-600"
                    />
                  </label>
                  <p className="text-xs text-neutral-600 dark:text-neutral-400">
                    Automatically check for and download updates in the background
                  </p>
                </div>
              </div>
            </section>
          )}

          {/* Data Section */}
          <section>
            <div className="flex items-center gap-2 mb-4">
              <Database size={20} className="text-neutral-700 dark:text-neutral-300" />
              <h2 className="text-lg font-medium text-neutral-900 dark:text-neutral-100">Data</h2>
            </div>
            <div className="glass-light p-4 rounded-lg border border-primary-200/30 dark:border-primary-700/30 space-y-3">
              <button className="w-full px-4 py-2 text-sm bg-primary-600 hover:bg-primary-700 text-white rounded-md transition-colors">
                Export All Data
              </button>
              <button className="w-full px-4 py-2 text-sm border border-red-600 text-red-600 hover:bg-red-50 dark:hover:bg-red-900/10 rounded-md transition-colors">
                Clear All Data
              </button>
            </div>
          </section>

          {/* Markdown Test Section */}
          <section>
            <div className="flex items-center gap-2 mb-4">
              <Settings size={20} className="text-neutral-700 dark:text-neutral-300" />
              <h2 className="text-lg font-medium text-neutral-900 dark:text-neutral-100">
                Markdown Rendering Test
              </h2>
            </div>
            <div className="glass-light p-4 rounded-lg border border-primary-200/30 dark:border-primary-700/30">
              <div className="space-y-6">
                <div>
                  <h3 className="text-md font-medium text-neutral-900 dark:text-neutral-100 mb-2">
                    Test Table (Basic ReactMarkdown with remarkGfm):
                  </h3>
                  <div className="markdown-content text-sm text-neutral-800 dark:text-neutral-200">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>
                      {`| Name           | School                          | Year Graduated | Email                   | Current Company           | Rank |
|----------------|----------------------------------|----------------|-------------------------|----------------------------|------|
| Matthew Cha    | University of California, Riverside | June 2018     | allen@aglit.ai  | Alpine IT                  | 1    |
| Brian Laus     | University of California, Berkeley | May 2018      | allen@aglit.ai      | Nom Group                 | 2    |`}
                    </ReactMarkdown>
                  </div>
                </div>

                <div>
                  <h3 className="text-md font-medium text-neutral-900 dark:text-neutral-100 mb-2">
                    Test Table (With Custom Components like ChatMessage):
                  </h3>
                  <div className="markdown-content text-sm text-neutral-800 dark:text-neutral-200">
                    <ReactMarkdown
                      remarkPlugins={[remarkGfm]}
                      components={{
                        table: ({ children }) => (
                          <div className="overflow-x-auto mb-4">
                            <table className="min-w-full border-collapse border border-gray-300 dark:border-gray-600 rounded-lg">
                              {children}
                            </table>
                          </div>
                        ),
                        thead: ({ children }) => (
                          <thead className="bg-gray-100 dark:bg-gray-800">{children}</thead>
                        ),
                        tbody: ({ children }) => (
                          <tbody className="bg-white dark:bg-gray-900">{children}</tbody>
                        ),
                        tr: ({ children }) => (
                          <tr className="border-b border-gray-300 dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-800">
                            {children}
                          </tr>
                        ),
                        th: ({ children }) => (
                          <th className="px-4 py-3 text-left font-semibold text-gray-900 dark:text-gray-100 border-r border-gray-300 dark:border-gray-600 last:border-r-0">
                            {children}
                          </th>
                        ),
                        td: ({ children }) => (
                          <td className="px-4 py-3 text-gray-800 dark:text-gray-200 border-r border-gray-300 dark:border-gray-600 last:border-r-0">
                            {children}
                          </td>
                        ),
                      }}
                    >
                      {`| Name           | School                          | Year Graduated | Email                   | Current Company           | Rank |
|----------------|----------------------------------|----------------|-------------------------|----------------------------|------|
| Matthew Cha    | University of California, Riverside | June 2018     | allen@aglit.ai  | Alpine IT                  | 1    |
| Brian Laus     | University of California, Berkeley | May 2018      | allen@aglit.ai      | Nom Group                 | 2    |`}
                    </ReactMarkdown>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
