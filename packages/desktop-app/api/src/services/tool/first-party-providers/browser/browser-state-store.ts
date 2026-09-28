import { randomUUID } from 'node:crypto';

export interface BrowserStateElement {
  id: string;
  role: string;
  name: string;
  selector: string;
  value?: string;
  disabled?: boolean;
}

interface Snapshot {
  agentId: string;
  sessionId: string;
  tabId: number;
  windowId?: string;
  url: string;
  createdAt: number;
  elements: BrowserStateElement[];
}

const snapshots = new Map<string, Snapshot>();
const MAX_SNAPSHOTS = 100;
const MAX_AGE_MS = 10 * 60_000;

export function saveBrowserState(input: Omit<Snapshot, 'createdAt' | 'elements'> & {
  elements: Omit<BrowserStateElement, 'id'>[];
}): BrowserStateElement[] {
  const now = Date.now();
  for (const [key, snapshot] of snapshots) {
    if (now - snapshot.createdAt > MAX_AGE_MS ||
      (snapshot.agentId === input.agentId && snapshot.sessionId === input.sessionId && snapshot.tabId === input.tabId)) {
      snapshots.delete(key);
    }
  }
  while (snapshots.size >= MAX_SNAPSHOTS) {
    snapshots.delete(snapshots.keys().next().value!);
  }
  const snapshotId = randomUUID();
  const elements = input.elements.map((element, index) => ({
    ...element,
    id: `${snapshotId}:${index + 1}`,
  }));
  snapshots.set(snapshotId, { ...input, elements, createdAt: now });
  return elements;
}

export function resolveBrowserStateElement(
  elementId: string,
  agentId: string,
  sessionId: string
): { element: BrowserStateElement; tabId: number; windowId?: string; url: string } {
  const [snapshotId, rawIndex] = elementId.split(':');
  const index = Number(rawIndex);
  const snapshot = snapshotId ? snapshots.get(snapshotId) : undefined;
  if (!snapshot || Date.now() - snapshot.createdAt > MAX_AGE_MS ||
    snapshot.agentId !== agentId || snapshot.sessionId !== sessionId ||
    !Number.isInteger(index) || index < 1) {
    throw new Error('Element ID is unavailable or expired. Run get_state again.');
  }
  const element = snapshot.elements[index - 1];
  if (!element || element.id !== elementId) {
    throw new Error('Element ID is unavailable. Run get_state again.');
  }
  return { element, tabId: snapshot.tabId, windowId: snapshot.windowId, url: snapshot.url };
}
