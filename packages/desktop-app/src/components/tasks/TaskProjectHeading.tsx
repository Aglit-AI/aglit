type TaskProjectHeadingProps = {
  name: string;
  color: string;
  count: number;
};

export function TaskProjectHeading({ name, color, count }: TaskProjectHeadingProps) {
  return (
    <div className="mb-2 flex items-center gap-2">
      <span
        aria-hidden="true"
        className="h-3 w-3 shrink-0 rounded-full"
        style={{ backgroundColor: color }}
      />
      <h2 className="min-w-0 truncate text-sm font-bold text-neutral-900">{name}</h2>
      <span className="text-xs text-neutral-500">{count}</span>
    </div>
  );
}