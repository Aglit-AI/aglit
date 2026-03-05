import type { AglitWorkspace } from '@/utils/aglitWorkspace';

interface AglitSelectorProps {
  workspaces: readonly AglitWorkspace[];
  selectedId: string;
  onChange: (workspaceId: string) => void;
}

export function AglitSelector({ workspaces, selectedId, onChange }: AglitSelectorProps) {
  if (workspaces.length <= 1) {
    return null;
  }

  return (
    <select
      value={selectedId}
      onChange={event => onChange(event.target.value)}
      className="max-w-[16rem] rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-100 outline-none transition hover:border-slate-600 focus:border-sky-400/70"
      aria-label="Select Aglit workspace"
    >
      {workspaces.map((workspace, index) => (
        <option key={`${workspace.kind}-${workspace.id}-${index}`} value={workspace.id}>
          {workspace.label}
        </option>
      ))}
    </select>
  );
}
