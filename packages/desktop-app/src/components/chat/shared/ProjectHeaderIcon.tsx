import { FolderKanban } from 'lucide-react';

import type { PersistedTaskPresentationMetadata } from '../../../utils/persistedTaskTitle';

export function ProjectHeaderIcon({
  project,
  onOpen,
  pending = false,
}: {
  project: NonNullable<PersistedTaskPresentationMetadata['project']>;
  onOpen?: () => void;
  pending?: boolean;
}) {
  const icon = (
    <FolderKanban
      className="h-3.5 w-3.5 shrink-0"
      style={{ color: project.color }}
      aria-hidden="true"
    />
  );
  if (project.isSelf || !onOpen) {
    return (
      <span
        className="inline-flex shrink-0 items-center"
        title={`Project: ${project.name}`}
        aria-label={`Project: ${project.name}`}
      >
        {icon}
      </span>
    );
  }
  return (
    <button
      type="button"
      disabled={pending}
      className="inline-flex shrink-0 items-center rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50"
      aria-label={`Open Project: ${project.name}`}
      title={`Open Project: ${project.name}`}
      style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      onClick={event => {
        event.stopPropagation();
        onOpen();
      }}
      onKeyDown={event => event.stopPropagation()}
    >
      {icon}
    </button>
  );
}
