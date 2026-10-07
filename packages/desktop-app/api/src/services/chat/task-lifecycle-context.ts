import { AsyncLocalStorage } from 'node:async_hooks';
import type { MessageOrigin } from '@aglit-ai/types';

export type TaskLifecycleActor = {
  kind: 'user' | 'agent';
  label: string;
  origin?: MessageOrigin;
};

// Internal execution context only. Never accepted from task/tool payloads.
const actors = new AsyncLocalStorage<TaskLifecycleActor | undefined>();
export const getTaskLifecycleActor = () => actors.getStore();
export const withTaskLifecycleActor = <T>(actor: TaskLifecycleActor | undefined, run: () => T): T =>
  actors.run(actor, run);