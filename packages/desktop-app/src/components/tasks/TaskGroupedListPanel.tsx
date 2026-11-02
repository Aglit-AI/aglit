import type { ComponentProps } from 'react';

import { TaskListPanel } from './TaskListPanel';
import { TaskProjectHeading } from './TaskProjectHeading';
import { groupTasksByProject } from './taskProjectGrouping';

type Props = ComponentProps<typeof TaskListPanel> & {
  projects: { id: string; name: string; projectColor?: string }[];
  organizeByProjects: boolean;
};

export function TaskGroupedListPanel({ projects, organizeByProjects, ...props }: Props) {
  const groups = groupTasksByProject(props.summaries ?? [], projects, organizeByProjects);
  if (!organizeByProjects || groups.length === 0) return <TaskListPanel {...props} />;
  return (
    <div>
      {groups.map(group => (
        <section key={group.id} className="mb-5 min-w-0" aria-label={`${group.name} tasks`}>
          <TaskProjectHeading
            name={group.name}
            color={group.color}
            count={group.summaries.length}
            onOpen={
              props.onOpenParentTask && projects.some(project => project.id === group.id)
                ? () => props.onOpenParentTask?.(group.id)
                : undefined
            }
          />
          <TaskListPanel {...props} summaries={group.summaries} />
        </section>
      ))}
    </div>
  );
}
