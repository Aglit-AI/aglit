import { useEffect } from 'react';

import { REMOTE_ACCESS_PREFIXES } from '@aglit-ai/types';

import { RemoteDesktopWebRtcHostProvider } from '../components/chat/RemoteDesktopWebRtcHost';
import { getRemoteWorkspaceIdFromLocation } from '../config/api';

export function LocalRemoteDesktopHostPage() {
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const workspaceId = getRemoteWorkspaceIdFromLocation();
    if (!workspaceId) {
      return;
    }
    (window as any).__CHAT_MODE__ = 'workspace';
    (window as any).__REMOTE_CHAT_SCOPE__ = 'workspace';
    (window as any).__REMOTE_CHAT_BASE_PATH__ = REMOTE_ACCESS_PREFIXES.workspace.replace(
      /\/api$/,
      ''
    );
    (window as any).__REMOTE_RUNTIME_API_BASE_PATH__ = REMOTE_ACCESS_PREFIXES.workspace;
    (window as any).__API_BASE_URL__ = window.location.origin;
    (window as any).__AGLIT_ACCESS__ = {
      ...(((window as any).__AGLIT_ACCESS__ as Record<string, unknown> | undefined) ?? {}),
      workspaceId,
    };
  }, []);

  return (
    <RemoteDesktopWebRtcHostProvider sessionId={null}>
      <main className="flex min-h-screen items-center justify-center bg-slate-950 px-6 py-10 text-slate-100">
        <section className="w-full max-w-lg rounded-3xl border border-white/10 bg-white/[0.03] p-8 shadow-[0_30px_80px_-40px_rgba(15,23,42,0.9)]">
          <div className="mb-3 text-xs font-semibold uppercase tracking-[0.24em] text-sky-300/80">
            Aglit VM Host
          </div>
          <h1 className="text-2xl font-semibold text-white">Remote Desktop Host Ready</h1>
          <p className="mt-3 text-sm leading-6 text-slate-300">
            This device page stays open locally so the VM can answer incoming remote desktop WebRTC
            sessions.
          </p>
        </section>
      </main>
    </RemoteDesktopWebRtcHostProvider>
  );
}
