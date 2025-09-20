import React, { useMemo, useState } from 'react';

import {
  Code as CodeIcon,
  FileText,
  Globe,
  KeyRound,
  SlidersHorizontal,
  TestTube,
  Timer,
} from 'lucide-react';

import { FlexibleTabs } from '../universal/FlexibleTabs';
import { GradientButton } from '../universal/GradientButton';
import type { CustomToolType, ToolFormState, ToolMetaInfo } from './types';

interface ToolEditorTabsProps {
  formState: ToolFormState;
  errors: Partial<Record<keyof ToolFormState, string>>;
  onFieldChange: <K extends keyof ToolFormState>(field: K, value: ToolFormState[K]) => void;
  meta?: ToolMetaInfo | null;
  onRunTest?: () => void;
  isTesting?: boolean;
  testResult?: string | null;
  canRunTest: boolean;
}

const inputClasses = (hasError: boolean) =>
  `w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors bg-white dark:bg-neutral-800 text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 ${
    hasError ? 'border-red-500 focus:ring-red-400' : 'border-neutral-300 dark:border-neutral-600'
  }`;

const textareaClasses = (hasError: boolean) =>
  `w-full px-3 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors bg-white dark:bg-neutral-800 text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 min-h-[120px] ${
    hasError ? 'border-red-500 focus:ring-red-400' : 'border-neutral-300 dark:border-neutral-600'
  }`;

function formatDate(value?: string) {
  if (!value) return null;
  try {
    return new Date(value).toLocaleString();
  } catch (error) {
    return value;
  }
}

export function ToolEditorTabs({
  formState,
  errors,
  onFieldChange,
  meta,
  onRunTest,
  isTesting = false,
  testResult,
  canRunTest,
}: ToolEditorTabsProps) {
  const [activeTab, setActiveTab] = useState<
    'details' | 'implementation' | 'input' | 'output' | 'security' | 'testing'
  >('details');

  const isCodeTool = formState.type === 'code';

  const createdAtFormatted = useMemo(() => formatDate(meta?.createdAt), [meta?.createdAt]);
  const updatedAtFormatted = useMemo(() => formatDate(meta?.updatedAt), [meta?.updatedAt]);

  const handleTypeChange = (value: string) => {
    onFieldChange('type', value as CustomToolType);
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <FlexibleTabs
        tabs={[
          { id: 'details', name: 'Details', icon: <FileText size={14} /> },
          {
            id: 'implementation',
            name: isCodeTool ? 'Implementation' : 'Workflow',
            icon: isCodeTool ? <CodeIcon size={14} /> : <Globe size={14} />,
          },
          { id: 'input', name: 'Input', icon: <SlidersHorizontal size={14} /> },
          { id: 'output', name: 'Output', icon: <SlidersHorizontal size={14} /> },
          { id: 'security', name: 'Security', icon: <KeyRound size={14} /> },
          { id: 'testing', name: 'Testing', icon: <TestTube size={14} /> },
        ]}
        activeTab={activeTab}
        onTabChange={tabId => setActiveTab(tabId as typeof activeTab)}
      />

      <div className="flex-1 min-h-0 overflow-y-auto">
        {activeTab === 'details' && (
          <div className="p-8 space-y-8">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-400 mb-2">
                    Category
                  </label>
                  <input
                    value={formState.category}
                    onChange={event => onFieldChange('category', event.target.value)}
                    className={inputClasses(Boolean(errors.category))}
                    placeholder="automation"
                  />
                  {errors.category && <p className="text-xs text-red-500 mt-1">{errors.category}</p>}
                </div>

                <div className="text-sm text-neutral-600 dark:text-neutral-400 bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 rounded-lg px-4 py-3">
                  <div className="font-semibold text-neutral-700 dark:text-neutral-200 mb-1">
                    Overview
                  </div>
                  <p>
                    {formState.description.trim() ||
                      'Use the header above to provide a concise description for teammates.'}
                  </p>
                </div>
              </div>

              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-400 mb-2">
                    Tool Type
                  </label>
                  <select
                    value={formState.type}
                    onChange={event => handleTypeChange(event.target.value)}
                    className={inputClasses(false)}
                  >
                    <option value="code">Code Tool</option>
                    <option value="browser">Browser Tool</option>
                  </select>
                </div>

                {(createdAtFormatted || updatedAtFormatted) && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs text-neutral-500 dark:text-neutral-400">
                    {createdAtFormatted && (
                      <div>
                        <span className="font-semibold block text-neutral-600 dark:text-neutral-300">
                          Created
                        </span>
                        <span>{createdAtFormatted}</span>
                      </div>
                    )}
                    {updatedAtFormatted && (
                      <div>
                        <span className="font-semibold block text-neutral-600 dark:text-neutral-300">
                          Updated
                        </span>
                        <span>{updatedAtFormatted}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'details' && (
          <div className="p-8 space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-400 mb-2">
                    Category
                  </label>
                  <input
                    value={formState.category}
                    onChange={event => onFieldChange('category', event.target.value)}
                    className={inputClasses(Boolean(errors.category))}
                    placeholder="automation"
                  />
                  {errors.category && <p className="text-xs text-red-500 mt-1">{errors.category}</p>}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-400 mb-2">
                    Description
                  </label>
                  <textarea
                    value={formState.description}
                    onChange={event => onFieldChange('description', event.target.value)}
                    className={textareaClasses(Boolean(errors.description))}
                    placeholder="Explain what the tool does, usage expectations, and helpful notes"
                    rows={6}
                  />
                  {errors.description && <p className="text-xs text-red-500 mt-1">{errors.description}</p>}
                </div>
              </div>

              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-400 mb-2">
                    Tool Type
                  </label>
                  <select
                    value={formState.type}
                    onChange={event => onFieldChange('type', event.target.value as CustomToolType)}
                    className={inputClasses(false)}
                  >
                    <option value="code">Code Tool</option>
                    <option value="browser">Browser Tool</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-400 mb-2">
                    Setup Instructions
                  </label>
                  <textarea
                    value={formState.setup}
                    onChange={event => onFieldChange('setup', event.target.value)}
                    className={textareaClasses(Boolean(errors.setup))}
                    placeholder="Document any prerequisites, configuration steps, or usage guidance"
                    rows={6}
                  />
                  {errors.setup && <p className="text-xs text-red-500 mt-1">{errors.setup}</p>}
                </div>

                {(createdAtFormatted || updatedAtFormatted) && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs text-neutral-500 dark:text-neutral-400">
                    {createdAtFormatted && (
                      <div>
                        <span className="font-semibold block text-neutral-600 dark:text-neutral-300">
                          Created
                        </span>
                        <span>{createdAtFormatted}</span>
                      </div>
                    )}
                    {updatedAtFormatted && (
                      <div>
                        <span className="font-semibold block text-neutral-600 dark:text-neutral-300">
                          Updated
                        </span>
                        <span>{updatedAtFormatted}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'implementation' && (
          <div className="p-8 space-y-6">
            {isCodeTool ? (
              <>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-400 mb-2">
                      Language
                    </label>
                    <input
                      value={formState.language}
                      onChange={event => onFieldChange('language', event.target.value)}
                      className={inputClasses(Boolean(errors.language))}
                      placeholder="typescript"
                    />
                    {errors.language && <p className="text-xs text-red-500 mt-1">{errors.language}</p>}
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-400 mb-2 flex items-center gap-1">
                      <Timer size={12} /> Max Timeout (ms)
                    </label>
                    <input
                      type="number"
                      value={formState.maxTimeout}
                      onChange={event => onFieldChange('maxTimeout', event.target.value)}
                      className={inputClasses(Boolean(errors.maxTimeout))}
                      placeholder="30000"
                      min={0}
                    />
                    {errors.maxTimeout && <p className="text-xs text-red-500 mt-1">{errors.maxTimeout}</p>}
                  </div>
                  {meta?.codeFilePath && (
                    <div>
                      <span className="block text-xs font-semibold text-neutral-600 dark:text-neutral-400 mb-2">
                        Source File
                      </span>
                      <p className="text-xs text-neutral-500 dark:text-neutral-400 break-all border border-neutral-200 dark:border-neutral-700 rounded-lg px-3 py-2 bg-neutral-50 dark:bg-neutral-900/40">
                        {meta.codeFilePath}
                      </p>
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-400 mb-2">
                    Code Snippet
                  </label>
                  <textarea
                    value={formState.code}
                    onChange={event => onFieldChange('code', event.target.value)}
                    className={`${textareaClasses(Boolean(errors.code))} font-mono min-h-[240px] whitespace-pre`}
                    placeholder={`export async function run(...) {
  // Implementation
}`}
                  />
                  {errors.code && <p className="text-xs text-red-500 mt-1">{errors.code}</p>}
                </div>

              </>
            ) : (
              <>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-400 mb-2">
                      Starting URL
                    </label>
                    <input
                      value={formState.browserStartUrl}
                      onChange={event => onFieldChange('browserStartUrl', event.target.value)}
                      className={inputClasses(Boolean(errors.browserStartUrl))}
                      placeholder="https://example.com"
                    />
                    {errors.browserStartUrl && (
                      <p className="text-xs text-red-500 mt-1">{errors.browserStartUrl}</p>
                    )}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-400 mb-2">
                    Workflow Steps
                  </label>
                  <textarea
                    value={formState.browserWorkflow}
                    onChange={event => onFieldChange('browserWorkflow', event.target.value)}
                    className={`${textareaClasses(Boolean(errors.browserWorkflow))} min-h-[220px] font-mono whitespace-pre-wrap`}
                    placeholder="Describe the browser automation steps, selectors, and expected outcomes"
                  />
                  {errors.browserWorkflow && (
                    <p className="text-xs text-red-500 mt-1">{errors.browserWorkflow}</p>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {activeTab === 'input' && (
          <div className="p-8 space-y-6">
            <div>
              <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-400 mb-2">
                Input Schema (JSON)
              </label>
              <textarea
                value={formState.inputSchemaText}
                onChange={event => onFieldChange('inputSchemaText', event.target.value)}
                className={`${textareaClasses(Boolean(errors.inputSchemaText))} font-mono min-h-[220px]`}
                placeholder={`{
  "properties": {
    "query": { "type": "string" }
  }
}`}
              />
              {errors.inputSchemaText && (
                <p className="text-xs text-red-500 mt-1">{errors.inputSchemaText}</p>
              )}
            </div>
          </div>
        )}

        {activeTab === 'output' && (
          <div className="p-8 space-y-6">
            <div>
              <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-400 mb-2">
                Output Schema (JSON)
              </label>
              <textarea
                value={formState.outputSchemaText}
                onChange={event => onFieldChange('outputSchemaText', event.target.value)}
                className={`${textareaClasses(Boolean(errors.outputSchemaText))} font-mono min-h-[220px]`}
                placeholder={`{
  "type": "object",
  "properties": {
    "results": { "type": "array" }
  }
}`}
              />
              {errors.outputSchemaText && (
                <p className="text-xs text-red-500 mt-1">{errors.outputSchemaText}</p>
              )}
            </div>
          </div>
        )}

        {activeTab === 'security' && (
          <div className="p-8 space-y-6">
            <div>
              <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-400 mb-2">
                Security Notes
              </label>
              <textarea
                value={formState.security}
                onChange={event => onFieldChange('security', event.target.value)}
                className={`${textareaClasses(Boolean(errors.security))} min-h-[220px]`}
                placeholder="Outline guardrails, permissions, or sensitive data requirements..."
              />
              {errors.security && <p className="text-xs text-red-500 mt-1">{errors.security}</p>}
            </div>

            {(createdAtFormatted || updatedAtFormatted) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs text-neutral-500 dark:text-neutral-400">
                {createdAtFormatted && (
                  <div>
                    <span className="font-semibold block text-neutral-600 dark:text-neutral-300">
                      Created
                    </span>
                    <span>{createdAtFormatted}</span>
                  </div>
                )}
                {updatedAtFormatted && (
                  <div>
                    <span className="font-semibold block text-neutral-600 dark:text-neutral-300">
                      Updated
                    </span>
                    <span>{updatedAtFormatted}</span>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {activeTab === 'testing' && (
          <div className="p-8 space-y-6">
            <div>
              <label className="block text-xs font-semibold text-neutral-600 dark:text-neutral-400 mb-2">
                Test Cases (JSON array)
              </label>
              <textarea
                value={formState.testCasesText}
                onChange={event => onFieldChange('testCasesText', event.target.value)}
                className={`${textareaClasses(Boolean(errors.testCasesText))} font-mono min-h-[220px]`}
                placeholder={`[
  {
    "name": "Happy path",
    "input": {},
    "expectedOutput": {}
  }
]`}
              />
              {errors.testCasesText && (
                <p className="text-xs text-red-500 mt-1">{errors.testCasesText}</p>
              )}
            </div>

            <div className="flex items-center gap-3">
              <GradientButton onClick={onRunTest} disabled={!canRunTest || isTesting} variant="subtle">
                {isTesting ? 'Testing...' : 'Run Test'}
              </GradientButton>
              {!canRunTest && (
                <span className="text-xs text-neutral-500 dark:text-neutral-400">
                  Save the tool before running tests
                </span>
              )}
            </div>

            {testResult && (
              <div className="bg-neutral-50 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 rounded-lg p-4">
                <pre className="text-xs text-neutral-800 dark:text-neutral-200 whitespace-pre-wrap">
                  {testResult}
                </pre>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
