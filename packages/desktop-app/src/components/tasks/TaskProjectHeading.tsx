import { FolderKanban } from 'lucide-react';

type TaskProjectHeadingProps = {
  name: string;
  color: string;
  count: number;
  onOpen?: () => void;
};

export function TaskProjectHeading({ name, color, count, onOpen }: TaskProjectHeadingProps) {
  return (
    <div className="mb-2 flex items-center gap-2">
      <FolderKanban aria-hidden="true" className="h-3.5 w-3.5 shrink-0" style={{ color }} />
      <h2 className="min-w-0 truncate text-sm font-bold text-neutral-900">
        {onOpen ? (
          <button
            type="button"
            className="max-w-full truncate text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20"
            aria-label={`Open Project chat: ${name}`}
            onKeyDown={event => event.stopPropagation()}
            onClick={event => {
              event.preventDefault();
              event.stopPropagation();
              onOpen();
            }}
          >
            {name}
          </button>
        ) : (
          name
        )}
      </h2>
      <span className="text-xs text-neutral-500">{count}</span>
    </div>
  );
}
