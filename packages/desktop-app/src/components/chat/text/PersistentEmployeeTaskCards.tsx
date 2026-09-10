import { useMemo } from 'react';

import type { EmployeeTaskCard, ToolExecutionRecord } from '@aglit-ai/types';

import { normalizeToolIdentifier } from '../toolIdentifiers';
import { EmployeeTaskHandoffPreview } from '../tools/response/system/EmployeeTaskHandoffPreview';
import { resolveToolPreviewMetadata } from '../utils/toolPreview';

const record = (value: unknown): Record<string, any> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, any>)
    : undefined;

/** Task creations belong in conversation history, not in a permanent roster above it. */
export function groupEmployeeReceiptsByTimelinePosition(
  cards: EmployeeTaskCard[] | undefined,
  items: { timestamp: Date }[]
): Map<number, EmployeeTaskCard[]> {
  const positions = new Map<number, EmployeeTaskCard[]>();
  for (const card of cards ?? []) {
    const createdAt = Date.parse(card.createdAt ?? '');
    const next = Number.isFinite(createdAt)
      ? items.findIndex(item => item.timestamp.getTime() >= createdAt)
      : -1;
    const index = next < 0 ? items.length : next;
    positions.set(index, [...(positions.get(index) ?? []), card]);
  }
  return positions;
}

export const isEmployeeTaskExecution = (tool: ToolExecutionRecord): boolean =>
  normalizeToolIdentifier(String(tool.toolId ?? tool.toolName)) === 'p1_task' &&
  typeof tool.arguments?.employee_id === 'string';

/** Keep the creation in its original thought; later receipts update that same card. */
export function selectPersistentEmployeeTasks(
  tools: ToolExecutionRecord[],
  sessionTools: ToolExecutionRecord[]
) {
  const creations = tools.filter(
    tool => isEmployeeTaskExecution(tool) && tool.arguments?.action === 'create'
  );
  return creations.map(creation => {
    const initialMeta = resolveToolPreviewMetadata(creation);
    const initialReference = record(initialMeta?.employeeTask);
    const initialHandoff = record(initialReference?.handoff);
    const taskId = initialHandoff?.task_id ?? initialReference?.delegation?.employeeTaskId;
    const employeeId = initialHandoff?.employee_id ?? creation.arguments.employee_id;
    let meta = initialMeta;
    let observedAt = String(initialReference?.updatedAt ?? '');
    if (typeof taskId === 'string') {
      for (const candidate of sessionTools) {
        if (candidate.isError) continue;
        const candidateMeta = resolveToolPreviewMetadata(candidate);
        const reference = record(candidateMeta?.employeeTask);
        const handoff = record(reference?.handoff);
        if (
          (handoff?.task_id ?? reference?.delegation?.employeeTaskId) !== taskId ||
          (handoff?.employee_id ?? reference?.delegation?.employeeId) !== employeeId
        )
          continue;
        const nextObservedAt = String(reference?.updatedAt ?? '');
        if (nextObservedAt < observedAt) continue;
        observedAt = nextObservedAt;
        meta = {
          ...initialMeta,
          ...candidateMeta,
          employeeTask: {
            ...initialReference,
            ...reference,
            handoff: { ...initialHandoff, ...handoff },
          },
        };
      }
    }
    return { creation, meta };
  });
}

/** Receipts are independent of paginated tool chips and retain their durable task key. */
export function EmployeeTaskReceiptCards({ cards }: { cards: EmployeeTaskCard[] | undefined }) {
  if (!cards?.length) return null;
  return (
    <section
      className="mb-4 grid min-w-0 gap-3"
      aria-label="Assigned employee tasks"
      data-employee-task-receipts
    >
      {cards.map(card => (
        <div key={card.handoff.task_id}>
          <EmployeeTaskHandoffPreview
            args={{}}
            result={null}
            response={true}
            _meta={{ employeeTask: { handoff: card.handoff } }}
          />
        </div>
      ))}
    </section>
  );
}

export function PersistentEmployeeTaskCards({
  tools,
  sessionTools,
  projectedCards,
}: {
  tools: ToolExecutionRecord[];
  sessionTools: ToolExecutionRecord[];
  projectedCards?: EmployeeTaskCard[];
}) {
  const cards = useMemo(
    () =>
      selectPersistentEmployeeTasks(tools, sessionTools).filter(({ meta }) => {
        if (projectedCards === undefined) return true;
        const handoff = record(record(meta?.employeeTask)?.handoff);
        // Unbound historic chips are not separate tasks. Fresh confirmed receipts can
        // still appear immediately while the next backend projection is in flight.
        return (
          typeof handoff?.task_id === 'string' &&
          !projectedCards.some(
            card =>
              card.handoff.task_id === handoff.task_id &&
              card.handoff.employee_id === handoff.employee_id
          )
        );
      }),
    [tools, sessionTools, projectedCards]
  );
  if (!cards.length) return null;
  return (
    <div
      className="mt-3 grid min-w-0 gap-3"
      data-persistent-employee-tasks
      data-prevent-assistant-dialog
    >
      {cards.map(({ creation, meta }) => (
        <EmployeeTaskHandoffPreview
          key={creation.id}
          args={creation.arguments}
          result={creation.result}
          _meta={meta}
          isError={creation.isError}
          response={Boolean(meta?.employeeTask) || creation.result != null}
        />
      ))}
    </div>
  );
}
