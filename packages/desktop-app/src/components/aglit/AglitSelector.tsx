import type { AglitWorkspace } from '@/components/aglit/aglitWorkspaceModel';
import { getScopedPackageResourceUrl } from '@/config/api';
import { useEscapeToClose } from '@/hooks/useEscapeToClose';

import { useEffect, useMemo, useRef, useState } from 'react';

import { Check, ChevronDown, RefreshCw } from 'lucide-react';

interface AglitSelectorProps {
  workspaces: readonly AglitWorkspace[];
  selectedId: string;
  onChange: (workspaceId: string) => void;
  onRefresh?: () => Promise<void> | void;
  refreshing?: boolean;
}

type WorkspaceSectionKey = 'user' | 'team' | 'organization' | 'company';

type WorkspaceSection = {
  key: WorkspaceSectionKey;
  label: string;
  options: readonly AglitWorkspace[];
};

const isDefaultScopePlaceholder = (value: string | undefined): boolean => {
  const normalized = value?.trim().toLowerCase() || '';
  return (
    normalized === 'default' ||
    normalized === 'default team' ||
    normalized === 'default org' ||
    normalized === 'default organization' ||
    normalized === 'default-team' ||
    normalized === 'default-org' ||
    normalized === 'default-organization'
  );
};

const toMeaningfulScopePart = (...values: Array<string | undefined>): string | null => {
  for (const value of values) {
    const normalized = value?.trim();
    if (normalized && !isDefaultScopePlaceholder(normalized)) {
      return normalized;
    }
  }
  return null;
};

const toPrimaryWorkspaceName = (workspace: AglitWorkspace): string => {
  if (workspace.kind === 'default') {
    return workspace.label;
  }

  return workspace.label;
};

const toWorkspaceScopeLine = (workspace: AglitWorkspace): string | null => {
  if (workspace.kind === 'default') {
    return 'Aglit AI';
  }

  const scopeParts: string[] = [];
  const companyLabel = toMeaningfulScopePart(workspace.companyName, workspace.companyId);
  const organizationLabel = toMeaningfulScopePart(
    workspace.organizationName,
    workspace.organizationId
  );
  const teamLabel = toMeaningfulScopePart(workspace.teamName, workspace.teamId);

  if (companyLabel) {
    scopeParts.push(companyLabel);
  }
  if (organizationLabel) {
    scopeParts.push(organizationLabel);
  }
  if (teamLabel) {
    scopeParts.push(teamLabel);
  }

  const normalizedScopeParts = scopeParts.filter(
    (part): part is string => typeof part === 'string' && part.trim().length > 0
  );

  if (normalizedScopeParts.length === 0) {
    return null;
  }

  const scopeLine = normalizedScopeParts.join(' > ');
  return scopeLine !== toPrimaryWorkspaceName(workspace) ? scopeLine : null;
};

const getWorkspaceScopeFallback = (workspace: AglitWorkspace): string => {
  if (workspace.kind === 'default') {
    return 'Aglit AI';
  }

  return (
    toMeaningfulScopePart(
      workspace.companyName,
      workspace.companyId,
      workspace.organizationName,
      workspace.organizationId,
      workspace.slug
    ) || 'Managed workspace'
  );
};

const getWorkspaceSectionKey = (workspace: AglitWorkspace): WorkspaceSectionKey => {
  if (workspace.kind === 'default') {
    return 'user';
  }
  if (workspace.teamName || workspace.teamId || workspace.scopeType === 'team') {
    return 'team';
  }
  if (
    workspace.organizationName ||
    workspace.organizationId ||
    workspace.scopeType === 'organization'
  ) {
    return 'organization';
  }
  return 'company';
};

const resolveWorkspaceIconSrc = (workspace: AglitWorkspace): string | null => {
  if (workspace.kind !== 'reference') {
    return null;
  }
  const rawLogo = workspace.companyLogoUrl?.trim() || '';
  const referenceId = workspace.referenceId?.trim() || '';
  if (!rawLogo || !referenceId) {
    return null;
  }
  return getScopedPackageResourceUrl(
    `/system/package-resources/references/${encodeURIComponent(referenceId)}/icon`,
    referenceId
  );
};

export function AglitSelector({
  workspaces,
  selectedId,
  onChange,
  onRefresh,
  refreshing = false,
}: AglitSelectorProps) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEscapeToClose(isOpen, () => setIsOpen(false), 1000);

  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }
      if (containerRef.current?.contains(target)) {
        return;
      }
      setIsOpen(false);
    };

    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [isOpen]);

  const sections = useMemo<WorkspaceSection[]>(() => {
    const definitions: Array<Pick<WorkspaceSection, 'key' | 'label'>> = [
      { key: 'user', label: 'User' },
      { key: 'team', label: 'Team' },
      { key: 'organization', label: 'Organization' },
      { key: 'company', label: 'Company' },
    ];

    return definitions
      .map(definition => ({
        ...definition,
        options: workspaces.filter(
          workspace => getWorkspaceSectionKey(workspace) === definition.key
        ),
      }))
      .filter(section => section.options.length > 0);
  }, [workspaces]);

  const selectedWorkspace =
    workspaces.find(workspace => workspace.id === selectedId) ?? workspaces[0];
  const selectedWorkspaceIconSrc = selectedWorkspace
    ? resolveWorkspaceIconSrc(selectedWorkspace)
    : null;

  if (workspaces.length <= 1 || !selectedWorkspace) {
    return null;
  }

  return (
    <div ref={containerRef} className="relative w-full max-w-[14rem] shrink-0">
      <button
        type="button"
        onClick={() => setIsOpen(current => !current)}
        className="flex w-full items-center gap-2 rounded-[18px] border border-slate-800/90 bg-[linear-gradient(180deg,rgba(15,23,42,0.96),rgba(2,6,23,0.98))] px-2.5 py-1.5 text-left shadow-[0_12px_30px_-22px_rgba(37,99,235,0.45)] transition hover:border-sky-900/60 hover:bg-[linear-gradient(180deg,rgba(15,23,42,0.98),rgba(3,7,18,1))] focus:outline-none focus-visible:border-sky-800/70 focus-visible:ring-1 focus-visible:ring-sky-900/45"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-label="Select Aglit workspace"
      >
        {selectedWorkspaceIconSrc ? (
          <img
            src={selectedWorkspaceIconSrc}
            alt=""
            className="h-[18px] w-[18px] shrink-0 rounded object-contain"
          />
        ) : (
          <span
            aria-hidden="true"
            className="h-[18px] w-[18px] shrink-0 bg-sky-400"
            style={{
              WebkitMaskImage: 'url(/logo-icon.png)',
              maskImage: 'url(/logo-icon.png)',
              WebkitMaskRepeat: 'no-repeat',
              maskRepeat: 'no-repeat',
              WebkitMaskPosition: 'center',
              maskPosition: 'center',
              WebkitMaskSize: 'contain',
              maskSize: 'contain',
            }}
          />
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[10px] font-semibold uppercase tracking-[0.16em] text-sky-400">
            {toWorkspaceScopeLine(selectedWorkspace) ??
              getWorkspaceScopeFallback(selectedWorkspace)}
          </span>
          <span className="block truncate text-[11px] font-semibold leading-[1.2] text-slate-100">
            {toPrimaryWorkspaceName(selectedWorkspace)}
          </span>
        </span>
        <ChevronDown
          size={15}
          className={`shrink-0 text-sky-300 transition ${isOpen ? 'rotate-180' : ''}`}
        />
      </button>

      {isOpen ? (
        <div className="absolute right-0 top-[calc(100%+0.55rem)] z-[1000] w-[19rem] max-w-[min(19rem,calc(100vw-2rem))] rounded-2xl border border-slate-800/90 bg-[linear-gradient(180deg,rgba(15,23,42,0.985),rgba(2,6,23,0.99))] p-2 shadow-[0_30px_80px_-28px_rgba(15,23,42,0.92)] backdrop-blur-xl">
          <div className="flex items-start justify-between gap-3 px-2 pb-2 pt-1">
            <p className="flex-1 text-[11px] leading-4 text-slate-400">
              Choose an Aglit workspace. Chat still opens with its primary assistant.
            </p>
            {onRefresh ? (
              <button
                type="button"
                onClick={() => {
                  void onRefresh();
                }}
                disabled={refreshing}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-slate-700/80 bg-slate-950/70 px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-sky-300 transition hover:border-sky-800/60 hover:text-sky-200 disabled:cursor-wait disabled:opacity-70"
                aria-label="Refresh Aglit workspaces"
              >
                <RefreshCw size={12} className={refreshing ? 'animate-spin' : ''} />
                Refresh
              </button>
            ) : null}
          </div>
          <div className="max-h-[24rem] overflow-y-auto pr-1">
            {sections.map(section => (
              <section key={section.key} className="pb-2 last:pb-0">
                <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-500">
                  {section.label}
                </div>
                <div className="space-y-1">
                  {section.options.map(workspace => {
                    const isSelected = workspace.id === selectedWorkspace.id;
                    const workspaceIconSrc = resolveWorkspaceIconSrc(workspace);
                    return (
                      <button
                        key={`${workspace.kind}-${workspace.id}`}
                        type="button"
                        onClick={() => {
                          onChange(workspace.id);
                          setIsOpen(false);
                        }}
                        className={`flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition ${
                          isSelected
                            ? 'border border-sky-900/40 bg-blue-500/10'
                            : 'hover:bg-slate-900/88'
                        }`}
                      >
                        {workspaceIconSrc ? (
                          <img
                            src={workspaceIconSrc}
                            alt=""
                            className="h-5 w-5 shrink-0 rounded object-contain"
                          />
                        ) : null}
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[10px] font-semibold uppercase tracking-[0.16em] text-sky-500/85">
                            {toWorkspaceScopeLine(workspace) ??
                              getWorkspaceScopeFallback(workspace)}
                          </span>
                          <span className="block truncate text-[13px] font-semibold text-slate-100">
                            {toPrimaryWorkspaceName(workspace)}
                          </span>
                        </span>
                        {isSelected ? <Check size={16} className="shrink-0 text-sky-400" /> : null}
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export { toPrimaryWorkspaceName, toWorkspaceScopeLine };
