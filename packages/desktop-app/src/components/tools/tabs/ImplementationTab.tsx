import { Code, FolderOpen, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import api from '../../../hooks/api';
import type { ToolFormState, ToolListItem } from '../types';

interface ImplementationTabProps {
  tool: ToolListItem;
  formState?: ToolFormState | null;
  onFormChange?: (field: keyof ToolFormState, value: string) => void;
}

export function ImplementationTab({ tool, formState, onFormChange }: ImplementationTabProps) {
  const isCustomTool = tool.isCustom && formState && onFormChange;
  const [isOpeningDirectory, setIsOpeningDirectory] = useState(false);
  const [isLoadingFile, setIsLoadingFile] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [fileContents, setFileContents] = useState('');
  const lastLoadedPath = useRef<string | null>(null);

  const handleOpenDirectory = async () => {
    try {
      setIsOpeningDirectory(true);
      await api.call({
        method: 'POST',
        path: '/system/open-tool-directory',
        body: { toolId: tool.id }
      });
    } catch (error) {
      console.error('Failed to open tool directory:', error);
      alert('Failed to open tool directory. The tool may not have filesystem code.');
    } finally {
      setIsOpeningDirectory(false);
    }
  };

  const handleFilePathChange = useCallback(
    (value: string) => {
      if (!formState || !onFormChange) return;
      onFormChange('codeFilePath', value);
      setFileContents('');
      setLoadError(null);
      lastLoadedPath.current = null;
    },
    [formState, onFormChange],
  );

  const codeFilePath = formState?.codeFilePath?.trim() || '';

  const loadImplementationFile = useCallback(
    async (force?: boolean) => {
      if (!isCustomTool) return;
      if (!codeFilePath) {
        setLoadError('Enter the implementation file path inside the tool directory.');
        return;
      }

      if (!force && lastLoadedPath.current === codeFilePath) {
        return;
      }

      try {
        setIsLoadingFile(true);
        setLoadError(null);
        const response: any = await api.call({
          method: 'POST',
          path: '/system/read-tool-file',
          body: { toolId: tool.id, filePath: codeFilePath },
        });

        const content = typeof response?.content === 'string' ? response.content : '';
        setFileContents(content);
        lastLoadedPath.current = codeFilePath;
      } catch (error) {
        console.error('Failed to load implementation file:', error);
        setFileContents('');
        setLoadError('Failed to load file contents. Confirm the path and try again.');
      } finally {
        setIsLoadingFile(false);
      }
    },
    [codeFilePath, isCustomTool, tool.id],
  );

  useEffect(() => {
    setFileContents('');
    setLoadError(null);
    lastLoadedPath.current = null;
  }, [tool.id]);

  useEffect(() => {
    if (codeFilePath) return;
    setFileContents('');
    lastLoadedPath.current = null;
  }, [codeFilePath]);

  useEffect(() => {
    if (!isCustomTool) return;
    if (!codeFilePath) return;
    loadImplementationFile();
  }, [codeFilePath, isCustomTool, loadImplementationFile]);

  if (!isCustomTool) {
    return (
      <div className="bg-neutral-100 dark:bg-neutral-800 min-h-full">
        <div className="max-w-2xl mx-auto py-8 px-8">
          <div className="text-center py-12">
            <div className="text-neutral-500 dark:text-neutral-400 mb-2">
              Implementation not available
            </div>
            <div className="text-sm text-neutral-400 dark:text-neutral-500">
              This is a built-in tool and its implementation is not accessible.
            </div>
          </div>
        </div>
      </div>
    );
  }

  const isCodeTool = formState.type === 'code';
  const isBrowserTool = formState.type === 'browser';

  return (
    <div className="bg-neutral-100 dark:bg-neutral-800 min-h-full">
      <div className="max-w-2xl mx-auto py-8 px-8 space-y-8">
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <Code size={20} className="text-neutral-600 dark:text-neutral-400" />
            <h3 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
              {isCodeTool ? 'Implementation File' : 'Browser Workflow'}
            </h3>
          </div>
          <button
            onClick={handleOpenDirectory}
            disabled={isOpeningDirectory}
            className="flex items-center gap-2 px-3 py-2 text-sm bg-sky-500 hover:bg-sky-600 text-white rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <FolderOpen size={16} />
            {isOpeningDirectory ? 'Opening...' : 'View Code'}
          </button>
        </div>

        {isCodeTool && (
          <div>
            <div className="space-y-4">
              <div>
                <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                  Implementation File Path <span className="text-red-500">*</span>
                </h4>
                <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-3">
                  Provide the path inside <code className="px-1 py-0.5 bg-neutral-200/60 dark:bg-neutral-700 rounded">~/.aglit-ai/tools/{tool.id}</code> that contains the executable script for this tool.
                </p>
                <div className="flex flex-col sm:flex-row gap-3">
                  <input
                    type="text"
                    className="flex-1 px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800"
                    value={formState.codeFilePath}
                    onChange={(e) => handleFilePathChange(e.target.value)}
                    placeholder="implementation/main.sh"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => loadImplementationFile(true)}
                    disabled={isLoadingFile || !codeFilePath}
                    className="inline-flex items-center justify-center gap-2 px-3 py-2 text-sm bg-neutral-200 hover:bg-neutral-300 dark:bg-neutral-700 dark:hover:bg-neutral-600 text-neutral-900 dark:text-neutral-100 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <RefreshCw size={16} className={isLoadingFile ? 'animate-spin' : ''} />
                    {isLoadingFile ? 'Loading…' : 'Load File'}
                  </button>
                </div>
              </div>

              <div>
                <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">File Contents</h4>
                <textarea
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800 font-mono resize-none"
                  rows={20}
                  value={fileContents}
                  readOnly
                  placeholder={codeFilePath ? 'File contents will appear here after loading.' : 'Enter a file path above to load the implementation.'}
                />
                {loadError && (
                  <p className="mt-2 text-sm text-red-600 dark:text-red-400">{loadError}</p>
                )}
              </div>
            </div>
          </div>
        )}

        {isBrowserTool && (
          <div>
            <h4 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
              Browser Workflow <span className="text-red-500">*</span>
            </h4>
            <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-3">
              Describe the browser workflow for this tool (required)
            </p>
            <textarea
              className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800 font-mono resize-none"
              rows={20}
              value={formState.browserWorkflow}
              onChange={(e) => onFormChange('browserWorkflow', e.target.value)}
              placeholder="// Browser workflow goes here"
              required
            />
          </div>
        )}
      </div>
    </div>
  );
}
