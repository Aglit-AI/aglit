import { useState } from 'react';

import type { LiveStream } from '@aglit-ai/types';
import { WELL_KNOWN_APP_IDS } from '@aglit-ai/types';

import { CollapsedStreamPreview } from '../components/chat/live-stream/CollapsedStreamPreview';
import { StreamPreviewTray } from '../components/chat/live-stream/StreamPreviewTray';
import { TerminalsGroupTile } from '../components/chat/live-stream/TerminalsGroupTile';
import { groupTerminalLiveStreams } from '../components/chat/live-stream/groupTerminalLiveStreams';
import { scopedConversationKey, useSessionConversationStore } from '../stores/sessionConversationStore';

const SESSION_ID = 'preview-terminal-group';
const NOW = Date.now();

const screen = (title: string, accent: string) =>
  `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="520" height="300"><rect width="520" height="300" fill="#f8fafc"/><rect width="520" height="34" fill="${accent}"/><text x="16" y="23" font-family="sans-serif" font-size="15" fill="white">${title}</text><rect x="24" y="60" width="300" height="18" rx="4" fill="#cbd5e1"/><rect x="24" y="92" width="460" height="10" rx="4" fill="#e2e8f0"/><rect x="24" y="112" width="420" height="10" rx="4" fill="#e2e8f0"/><rect x="24" y="140" width="200" height="120" rx="8" fill="#e0f2fe"/><rect x="244" y="140" width="240" height="120" rx="8" fill="#ede9fe"/></svg>`
  )}`;
const FRAME_IMAGES: Record<string, string> = {
  browser: screen('Pull request - Review', '#2563eb'),
  desktop: screen('Finder - Desktop', '#334155'),
};
const TERMINAL_NAMES = ['pnpm test runtime-ui', 'vite dev server', 'git status', 'premerge check', 'tail api log', 'zsh'];

const stream = (streamId: string, appId: string, name: string, minutesAgo: number): LiveStream => ({
  streamId,
  appId,
  appName: appId === WELL_KNOWN_APP_IDS.TERMINAL ? 'Terminal' : appId === 'desktop' ? 'Desktop' : 'Browser',
  windowId: streamId,
  windowName: name,
  displayName: name,
  timestamp: NOW - minutesAgo * 60000,
  createdAt: NOW - minutesAgo * 60000,
  sessionId: SESSION_ID,
  employeeId: 'preview',
  status: 'running',
});

// Newest first, as the strip orders them.
const STREAMS: LiveStream[] = [
  ...TERMINAL_NAMES.slice(0, 2).map((name, index) =>
    stream(`terminal-${index}`, WELL_KNOWN_APP_IDS.TERMINAL, name, 2 + index * 3)
  ),
  stream('browser', 'browser', 'Pull request - Review', 9),
  ...TERMINAL_NAMES.slice(2).map((name, index) =>
    stream(`terminal-${index + 2}`, WELL_KNOWN_APP_IDS.TERMINAL, name, 14 + index * 6)
  ),
  stream('desktop', 'desktop', 'Desktop', 60),
];

// Terminal thumbnails show the last submitted command from the chat's tool history.
const TERMINAL_COMMANDS = [
  'pnpm test --filter runtime-ui',
  'pnpm exec vite --port 5174',
  'git status --short',
  'node scripts/dev/premerge-compile-check.cjs',
  'tail -f logs/api.log',
  'ls -la',
];
useSessionConversationStore.setState(state => ({
  conversations: {
    ...state.conversations,
    [scopedConversationKey(SESSION_ID, { deviceId: null, employeeId: 'preview' })]: {
      id: SESSION_ID,
      employeeId: 'preview',
      sessionContext: {},
      messages: [],
      toolExecutions: TERMINAL_COMMANDS.map((text, index) => ({
        id: `preview-exec-${index}`,
        toolId: 'p1_terminal',
        toolName: 'p1_terminal',
        status: 'completed',
        approvalStatus: 'approved',
        arguments: { action: 'type', windowId: `terminal-${index}`, text, submit_command: true },
        timestamp: NOW - (index + 1) * 60000,
      })),
    } as never,
  },
}));

function Strip({ grouped }: { grouped: boolean }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const items = grouped
    ? groupTerminalLiveStreams(STREAMS)
    : STREAMS.map(entry => ({ kind: 'stream' as const, stream: entry }));
  const pick = (entry: LiveStream) => {
    setSelected(entry.streamId);
    setOpened(entry.displayName ?? entry.streamId);
  };
  return (
    <div className="space-y-2">
      <StreamPreviewTray>
        {items.map(item =>
          item.kind === 'terminals' ? (
            <TerminalsGroupTile
              key="terminals"
              sessionId={SESSION_ID}
              streams={item.streams}
              selectedStreamId={selected}
              onSelect={pick}
              allowLiveWebRtcPreview={false}
            />
          ) : (
            <CollapsedStreamPreview
              key={item.stream.streamId}
              sessionId={SESSION_ID}
              streamId={item.stream.streamId}
              stream={item.stream}
              displayName={item.stream.displayName}
              previewImageSrc={FRAME_IMAGES[item.stream.streamId] ?? null}
              selected={item.stream.streamId === selected}
              allowLiveWebRtcPreview={false}
              onExpand={() => pick(item.stream)}
            />
          )
        )}
      </StreamPreviewTray>
      <p className="text-xs text-slate-400" data-testid="opened-stream">
        {opened ? `Opened: ${opened}` : 'Tap a tile. Hover (mouse) or long-press (touch) expands the strip.'}
      </p>
    </div>
  );
}

export default function TerminalGroupPreview() {
  const params = new URLSearchParams(window.location.search);
  if (params.get('viewport') === 'phone') {
    return (
      <main className="min-h-screen bg-slate-950 p-4 text-slate-100">
        <iframe
          title="Terminals tile at 390 CSS pixels"
          src="?surface=terminal-group"
          width={390}
          height={720}
          className="block border border-white/10"
        />
      </main>
    );
  }
  return (
    <main className="min-h-screen bg-slate-950 p-4 text-slate-100 sm:p-8">
      <h1 className="text-lg font-semibold">Live screens strip: Terminals tile</h1>
      <p className="mt-1 max-w-2xl text-sm text-slate-400">
        A chat with six terminals, one browser and one desktop. Two or more terminals collapse into one Terminals tile
        that shows the newest terminal and a count; choosing it lists the chat&apos;s terminals.
      </p>
      <section className="mt-6 max-w-3xl space-y-2">
        <h2 className="text-sm font-medium text-slate-300">Before: one tile per terminal</h2>
        <Strip grouped={false} />
      </section>
      <section className="mt-8 max-w-3xl space-y-2">
        <h2 className="text-sm font-medium text-slate-300">After: grouped Terminals tile</h2>
        <Strip grouped />
      </section>
    </main>
  );
}
