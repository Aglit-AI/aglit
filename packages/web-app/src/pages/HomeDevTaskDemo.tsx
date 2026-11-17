import { useState } from 'react';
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
    title: 'Review the homepage on desktop and mobile',
    lastActivity: '2026-01-01T00:00:00.000Z',
    messageCount: 0,
    toolExecutionCount: 0,
    hasErrors: false,
    status: step.status === 'completed' ? 'completed' : 'active',
    sessionContext,
  };
}

export function HomeDevTaskDemo() {
  const [selection, setSelection] = useState(1);
  const step = steps[selection];
  const task = demoTask(step);

  return (
    <section className="home-dev-demo" id="example-workflow" aria-labelledby="home-dev-demo-title">
      <div className="home-dev-demo-heading">
        <div>
          <h2 id="home-dev-demo-title">From request to result</h2>
          <p>Example workflow</p>
        </div>
        <div className="home-dev-demo-steps" role="group" aria-label="Example workflow steps">
          {steps.map((item, index) => (
            <button key={item.label} type="button" aria-pressed={selection === index} onClick={() => setSelection(index)}>
              {item.label}
            </button>
          ))}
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
                    <p>{step.note}</p>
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
