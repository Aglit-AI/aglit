import type { EmployeeTaskDiscoveryQuery } from '@aglit-ai/types/employee-task-delegation';

export type TaskDiscoveryRecord = {
  task_id: string;
  ticket_id: string;
  name: string;
  status: string;
  employee_id: string;
  parent_id: string;
  kind: string;
  updated_at: number;
  chat_session_id: string;
  run_id: string | null;
  run_state: string | null;
  run_is_active: boolean;
  run_availability: 'available' | 'unavailable';
  run_reason: string | null;
  task_details?: Record<string, unknown>;
};
export type TaskDiscoveryPage = {
  swarm?: Record<string, unknown>;
  tasks: TaskDiscoveryRecord[];
  has_more: boolean;
  next_cursor?: string;
};
export type AuthorizedTaskDiscoveryQuery = {
  employeeId: string;
  authorizedEmployeeIds?: string[];
  query: EmployeeTaskDiscoveryQuery & {swarm_until?: number; swarm_minutes?: number};
};

/** Internal read-only capacity projection; selectors never confer task authority. */
export type TaskCapacityQuery = { taskIds: string[] };
export type TaskCapacityPage = {
  tasks: Array<{ requestedId: string; exact: string | null; alias: string | null; aliasId: string | null }>;
};
