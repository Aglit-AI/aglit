import { ArrowUpRight, Globe, Send, Monitor, Smartphone } from 'lucide-react';
import { useId, useRef, useState } from 'react';

import { openExternalUrl } from '../../../utils/externalLinks';
import { Dialog } from '../../Dialog';
import { workspacePrompts, type WorkspacePromptKey } from './workspacePrompts';

const tabs = [
  {
    label: 'Computer', icon: Monitor,
    key: 'computer',
    docs: 'set-up-with-an-ai-agent',
  },
  {
    label: 'Device', icon: Smartphone,
    key: 'device',
    docs: 'phones-and-connected-equipment',
  },
  {
    label: 'Project view', icon: Globe,
    key: 'project',
    docs: 'display-your-project-in-aglit',
  },
] as const;

export default function AddWorkspaceDisplay({ onStartChat, onClose }: {
  onStartChat: (key: WorkspacePromptKey) => Promise<void>;
  onClose: () => void;
}) {
  const id = useId();
  const [tab, setTab] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const sending = useRef(false);
  const { key, docs } = tabs[tab];
  const dev = window.location.hostname === 'console.dev.aglit.ai';
  const section = !dev && docs === 'display-your-project-in-aglit' ? 'shared-project-folders' : docs;
  const href = `https://${dev ? 'dev.' : ''}aglit.ai/docs/#${section}`;
  const start = async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(false);
    try {
      await onStartChat(key);
      onClose();
    } catch {
      sending.current = false;
      setError(true);
      setBusy(false);
    }
  };
  return (
    <Dialog isOpen onClose={onClose} title="Add a view" showHeaderIcon={false} maxWidth="lg" sheetOnCompact>
      <div className="space-y-5 text-sm leading-6">
        <div role="tablist" aria-label="View type" className="flex gap-1 rounded-xl bg-[var(--aglit-new-chat-stage)] p-1">
          {tabs.map(({ label, icon: Icon }, index) => (
            <button key={label} type="button" role="tab" id={id + index} aria-selected={tab === index}
              tabIndex={tab === index ? 0 : -1} aria-controls={id + '-panel'}
              className="flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-lg text-xs font-medium sm:text-sm aria-selected:bg-[var(--aglit-new-chat-surface)] aria-selected:shadow-sm"
              disabled={busy} onClick={() => { setError(false); setTab(index); }}
              onKeyDown={event => {
                const next = new Map([
                  ['ArrowLeft', (index + tabs.length - 1) % tabs.length],
                  ['ArrowRight', (index + 1) % tabs.length],
                  ['Home', 0], ['End', tabs.length - 1],
                ]).get(event.key);
                if (next === undefined) return;
                event.preventDefault();
                setError(false);
                setTab(next);
                document.getElementById(id + next)?.focus();
              }}>
              <Icon size={16} aria-hidden="true" className="hidden sm:block" />{label}
            </button>
          ))}
        </div>
        <div role="tabpanel" id={id + '-panel'} aria-labelledby={id + tab} className="space-y-3">
          <blockquote className="rounded-xl bg-[var(--aglit-new-chat-canvas)] p-4">“{workspacePrompts[key]}”</blockquote>
          {error && <p role="alert">Couldn’t confirm delivery. Check your chats before trying again.</p>}
          <div className="flex items-center justify-between gap-3">
            <a href={href} target="_blank" rel="noopener noreferrer"
              onClick={event => { if (openExternalUrl(href)) event.preventDefault(); }}
              className="inline-flex min-h-10 items-center gap-1 text-sm hover:underline">
              View docs <ArrowUpRight size={14} aria-hidden="true" />
            </a>
            <button type="button" onClick={event => { if (event.isTrusted) void start(); }} disabled={busy}
              className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-[var(--aglit-new-chat-ink)] px-4 font-medium text-[var(--aglit-new-chat-surface)] disabled:opacity-60">
              <Send size={16} aria-hidden="true" />{busy ? 'Sending…' : 'Send prompt'}
            </button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
