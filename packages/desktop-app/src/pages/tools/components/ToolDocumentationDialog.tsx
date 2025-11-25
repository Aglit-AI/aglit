import { Dialog } from '@/components/Dialog';
import { MarkdownRenderer } from '@/components/MarkdownRenderer';
import appDocs from '@/content/tools/app-tools.md?raw';
import browserDocs from '@/content/tools/browser-tools.md?raw';
import mcpDocs from '@/content/tools/mcp-tools.md?raw';
import shellDocs from '@/content/tools/shell-tools.md?raw';
import toolDocs from '@/content/tools/tools.md?raw';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export type ToolDocumentationSection = 'browser-tools' | 'shell-tools' | 'app-tools' | 'mcp-tools';

type LifecycleAnchorId = 'overview' | 'create-tool' | 'update-tool' | 'invoke-tool' | 'delete-tool';

const LIFECYCLE_LINKS: Array<{ id: LifecycleAnchorId; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'create-tool', label: 'Create' },
  { id: 'update-tool', label: 'Update' },
  { id: 'invoke-tool', label: 'Invoke' },
  { id: 'delete-tool', label: 'Delete' },
];

const CATEGORY_LINKS: Array<{ id: ToolDocumentationSection; label: string }> = [
  { id: 'browser-tools', label: 'Browser' },
  { id: 'shell-tools', label: 'Shell' },
  { id: 'app-tools', label: 'App / Desktop' },
  { id: 'mcp-tools', label: 'MCP' },
];

const INCLUDE_PATTERN = /<!--\s*include:([\w.-]+)\s*-->/g;
const includeLookup: Record<string, string> = {
  'browser-tools.md': browserDocs,
  'shell-tools.md': shellDocs,
  'app-tools.md': appDocs,
  'mcp-tools.md': mcpDocs,
};

const expandIncludes = (source: string): string => {
  return source.replace(INCLUDE_PATTERN, (_match, includePath) => {
    const key = includePath?.trim();
    return key && includeLookup[key] ? includeLookup[key] : '';
  });
};

interface ToolDocumentationDialogProps {
  isOpen: boolean;
  onClose: () => void;
  sectionId?: string;
}

export function ToolDocumentationDialog({
  isOpen,
  onClose,
  sectionId,
}: ToolDocumentationDialogProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [activeLifecycleAnchor, setActiveLifecycleAnchor] = useState<LifecycleAnchorId>('overview');
  const [activeCategoryAnchor, setActiveCategoryAnchor] = useState<ToolDocumentationSection | null>(
    null
  );

  const resolvedContent = useMemo(() => expandIncludes(toolDocs), []);

  useEffect(() => {
    if (!isOpen) {
      setActiveLifecycleAnchor('overview');
      setActiveCategoryAnchor(null);
      return;
    }
    if (sectionId) {
      if (LIFECYCLE_LINKS.some(link => link.id === sectionId)) {
        setActiveLifecycleAnchor(sectionId as LifecycleAnchorId);
        setActiveCategoryAnchor(null);
      } else if (CATEGORY_LINKS.some(link => link.id === sectionId)) {
        setActiveCategoryAnchor(sectionId as ToolDocumentationSection);
      }
    }
  }, [isOpen, sectionId]);

  const scrollToAnchor = useCallback((anchorId?: string | null) => {
    if (!containerRef.current || !anchorId) {
      return;
    }
    const target = containerRef.current.querySelector<HTMLElement>(`#${anchorId}`);
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  }, []);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    if (sectionId) {
      scrollToAnchor(sectionId);
    } else {
      scrollToAnchor(activeLifecycleAnchor);
    }
  }, [isOpen, sectionId, activeLifecycleAnchor, scrollToAnchor]);

  const handleLifecycleNav = (anchorId: LifecycleAnchorId) => {
    setActiveLifecycleAnchor(anchorId);
    setActiveCategoryAnchor(null);
    scrollToAnchor(anchorId);
  };

  const handleCategoryNav = (anchorId: ToolDocumentationSection) => {
    setActiveCategoryAnchor(anchorId);
    scrollToAnchor(anchorId);
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title="Tool Builder Documentation"
      maxWidth="5xl"
      contentClassName="p-0"
    >
      <div className="flex flex-col gap-3 border-b border-slate-800/60 px-4 pt-4 sm:px-8 sm:pt-6">
        <div className="flex flex-wrap gap-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
          {LIFECYCLE_LINKS.map(link => (
            <button
              key={link.id}
              type="button"
              onClick={() => handleLifecycleNav(link.id)}
              className={`rounded-full border px-3 py-1 transition ${
                activeLifecycleAnchor === link.id
                  ? 'border-sky-400 text-sky-100 bg-sky-500/20'
                  : 'border-slate-700 text-slate-400 hover:border-slate-500 hover:text-white'
              }`}
            >
              {link.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap gap-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
          {CATEGORY_LINKS.map(link => (
            <button
              key={link.id}
              type="button"
              onClick={() => handleCategoryNav(link.id)}
              className={`rounded-full border px-3 py-1 transition ${
                activeCategoryAnchor === link.id
                  ? 'border-emerald-400 text-emerald-100 bg-emerald-500/20'
                  : 'border-slate-700 text-slate-400 hover:border-slate-500 hover:text-white'
              }`}
            >
              {link.label}
            </button>
          ))}
        </div>
      </div>

      <div
        ref={containerRef}
        className="custom-scrollbar max-h-[65vh] overflow-y-auto px-4 py-4 text-sm text-slate-100 sm:px-8 sm:py-6"
      >
        <MarkdownRenderer content={resolvedContent} className="space-y-4 leading-relaxed" />
      </div>
    </Dialog>
  );
}
