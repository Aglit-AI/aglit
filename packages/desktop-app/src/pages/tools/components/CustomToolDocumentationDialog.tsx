import { Dialog } from '@/components/Dialog';
import { DocsExamples } from '@/components/docs/DocsExamples';
import { useTypedTranslation } from '@/i18n';

import { useCallback, useMemo, useState } from 'react';

import { Wrench } from 'lucide-react';

type CustomDocTabId = 'overview' | 'apis' | 'example';

const CUSTOM_DOC_TABS = [
  { id: 'overview', labelKey: 'toolManagement.customDocs.tabs.overview' },
  { id: 'apis', labelKey: 'toolManagement.customDocs.tabs.apis' },
  { id: 'example', labelKey: 'toolManagement.customDocs.tabs.example' },
] as const satisfies ReadonlyArray<{
  id: CustomDocTabId;
  labelKey:
    | 'toolManagement.customDocs.tabs.overview'
    | 'toolManagement.customDocs.tabs.apis'
    | 'toolManagement.customDocs.tabs.example';
}>;

interface CustomToolDocumentationDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

export function CustomToolDocumentationDialog({
  isOpen,
  onClose,
}: CustomToolDocumentationDialogProps) {
  const { t } = useTypedTranslation();
  const [activeTab, setActiveTab] = useState<CustomDocTabId>('overview');

  const serverPortHint = useMemo(() => {
    if (typeof window !== 'undefined' && typeof (window as any) === 'object') {
      const fromWindow = (window as any).AGLIT_SERVER_PORT;
      if (typeof fromWindow === 'string' && fromWindow.trim().length > 0) {
        return fromWindow.trim();
      }
      if (typeof fromWindow === 'number') {
        return String(fromWindow);
      }
    }
    if (typeof process !== 'undefined' && process?.env) {
      const envPort =
        (typeof process.env.SERVER_PORT === 'string' && process.env.SERVER_PORT.trim()) ||
        (typeof process.env.PORT === 'string' && process.env.PORT.trim());
      if (envPort) {
        return envPort;
      }
    }
    return '49117';
  }, []);

  const toolApiBaseUrl = useMemo(() => `http://localhost:${serverPortHint}`, [serverPortHint]);

  const handleTabChange = useCallback((tabId: CustomDocTabId) => {
    setActiveTab(tabId);
  }, []);

  const toolOperationIds = useMemo(
    () => ({
      create: ['createTool'],
      update: ['updateTool'],
      invoke: ['executeTool'],
      remove: ['deleteTool'],
      write: ['writeToolFile'],
    }),
    []
  );

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      maxWidth="4xl"
      headerContent={
        <div className="flex flex-col gap-4 px-4 pt-4 sm:px-6 sm:pt-6">
          <div className="flex items-center gap-3">
            <Wrench className="h-5 w-5 text-cyan-300" />
            <div>
              <h2 className="text-xl font-semibold text-white">
                {t('toolManagement.customDocs.headerTitle')}
              </h2>
              <p className="text-xs text-slate-400">
                {t('toolManagement.customDocs.headerDescription')}
              </p>
            </div>
          </div>
          <div>
            <div className="flex flex-nowrap items-center gap-1 overflow-x-auto border-b border-slate-800/60 pb-3 scrollbar-thin scrollbar-thumb-slate-700/70 scrollbar-track-transparent">
              {CUSTOM_DOC_TABS.map(tab => {
                const isActive = activeTab === tab.id;
                const tabId = `custom-tool-doc-tab-${tab.id}`;
                const panelId = `custom-tool-doc-panel-${tab.id}`;
                return (
                  <button
                    key={tab.id}
                    id={tabId}
                    role="tab"
                    aria-controls={panelId}
                    aria-selected={isActive}
                    type="button"
                    onClick={() => handleTabChange(tab.id)}
                    className={`flex-shrink-0 rounded-t-lg border-b-2 px-3 py-2 text-sm font-semibold transition flex items-center gap-1.5 ${
                      isActive
                        ? 'border-sky-400 text-sky-100'
                        : 'border-transparent text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {t(tab.labelKey)}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      }
    >
      <div className="space-y-6 text-sm leading-relaxed text-blue-50/90 max-h-[65vh] overflow-y-auto">
        {activeTab === 'overview' && (
          <>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">
                {t('toolManagement.customDocs.overview.whatAreCustomTools.title')}
              </h3>
              <p>
                {t('toolManagement.customDocs.overview.whatAreCustomTools.descriptionPrefix')}{' '}
                <code className="font-mono text-sky-200 bg-slate-800/50 px-1.5 py-0.5 rounded">
                  ~/.aglit-ai/tools/&lt;tool-id&gt;/
                </code>{' '}
                {t('toolManagement.customDocs.overview.whatAreCustomTools.descriptionSuffix')}
              </p>
            </section>

            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">
                {t('toolManagement.customDocs.overview.toolCategories.title')}
              </h3>
              <ul className="list-disc space-y-2 pl-5 text-blue-50/80">
                <li>
                  <span className="font-semibold text-white">
                    {t('toolManagement.customDocs.overview.toolCategories.shellLabel')}
                  </span>{' '}
                  {t('toolManagement.customDocs.overview.toolCategories.shellDescription')}
                </li>
                <li>
                  <span className="font-semibold text-white">
                    {t('toolManagement.customDocs.overview.toolCategories.browserLabel')}
                  </span>{' '}
                  {t('toolManagement.customDocs.overview.toolCategories.browserDescription')}
                </li>
                <li>
                  <span className="font-semibold text-white">
                    {t('toolManagement.customDocs.overview.toolCategories.appLabel')}
                  </span>{' '}
                  {t('toolManagement.customDocs.overview.toolCategories.appDescription')}
                </li>
                <li>
                  <span className="font-semibold text-white">
                    {t('toolManagement.customDocs.overview.toolCategories.mcpLabel')}
                  </span>{' '}
                  {t('toolManagement.customDocs.overview.toolCategories.mcpDescription')}
                </li>
              </ul>
            </section>

            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">
                {t('toolManagement.customDocs.overview.toolStructure.title')}
              </h3>
              <p className="mb-2">
                {t('toolManagement.customDocs.overview.toolStructure.description')}
              </p>
              <div className="rounded-lg bg-slate-950/60 p-3 font-mono text-xs text-slate-300">
                <pre>
                  {`~/.aglit-ai/tools/<tool-id>/
├── tool.json      # Tool metadata and schema
├── main.sh        # Entry point script (or main.py, etc.)
└── README.md      # Optional documentation`}
                </pre>
              </div>
            </section>

            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">
                {t('toolManagement.customDocs.overview.gettingStarted.title')}
              </h3>
              <p>{t('toolManagement.customDocs.overview.gettingStarted.description')}</p>
            </section>
          </>
        )}

        {activeTab === 'apis' && (
          <>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">
                {t('toolManagement.customDocs.apis.createTool.title')}
              </h3>
              <p className="mb-2 text-slate-400">
                {t('toolManagement.customDocs.apis.createTool.description')}
              </p>
              <DocsExamples
                baseUrl={toolApiBaseUrl}
                operationIds={toolOperationIds.create}
                exampleGroup="tools"
              />
            </section>

            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">
                {t('toolManagement.customDocs.apis.updateTool.title')}
              </h3>
              <p className="mb-2 text-slate-400">
                {t('toolManagement.customDocs.apis.updateTool.description')}
              </p>
              <DocsExamples
                baseUrl={toolApiBaseUrl}
                operationIds={toolOperationIds.update}
                exampleGroup="tools"
              />
              <p className="mt-2 text-xs text-slate-400">
                {t('toolManagement.customDocs.apis.updateTool.replaceToolIdPrefix')}{' '}
                <code className="text-sky-200">TOOL_ID</code>{' '}
                {t('toolManagement.customDocs.apis.updateTool.replaceToolIdSuffix')}
              </p>
            </section>

            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">
                {t('toolManagement.customDocs.apis.invokeTool.title')}
              </h3>
              <p className="mb-2 text-slate-400">
                {t('toolManagement.customDocs.apis.invokeTool.description')}
              </p>
              <DocsExamples
                baseUrl={toolApiBaseUrl}
                operationIds={toolOperationIds.invoke}
                exampleIds={['executeTool:shellTool']}
                exampleGroup="tools"
              />
            </section>

            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">
                {t('toolManagement.customDocs.apis.deleteTool.title')}
              </h3>
              <p className="mb-2 text-slate-400">
                {t('toolManagement.customDocs.apis.deleteTool.description')}
              </p>
              <DocsExamples
                baseUrl={toolApiBaseUrl}
                operationIds={toolOperationIds.remove}
                exampleGroup="tools"
              />
              <p className="mt-2 text-xs text-slate-400">
                {t('toolManagement.customDocs.apis.deleteTool.replaceToolIdPrefix')}{' '}
                <code className="text-sky-200">TOOL_ID</code>{' '}
                {t('toolManagement.customDocs.apis.deleteTool.replaceToolIdSuffix')}
              </p>
            </section>
          </>
        )}

        {activeTab === 'example' && (
          <>
            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">
                {t('toolManagement.customDocs.example.mainSh.title')}
              </h3>
              <p className="mb-4 text-slate-400">
                {t('toolManagement.customDocs.example.mainSh.descriptionPrefix')}{' '}
                <code className="text-sky-200">main.sh</code>{' '}
                {t('toolManagement.customDocs.example.mainSh.descriptionSuffix')}
              </p>
              <DocsExamples
                baseUrl={toolApiBaseUrl}
                operationIds={toolOperationIds.write}
                exampleGroup="tools"
              />
            </section>

            <section>
              <h3 className="text-base font-semibold text-sky-200 mb-2">
                {t('toolManagement.customDocs.example.keyConcepts.title')}
              </h3>
              <ul className="list-disc space-y-2 pl-5 text-blue-50/80">
                <li>
                  <span className="font-semibold text-white">
                    {t('toolManagement.customDocs.example.keyConcepts.invokeToolHelperLabel')}
                  </span>{' '}
                  {t('toolManagement.customDocs.example.keyConcepts.invokeToolHelperDescription')}
                </li>
                <li>
                  <span className="font-semibold text-white">
                    {t('toolManagement.customDocs.example.keyConcepts.sessionIdLabel')}
                  </span>{' '}
                  {t('toolManagement.customDocs.example.keyConcepts.sessionIdDescription')}
                </li>
                <li>
                  <span className="font-semibold text-white">
                    {t('toolManagement.customDocs.example.keyConcepts.browserToolsLabel')}
                  </span>{' '}
                  {t('toolManagement.customDocs.example.keyConcepts.browserToolsDescriptionPrefix')}{' '}
                  <code className="text-sky-200">p1_browser</code> (action=navigate),{' '}
                  <code className="text-sky-200">p1_desktop</code> (action=view), and{' '}
                  <code className="text-sky-200">p1_browser</code>{' '}
                  {t('toolManagement.customDocs.example.keyConcepts.browserToolsDescriptionSuffix')}
                </li>
                <li>
                  <span className="font-semibold text-white">
                    {t('toolManagement.customDocs.example.keyConcepts.appToolsLabel')}
                  </span>{' '}
                  {t('toolManagement.customDocs.example.keyConcepts.appToolsDescriptionPrefix')}{' '}
                  <code className="text-sky-200">p1_desktop</code> (action=open){' '}
                  {t('toolManagement.customDocs.example.keyConcepts.appToolsDescriptionSuffix')}
                </li>
              </ul>
            </section>
          </>
        )}
      </div>
    </Dialog>
  );
}
