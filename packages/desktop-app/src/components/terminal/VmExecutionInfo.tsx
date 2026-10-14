export function VmExecutionInfo() {
  return (
    <div className="rounded-2xl border border-slate-800/70 bg-slate-950/55 p-4 text-sm text-slate-300">
      <div className="mb-2 font-semibold text-white">Device execution</div>
      <p>Terminal, file and search tools run through Codex on this device. Managed employees run inside their assigned VM.</p>
      <p className="mt-2">Tool access and approvals still apply. Terminal output, file previews and audit evidence remain available in the chat.</p>
    </div>
  );
}
