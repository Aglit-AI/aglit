import { useEffect, useId, useRef, useState } from 'react';
import { TaskCardDetails } from '@aglit-ai/runtime-ui/homepage-demo';
import { tourTask } from './homepageTourFixtures';
import type { P1ChatConversationSummary } from '@aglit-ai/types';
import { TaskCompactMetadata } from '@aglit-ai/runtime-ui/task-card-metadata';
import { HomeHeroDepth } from './HomeHeroDepth';
import './HomeDevTaskDemo.css';

const steps = [
  { label: 'Assign', note: 'Send a task to the design Mac.', completed: 0, status: 'not_started' },
  { label: 'Track', note: 'Follow the desktop and mobile checks as they finish.', completed: 2, status: 'in_progress' },
  { label: 'Review', note: 'Open the report and review the agent’s findings.', completed: 3, status: 'completed' },
] as const;

function demoTask(step: (typeof steps)[number]): P1ChatConversationSummary {
  const sessionContext = {
    deviceId: 'homepage-demo-mac',
    task: {
      description: tourTask.description,
      status: step.status,
      ...(step.status === 'in_progress' ? { latestRunExecution: { state: 'running', isActive: true } } : {}),
      percentageComplete: Math.round((step.completed / 3) * 100),
      progress: { completed: step.completed, total: 3 },
    },
  };

  return {
    id: 'homepage-demo-task',
    employeeId: 'homepage-demo-agent',
    agentName: 'Aglit',
    title: tourTask.title,
    lastActivity: '2026-01-01T00:00:00.000Z',
    messageCount: 0,
    toolExecutionCount: 0,
    hasErrors: false,
    status: step.status === 'completed' ? 'completed' : 'active',
    sessionContext,
  };
}

export function HomeDevTaskDemo({ animate = false }: { animate?: boolean }) {
  const titleId = useId();
  const [selection, setSelection] = useState(animate ? 0 : 1);
  const [visible, setVisible] = useState(false);
  const [playing, setPlaying] = useState(() => animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const board = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!animate || !board.current) return;
    if (!window.IntersectionObserver) { setVisible(true); return; }
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { threshold: 0.3 });
    observer.observe(board.current);
    return () => observer.disconnect();
  }, [animate]);

  useEffect(() => {
    if (!visible || !playing || selection === steps.length - 1) return;
    const timer = window.setTimeout(() => setSelection(selection + 1), selection === 0 ? 1500 : 2300);
    return () => window.clearTimeout(timer);
  }, [playing, selection, visible]);
  const step = steps[selection];
  const task = demoTask(step);

  return (
    <section ref={board} className="home-dev-demo" aria-labelledby={titleId}>
      <div className="home-dev-demo-heading">
        <div>
          <h4 id={titleId}>Task board</h4>
        </div>
        <div className="home-dev-demo-steps" role="group" aria-label="Example workflow steps">
          {steps.map((item, index) => (
            <button key={item.label} type="button" aria-pressed={selection === index} onClick={() => { setPlaying(false); setSelection(index); }}>
              {item.label}
            </button>
          ))}
          {animate && <button type="button" onClick={() => {
            if (selection === steps.length - 1) { setSelection(0); setPlaying(true); }
            else setPlaying(value => !value);
          }}>{selection === steps.length - 1 ? 'Replay' : playing ? 'Pause' : 'Play'}</button>}
        </div>
      </div>

      <HomeHeroDepth>
        <div className="home-dev-task-board" aria-live="polite">
          <header><strong>Tasks</strong><span>Design Mac</span></header>
          <div className="home-dev-task-columns">
            {steps.map((item, index) => (
              <div key={item.label} className="home-dev-task-column" data-selected={selection === index}>
                <h3>{['Backlog', 'In progress', 'Completed'][index]}</h3>
                {selection === index && (
                  <article className="home-dev-task-card">
                    <h4>{task.title}</h4>
                    <TaskCardDetails summary={task} />
                    <TaskCompactMetadata summary={task} issueKey="DEMO-1" />
                  </article>
                )}
              </div>
            ))}
          </div>
        </div>
      </HomeHeroDepth>
    </section>
  );
}
