import { useTypedTranslation } from '@/i18n';

import { useEffect, useMemo, useState } from 'react';

import { ROOT_AGENT_ID } from '../../../../components/chat/dialog/types';
import { executeTool } from '../../../../hooks/useToolsAPI';
import { Agent } from '../../../../stores/agentStore';

interface AgentVersionsProps {
  agent: Agent;
}

export function AgentVersions({ agent }: AgentVersionsProps) {
  const { t, i18n } = useTypedTranslation();
  // Versions state
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [versionHistory, setVersionHistory] = useState<{
    agentId: string;
    versions: Array<{ version: number; createdAt: string; createdBy: string; changelog?: string }>;
    currentVersion: number;
  } | null>(null);
  const [fromVersion, setFromVersion] = useState<number | null>(null);
  const [toVersion, setToVersion] = useState<number | null>(null);
  const [deltaLoading, setDeltaLoading] = useState(false);
  const [delta, setDelta] = useState<{
    fromVersion: number;
    toVersion: number;
    changes: Array<{
      field: string;
      type: 'added' | 'removed' | 'modified';
      description: string;
      oldValue?: any;
      newValue?: any;
    }>;
    summary?: { added: number; removed: number; modified: number; unchanged: number };
  } | null>(null);

  // Fetch version history when component mounts
  useEffect(() => {
    if (!agent?.id) return;
    let aborted = false;
    (async () => {
      try {
        setVersionsLoading(true);
        const result = await executeTool({
          toolName: 'p1_agent',
          args: { action: 'list_versions', agentId: agent.id },
          agentId: ROOT_AGENT_ID, // System tools must use root-agent
          x_aglit_ai_tool_reason: 'UI: Fetch agent version history',
        });
        if (aborted) return;

        if (result.isError || !result.data) {
          setVersionHistory(null);
          return;
        }

        const data = result.data as {
          agentId?: string;
          versions: Array<{
            version: number;
            createdAt: string;
            createdBy?: string;
            changelog?: string;
          }>;
          currentVersion?: number;
        };

        // Handle empty version response
        if (!data.versions || data.versions.length === 0) {
          setVersionHistory(null);
        } else {
          setVersionHistory({
            agentId: data.agentId || agent.id,
            versions: data.versions.map(v => ({
              ...v,
              createdBy: v.createdBy || t('agents.versionHistoryPanel.systemActor'),
            })),
            currentVersion: data.currentVersion || 1,
          });
        }

        // Version selection is now handled by separate useEffect
      } catch {
        // Silently handle errors - empty state will be shown
      } finally {
        if (!aborted) setVersionsLoading(false);
      }
    })();
    return () => {
      aborted = true;
    };
  }, [agent?.id]);

  // Fetch delta when versions selected
  useEffect(() => {
    if (!agent?.id || !fromVersion || !toVersion) {
      setDelta(null);
      return;
    }
    let aborted = false;
    (async () => {
      try {
        setDeltaLoading(true);
        const result = await executeTool({
          toolName: 'p1_agent',
          args: { action: 'compare_versions', agentId: agent.id, fromVersion, toVersion },
          agentId: ROOT_AGENT_ID, // System tools must use root-agent
          x_aglit_ai_tool_reason: 'UI: Compare agent versions',
        });
        if (aborted) return;

        if (result.isError || !result.data) {
          setDelta(null);
          return;
        }

        // The tool returns delta in a different format, transform it
        const data = result.data as unknown as {
          agentId: string;
          fromVersion: number;
          toVersion: number;
          delta?: {
            added?: Record<string, unknown>;
            removed?: Record<string, unknown>;
            changed?: Record<string, { old: unknown; new: unknown }>;
          };
        };

        if (!data.delta) {
          setDelta(null);
          return;
        }

        // Transform tool output to component's expected format
        const changes: Array<{
          field: string;
          type: 'added' | 'removed' | 'modified';
          description: string;
          oldValue?: any;
          newValue?: any;
        }> = [];

        if (data.delta.added) {
          for (const [field, value] of Object.entries(data.delta.added)) {
            changes.push({
              field,
              type: 'added',
              description: t('agents.versionHistoryPanel.changeDescription.added', { field }),
              newValue: value,
            });
          }
        }

        if (data.delta.removed) {
          for (const [field, value] of Object.entries(data.delta.removed)) {
            changes.push({
              field,
              type: 'removed',
              description: t('agents.versionHistoryPanel.changeDescription.removed', { field }),
              oldValue: value,
            });
          }
        }

        if (data.delta.changed) {
          for (const [field, value] of Object.entries(data.delta.changed)) {
            changes.push({
              field,
              type: 'modified',
              description: t('agents.versionHistoryPanel.changeDescription.modified', { field }),
              oldValue: value.old,
              newValue: value.new,
            });
          }
        }

        setDelta({
          fromVersion: data.fromVersion,
          toVersion: data.toVersion,
          changes,
          summary: {
            added: Object.keys(data.delta.added || {}).length,
            removed: Object.keys(data.delta.removed || {}).length,
            modified: Object.keys(data.delta.changed || {}).length,
            unchanged: 0,
          },
        });
      } catch {
        // Silently handle errors - empty state will be shown
      } finally {
        if (!aborted) setDeltaLoading(false);
      }
    })();
    return () => {
      aborted = true;
    };
  }, [agent?.id, fromVersion, t, toVersion]);

  // Set default version selections when version history changes
  useEffect(() => {
    if (!versionHistory?.versions?.length) return;

    const versions = versionHistory.versions;
    if (versions.length >= 2) {
      // Sort versions by creation date (most recent first)
      const sortedVersions = [...versions].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
      setToVersion(sortedVersions[0].version); // Latest version
      setFromVersion(sortedVersions[1].version); // Second-to-latest version
    } else if (versions.length === 1) {
      // If only 1 version, compare latest to latest
      setToVersion(versions[0].version);
      setFromVersion(versions[0].version);
    }
  }, [versionHistory]);

  const versionOptions = useMemo(() => versionHistory?.versions ?? [], [versionHistory]);

  return (
    <div className="p-8 space-y-4 flex-1 min-h-0 flex flex-col">
      {versionsLoading ? (
        <div className="text-sm text-neutral-600 dark:text-neutral-400">
          {t('agents.versionHistoryPanel.loadingHistory')}
        </div>
      ) : !versionHistory || versionOptions.length === 0 ? (
        <div className="space-y-3">
          <div className="text-sm text-neutral-600 dark:text-neutral-400">
            <div className="space-y-2">
              <div>
                {t('agents.versionHistoryPanel.empty.currentVersionPrefix')}{' '}
                <span className="font-medium text-neutral-800 dark:text-neutral-200">
                  {t('agents.versionHistoryPanel.empty.currentVersionValue')}
                </span>
              </div>
              <div className="text-xs text-neutral-500 dark:text-neutral-400">
                {t('agents.versionHistoryPanel.empty.nextVersionHint')}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-3">
            <div className="text-xs text-neutral-700 dark:text-neutral-300">
              {t('agents.versionHistoryPanel.compareLabel')}
            </div>
            <select
              className="px-2 py-1.5 border border-neutral-300 dark:border-neutral-600 rounded-md text-xs bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100"
              value={fromVersion || ''}
              onChange={e => setFromVersion(e.target.value ? parseInt(e.target.value, 10) : null)}
            >
              <option value="">{t('agents.versionHistoryPanel.selectFrom')}</option>
              {versionOptions.map(v => (
                <option key={v.version} value={v.version}>
                  {v.version} — {new Date(v.createdAt).toLocaleString(i18n.language)}
                </option>
              ))}
            </select>
            <div className="text-xs text-neutral-700 dark:text-neutral-300">
              {t('agents.versionHistoryPanel.toLabel')}
            </div>
            <select
              className="px-2 py-1.5 border border-neutral-300 dark:border-neutral-600 rounded-md text-xs bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100"
              value={toVersion || ''}
              onChange={e => setToVersion(e.target.value ? parseInt(e.target.value, 10) : null)}
            >
              <option value="">{t('agents.versionHistoryPanel.selectTo')}</option>
              {versionOptions.map(v => (
                <option key={v.version} value={v.version}>
                  {v.version} — {new Date(v.createdAt).toLocaleString(i18n.language)}
                </option>
              ))}
            </select>
          </div>

          <div className="flex-1 min-h-0 overflow-auto border border-neutral-200 dark:border-neutral-700 rounded-lg p-4 bg-white dark:bg-neutral-900/30">
            {!fromVersion || !toVersion ? (
              <div className="text-xs text-neutral-600 dark:text-neutral-400">
                {t('agents.versionHistoryPanel.selectTwoVersions')}
              </div>
            ) : deltaLoading ? (
              <div className="text-xs text-neutral-600 dark:text-neutral-400">
                {t('agents.versionHistoryPanel.loadingDelta')}
              </div>
            ) : !delta ? (
              <div className="text-xs text-neutral-600 dark:text-neutral-400">
                {fromVersion === toVersion
                  ? t('agents.versionHistoryPanel.sameVersionNoDifferences')
                  : t('agents.versionHistoryPanel.noDifferences')}
              </div>
            ) : (
              <div className="space-y-2">
                {delta.summary && (
                  <div className="text-xs text-neutral-700 dark:text-neutral-300">
                    {t('agents.versionHistoryPanel.summary', {
                      added: delta.summary.added,
                      removed: delta.summary.removed,
                      modified: delta.summary.modified,
                    })}
                  </div>
                )}
                {delta.changes.map((c, idx) => (
                  <div
                    key={idx}
                    className="text-xs p-2 rounded border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800/40"
                  >
                    <div className="font-medium text-neutral-800 dark:text-neutral-200">
                      {c.field} — {c.type}
                    </div>
                    <div className="text-neutral-700 dark:text-neutral-300">{c.description}</div>
                    {'oldValue' in c || 'newValue' in c ? (
                      <div className="mt-1 grid grid-cols-2 gap-2">
                        <div>
                          <div className="text-[10px] uppercase text-neutral-500">
                            {t('agents.versionHistoryPanel.oldLabel')}
                          </div>
                          <pre className="text-[11px] whitespace-pre-wrap break-words bg-white dark:bg-neutral-900 p-2 rounded border border-neutral-200 dark:border-neutral-700 max-h-40 overflow-auto">
                            {JSON.stringify(c.oldValue, null, 2)}
                          </pre>
                        </div>
                        <div>
                          <div className="text-[10px] uppercase text-neutral-500">
                            {t('agents.versionHistoryPanel.newLabel')}
                          </div>
                          <pre className="text-[11px] whitespace-pre-wrap break-words bg-white dark:bg-neutral-900 p-2 rounded border border-neutral-200 dark:border-neutral-700 max-h-40 overflow-auto">
                            {JSON.stringify(c.newValue, null, 2)}
                          </pre>
                        </div>
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
