import { useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { HomeTourDialog } from './HomeTourDialog';
import { ApprovalRequestFallback, TaskCardDetails } from '@aglit-ai/runtime-ui/homepage-demo';
import { tourTask } from './homepageTourFixtures';
import type { P1ChatConversationSummary } from '@aglit-ai/types';
import { TaskCompactMetadata } from '@aglit-ai/runtime-ui/task-card-metadata';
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
  const attentionId = useId();
  const [attentionOpen, setAttentionOpen] = useState(false);
  const [decision, setDecision] = useState<'Approved' | 'Rejected' | null>(null);
  const [selection, setSelection] = useState(animate ? 0 : 1);
  const [visible, setVisible] = useState(false);
  const board = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!animate || !board.current) return;
    if (!window.IntersectionObserver) { setVisible(true); return; }
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { threshold: 0.3 });
    observer.observe(board.current);
    return () => observer.disconnect();
  }, [animate]);

  useEffect(() => {
    if (!animate || !visible || attentionOpen || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const delay = selection === steps.length - 1 ? 3400 : selection === 0 ? 1500 : 2300;
    const timer = window.setTimeout(() => setSelection(current => (current + 1) % steps.length), delay);
    return () => window.clearTimeout(timer);
  }, [animate, attentionOpen, selection, visible]);
  const step = steps[selection];
  const task = demoTask(step);

  return (
    <section ref={board} className="home-dev-demo" aria-labelledby={titleId}>
        <div className="home-dev-task-board" aria-live="polite">
          <header>
            <strong id={titleId}>Tasks</strong>
            <button type="button" className="home-dev-attention-button" aria-haspopup="dialog"
              aria-expanded={attentionOpen} onClick={() => setAttentionOpen(true)}>
              <AlertTriangle size={15} aria-hidden="true" /> Needs Attention
            </button>
          </header>
        <div className="home-dev-demo-steps" role="group" aria-label="Example workflow steps">
          {steps.map((item, index) => (
            <button key={item.label} type="button" aria-pressed={selection === index} onClick={() => setSelection(index)}>
              {item.label}
            </button>
          ))}
        </div>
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
      {attentionOpen && <HomeTourDialog id={attentionId} title="Needs Attention" onDismiss={() => setAttentionOpen(false)}>
        <div className="home-dev-attention-content">
          <strong>{task.title}</strong>
          {decision ? <p role="status">{decision}</p> : <>
            <ApprovalRequestFallback args={{ action: 'Open release preview', device: 'Design Mac' }} />
            <div className="home-tour-approval-actions">
              <button type="button" onClick={() => setDecision('Rejected')}>Reject</button>
              <button type="button" onClick={() => setDecision('Approved')}>Approve</button>
            </div>
          </>}
        </div>
      </HomeTourDialog>}
    </section>
  );
}
