import type { Task } from '@aglit-ai/types';
import {
  BriefcaseBusiness,
  ChartNoAxesCombined,
  Code2,
  FolderKanban,
  ListTodo,
  Rocket,
  UsersRound,
} from 'lucide-react';

export const TASK_HEADER_ICONS = [
  { value: 'folder', label: 'Project' },
  { value: 'meeting', label: 'Meeting' },
  { value: 'briefcase', label: 'Work' },
  { value: 'rocket', label: 'Launch' },
  { value: 'code', label: 'Code' },
  { value: 'chart', label: 'Analytics' },
  { value: 'task', label: 'Checklist' },
] as const;
const icons = {
  folder: FolderKanban,
  meeting: UsersRound,
  briefcase: BriefcaseBusiness,
  rocket: Rocket,
  code: Code2,
  chart: ChartNoAxesCombined,
  task: ListTodo,
};
export function TaskHeaderIcon({
  icon,
  color,
}: {
  icon: NonNullable<Task['icon']>;
  color?: string;
}) {
  const Icon = icons[icon] ?? ListTodo;
  return (
    <Icon
      className="h-3.5 w-3.5 shrink-0"
      style={{ color }}
      aria-label={`${TASK_HEADER_ICONS.find(choice => choice.value === icon)?.label ?? 'Task'} icon`}
    />
  );
}
