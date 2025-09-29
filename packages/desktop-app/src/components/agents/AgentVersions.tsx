import { useEffect, useMemo, useState } from 'react';

import api from '../../hooks/api';
import { Agent } from '../../stores/agentStore';

interface AgentVersionsProps {
  agent: Agent;
}

export function AgentVersions({ agent }: AgentVersionsProps) {
  // Versions state
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [versionsError, setVersionsError] = useState<string | null>(null);
  const [versionHistory, setVersionHistory] = useState<{
    agentId: string;
    versions: Array<{ version: number; createdAt: string; createdBy: string; changelog?: string }>;
    currentVersion: number;
  } | null>(null);
  const [fromVersion, setFromVersion] = useState<number | null>(null);
  const [toVersion, setToVersion] = useState<number | null>(null);
  const [deltaLoading, setDeltaLoading] = useState(false);
  const [deltaError, setDeltaError] = useState<string | null>(null);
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
        setVersionsError(null);
        const data = await api.call<{
          agentId: string;
          versions: Array<{ version: number; createdAt: string; createdBy: string; changelog?: string }>;
          currentVersion: number;
        }>({ method: 'GET', path: `/agents/${agent.id}/versions` });
        if (aborted) return;
        setVersionHistory(data);

        // Version selection is now handled by separate useEffect
      } catch (e: any) {
        if (!aborted) {
          // For 404 errors (no version history), create a default version entry
          if (e?.message?.includes('404') || e?.message?.includes('version history')) {
            const defaultVersionHistory = {
              agentId: agent.id,
              versions: [
                {
                  version: 1,
                  createdAt: new Date().toISOString(),
                  createdBy: 'system',
                  changelog: 'Initial version',
                },
              ],
              currentVersion: 1,
            };
            setVersionHistory(defaultVersionHistory);
            // Clear any error state since we successfully created default version
            setVersionsError(null);
          } else {
            setVersionsError(e?.message || 'Failed to load versions');
          }
        }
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
      setDeltaError(null);
      return;
    }
    let aborted = false;
    (async () => {
      try {
        setDeltaLoading(true);
        setDeltaError(null);
        const data = await api.call<{ delta?: any }>({
          method: 'GET',
          path: `/agents/${agent.id}/compare/${fromVersion}/${toVersion}`,
        });
        if (aborted) return;
        setDelta(data?.delta || null);
      } catch (e: any) {
        if (!aborted) setDeltaError(e?.message || 'Failed to load version delta');
      } finally {
        if (!aborted) setDeltaLoading(false);
      }
    })();
    return () => {
      aborted = true;
    };
  }, [agent?.id, fromVersion, toVersion]);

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
          Loading version history…
        </div>
      ) : versionsError ? (
        <div className="space-y-3">
          <div className="text-sm text-neutral-600 dark:text-neutral-400">
            {versionsError.includes('version history') || versionsError.includes('404') ? (
              <div className="space-y-2">
                <div>
                  This agent is currently on version{' '}
                  <span className="font-medium text-neutral-800 dark:text-neutral-200">v1</span>
                </div>
                <div className="text-xs text-neutral-500 dark:text-neutral-400">
                  Making changes to tools or description will create version v1.1
                </div>
              </div>
            ) : (
              `Error loading versions: ${versionsError}`
            )}
          </div>
        </div>
      ) : !versionHistory || versionOptions.length === 0 ? (
        <div className="space-y-3">
          <div className="text-sm text-neutral-600 dark:text-neutral-400">
            <div className="space-y-2">
              <div>
                This agent is currently on version{' '}
                <span className="font-medium text-neutral-800 dark:text-neutral-200">v1.0</span>
              </div>
              <div className="text-xs text-neutral-500 dark:text-neutral-400">
                Making changes to tools or description will create version v1.1
              </div>
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-3">
            <div className="text-xs text-neutral-700 dark:text-neutral-300">Compare</div>
            <select
              className="px-2 py-1.5 border border-neutral-300 dark:border-neutral-600 rounded-md text-xs bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100"
              value={fromVersion || ''}
              onChange={e => setFromVersion(e.target.value ? parseInt(e.target.value, 10) : null)}
            >
              <option value="">Select from…</option>
              {versionOptions.map(v => (
                <option key={v.version} value={v.version}>
                  {v.version} — {new Date(v.createdAt).toLocaleString()}
                </option>
              ))}
            </select>
            <div className="text-xs text-neutral-700 dark:text-neutral-300">to</div>
            <select
              className="px-2 py-1.5 border border-neutral-300 dark:border-neutral-600 rounded-md text-xs bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100"
              value={toVersion || ''}
              onChange={e => setToVersion(e.target.value ? parseInt(e.target.value, 10) : null)}
            >
              <option value="">Select to…</option>
              {versionOptions.map(v => (
                <option key={v.version} value={v.version}>
                  {v.version} — {new Date(v.createdAt).toLocaleString()}
                </option>
              ))}
            </select>
          </div>

          <div className="flex-1 min-h-0 overflow-auto border border-neutral-200 dark:border-neutral-700 rounded-lg p-4 bg-white dark:bg-neutral-900/30">
            {!fromVersion || !toVersion ? (
              <div className="text-xs text-neutral-600 dark:text-neutral-400">
                Select two versions to compare.
              </div>
            ) : deltaLoading ? (
              <div className="text-xs text-neutral-600 dark:text-neutral-400">Loading delta…</div>
            ) : deltaError ? (
              <div className="text-xs text-red-600">{deltaError}</div>
            ) : !delta ? (
              <div className="text-xs text-neutral-600 dark:text-neutral-400">No differences.</div>
            ) : (
              <div className="space-y-2">
                {delta.summary && (
                  <div className="text-xs text-neutral-700 dark:text-neutral-300">
                    Changes — Added {delta.summary.added}, Removed {delta.summary.removed}, Modified{' '}
                    {delta.summary.modified}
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
                          <div className="text-[10px] uppercase text-neutral-500">Old</div>
                          <pre className="text-[11px] whitespace-pre-wrap break-words bg-white dark:bg-neutral-900 p-2 rounded border border-neutral-200 dark:border-neutral-700 max-h-40 overflow-auto">
                            {JSON.stringify(c.oldValue, null, 2)}
                          </pre>
                        </div>
                        <div>
                          <div className="text-[10px] uppercase text-neutral-500">New</div>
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
