import { Fragment, useCallback, useState } from 'react';

import type { AgentConfig } from '@aglit-ai/types';
import { Dialog, Transition } from '@headlessui/react';
import { AlertTriangle, Download, Loader2, X } from 'lucide-react';

import { AgentPreviewCard } from './AgentPreviewCard';

type ImportStep = 'input' | 'preview' | 'importing' | 'success' | 'error';

interface AgentImportDialogProps {
  /** Whether the dialog is open */
  isOpen: boolean;
  /** Callback when the dialog should close */
  onClose: () => void;
  /** Callback to fetch agent preview from URL */
  onFetchPreview: (url: string) => Promise<AgentConfig[]>;
  /** Callback to import the agent */
  onImport: (url: string) => Promise<AgentConfig[]>;
  /** Callback when import is successful */
  onImportSuccess?: (agents: AgentConfig[]) => void;
}

/**
 * AgentImportDialog provides a multi-step flow for importing agents:
 * 1. User enters the import URL
 * 2. System fetches and displays agent preview with security warnings
 * 3. User confirms import after reviewing the agent configuration
 * 4. Agent is imported and user is notified of success
 */
export function AgentImportDialog({
  isOpen,
  onClose,
  onFetchPreview,
  onImport,
  onImportSuccess,
}: AgentImportDialogProps) {
  const [step, setStep] = useState<ImportStep>('input');
  const [importUrl, setImportUrl] = useState('');
  const [previewAgents, setPreviewAgents] = useState<AgentConfig[]>([]);
  const [importedAgents, setImportedAgents] = useState<AgentConfig[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const resetState = useCallback(() => {
    setStep('input');
    setImportUrl('');
    setPreviewAgents([]);
    setImportedAgents([]);
    setError(null);
    setLoading(false);
  }, []);

  const handleClose = useCallback(() => {
    resetState();
    onClose();
  }, [onClose, resetState]);

  const handleFetchPreview = useCallback(async () => {
    if (!importUrl.trim()) {
      setError('Please enter an import URL');
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const agents = await onFetchPreview(importUrl.trim());
      if (!agents || agents.length === 0) {
        throw new Error('No agents found in the import package');
      }
      setPreviewAgents(agents);
      setStep('preview');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch agent preview');
    } finally {
      setLoading(false);
    }
  }, [importUrl, onFetchPreview]);

  const handleConfirmImport = useCallback(async () => {
    setStep('importing');
    setError(null);

    try {
      const agents = await onImport(importUrl.trim());
      setImportedAgents(agents);
      setStep('success');
      onImportSuccess?.(agents);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to import agent');
      setStep('error');
    }
  }, [importUrl, onImport, onImportSuccess]);

  const handleRetry = useCallback(() => {
    setError(null);
    setStep('input');
  }, []);

  return (
    <Transition appear show={isOpen} as={Fragment}>
      <Dialog as="div" className="relative z-50" onClose={handleClose}>
        <Transition.Child
          as={Fragment}
          enter="ease-out duration-200"
          enterFrom="opacity-0"
          enterTo="opacity-100"
          leave="ease-in duration-150"
          leaveFrom="opacity-100"
          leaveTo="opacity-0"
        >
          <div className="fixed inset-0 bg-black/50 backdrop-blur-sm" />
        </Transition.Child>

        <div className="fixed inset-0 overflow-y-auto">
          <div className="flex min-h-full items-center justify-center p-4">
            <Transition.Child
              as={Fragment}
              enter="ease-out duration-200"
              enterFrom="opacity-0 scale-95"
              enterTo="opacity-100 scale-100"
              leave="ease-in duration-150"
              leaveFrom="opacity-100 scale-100"
              leaveTo="opacity-0 scale-95"
            >
              <Dialog.Panel className="w-full max-w-2xl transform rounded-2xl bg-white shadow-2xl transition-all dark:bg-neutral-900">
                {/* Header */}
                <div className="flex items-center justify-between border-b border-neutral-200 px-6 py-4 dark:border-neutral-700">
                  <Dialog.Title className="text-lg font-semibold text-neutral-900 dark:text-white">
                    {step === 'input' && 'Import Agent'}
                    {step === 'preview' && 'Review Agent'}
                    {step === 'importing' && 'Importing Agent...'}
                    {step === 'success' && 'Import Successful'}
                    {step === 'error' && 'Import Failed'}
                  </Dialog.Title>
                  <button
                    onClick={handleClose}
                    className="rounded-lg p-2 text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-700 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>

                {/* Content */}
                <div className="max-h-[70vh] overflow-y-auto px-6 py-4">
                  {/* Step 1: URL Input */}
                  {step === 'input' && (
                    <div className="space-y-4">
                      <p className="text-sm text-neutral-600 dark:text-neutral-300">
                        Enter the URL of the agent you want to import. This could be a shared agent
                        link or a direct download URL.
                      </p>

                      <div>
                        <label
                          htmlFor="import-url"
                          className="block text-sm font-medium text-neutral-700 dark:text-neutral-200"
                        >
                          Import URL
                        </label>
                        <input
                          id="import-url"
                          type="url"
                          value={importUrl}
                          onChange={e => {
                            setImportUrl(e.target.value);
                            setError(null);
                          }}
                          placeholder="https://api.aglit.ai/users/.../agents/..."
                          className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-4 py-2.5 text-sm text-neutral-900 placeholder-neutral-400 transition focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20 dark:border-neutral-600 dark:bg-neutral-800 dark:text-neutral-100 dark:placeholder-neutral-500 dark:focus:border-sky-400"
                          onKeyDown={e => {
                            if (e.key === 'Enter' && !loading) {
                              handleFetchPreview();
                            }
                          }}
                        />
                      </div>

                      {error && (
                        <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-800 dark:bg-red-950/30 dark:text-red-300">
                          <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                          {error}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Step 2: Preview */}
                  {step === 'preview' && previewAgents.length > 0 && (
                    <div className="space-y-4">
                      {previewAgents.map((agent, index) => (
                        <AgentPreviewCard
                          key={agent.id || index}
                          agent={agent}
                          showWarningBanner={index === 0}
                        />
                      ))}
                    </div>
                  )}

                  {/* Step 3: Importing */}
                  {step === 'importing' && (
                    <div className="flex flex-col items-center justify-center py-12">
                      <Loader2 className="h-10 w-10 animate-spin text-sky-500" />
                      <p className="mt-4 text-sm text-neutral-600 dark:text-neutral-300">
                        Importing agent and related resources...
                      </p>
                    </div>
                  )}

                  {/* Step 4: Success */}
                  {step === 'success' && (
                    <div className="space-y-4">
                      <div className="flex flex-col items-center justify-center py-8">
                        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-emerald-100 dark:bg-emerald-900/30">
                          <Download className="h-8 w-8 text-emerald-600 dark:text-emerald-400" />
                        </div>
                        <h3 className="mt-4 text-lg font-semibold text-neutral-900 dark:text-white">
                          Agent Imported Successfully
                        </h3>
                        <p className="mt-2 text-center text-sm text-neutral-600 dark:text-neutral-300">
                          {importedAgents.length === 1
                            ? `"${importedAgents[0]?.name || 'Unnamed Agent'}" has been added to your agents.`
                            : `${importedAgents.length} agents have been added to your library.`}
                        </p>
                      </div>

                      {importedAgents.length > 0 && (
                        <div className="rounded-lg border border-neutral-200 bg-neutral-50 p-4 dark:border-neutral-700 dark:bg-neutral-800/50">
                          <h4 className="text-sm font-medium text-neutral-700 dark:text-neutral-200">
                            Imported Agents:
                          </h4>
                          <ul className="mt-2 space-y-1">
                            {importedAgents.map((agent, index) => (
                              <li
                                key={agent.id || index}
                                className="text-sm text-neutral-600 dark:text-neutral-300"
                              >
                                {agent.name || 'Unnamed Agent'}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Step 5: Error */}
                  {step === 'error' && (
                    <div className="flex flex-col items-center justify-center py-8">
                      <div className="flex h-16 w-16 items-center justify-center rounded-full bg-red-100 dark:bg-red-900/30">
                        <AlertTriangle className="h-8 w-8 text-red-600 dark:text-red-400" />
                      </div>
                      <h3 className="mt-4 text-lg font-semibold text-neutral-900 dark:text-white">
                        Import Failed
                      </h3>
                      <p className="mt-2 text-center text-sm text-red-600 dark:text-red-400">
                        {error || 'An unexpected error occurred while importing the agent.'}
                      </p>
                    </div>
                  )}
                </div>

                {/* Footer */}
                <div className="flex items-center justify-end gap-3 border-t border-neutral-200 px-6 py-4 dark:border-neutral-700">
                  {step === 'input' && (
                    <>
                      <button
                        onClick={handleClose}
                        className="rounded-lg border border-neutral-300 bg-white px-4 py-2 text-sm font-medium text-neutral-700 transition hover:bg-neutral-50 dark:border-neutral-600 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={handleFetchPreview}
                        disabled={loading || !importUrl.trim()}
                        className="flex items-center gap-2 rounded-lg bg-sky-500 px-4 py-2 text-sm font-medium text-white transition hover:bg-sky-600 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-sky-600 dark:hover:bg-sky-500"
                      >
                        {loading ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin" />
                            Loading...
                          </>
                        ) : (
                          <>
                            <Download className="h-4 w-4" />
                            Preview Agent
                          </>
                        )}
                      </button>
                    </>
                  )}

                  {step === 'preview' && (
                    <>
                      <button
                        onClick={() => setStep('input')}
                        className="rounded-lg border border-neutral-300 bg-white px-4 py-2 text-sm font-medium text-neutral-700 transition hover:bg-neutral-50 dark:border-neutral-600 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700"
                      >
                        Back
                      </button>
                      <button
                        onClick={handleConfirmImport}
                        className="flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-medium text-white transition hover:bg-emerald-600 dark:bg-emerald-600 dark:hover:bg-emerald-500"
                      >
                        <Download className="h-4 w-4" />
                        Confirm Import
                      </button>
                    </>
                  )}

                  {step === 'success' && (
                    <button
                      onClick={handleClose}
                      className="rounded-lg bg-sky-500 px-4 py-2 text-sm font-medium text-white transition hover:bg-sky-600 dark:bg-sky-600 dark:hover:bg-sky-500"
                    >
                      Done
                    </button>
                  )}

                  {step === 'error' && (
                    <>
                      <button
                        onClick={handleClose}
                        className="rounded-lg border border-neutral-300 bg-white px-4 py-2 text-sm font-medium text-neutral-700 transition hover:bg-neutral-50 dark:border-neutral-600 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700"
                      >
                        Close
                      </button>
                      <button
                        onClick={handleRetry}
                        className="rounded-lg bg-sky-500 px-4 py-2 text-sm font-medium text-white transition hover:bg-sky-600 dark:bg-sky-600 dark:hover:bg-sky-500"
                      >
                        Try Again
                      </button>
                    </>
                  )}
                </div>
              </Dialog.Panel>
            </Transition.Child>
          </div>
        </div>
      </Dialog>
    </Transition>
  );
}
