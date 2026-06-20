import type { HostVmInputEvent } from './types.js';

const finiteNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const optionalString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined;

export const parseInputEvent = (value: unknown): HostVmInputEvent => {
  if (!value || typeof value !== 'object') {
    throw new Error('Input body must be an object');
  }
  const record = value as Record<string, unknown>;
  const type = record.type;
  if (
    type === 'move' ||
    type === 'click' ||
    type === 'mouseDown' ||
    type === 'mouseUp'
  ) {
    const x = finiteNumber(record.x);
    const y = finiteNumber(record.y);
    if (x === null || y === null) {
      throw new Error(`${type} requires numeric x and y`);
    }
    return {
      type,
      x,
      y,
      ...(record.button === 'right' ? { button: 'right' as const } : {}),
    };
  }
  if (type === 'drag') {
    const fromX = finiteNumber(record.fromX);
    const fromY = finiteNumber(record.fromY);
    const toX = finiteNumber(record.toX);
    const toY = finiteNumber(record.toY);
    if (fromX === null || fromY === null || toX === null || toY === null) {
      throw new Error('drag requires numeric fromX, fromY, toX, and toY');
    }
    return { type, fromX, fromY, toX, toY };
  }
  if (type === 'scroll') {
    return {
      type,
      ...(finiteNumber(record.x) !== null ? { x: finiteNumber(record.x)! } : {}),
      ...(finiteNumber(record.y) !== null ? { y: finiteNumber(record.y)! } : {}),
      ...(finiteNumber(record.deltaX) !== null ? { deltaX: finiteNumber(record.deltaX)! } : {}),
      ...(finiteNumber(record.deltaY) !== null ? { deltaY: finiteNumber(record.deltaY)! } : {}),
    };
  }
  if (type === 'key') {
    const key = optionalString(record.key);
    if (!key) {
      throw new Error('key input requires key');
    }
    return { type, key };
  }
  if (type === 'type') {
    const text = typeof record.text === 'string' ? record.text : null;
    if (text === null) {
      throw new Error('type input requires text');
    }
    return { type, text, ...(record.sensitive === true ? { sensitive: true } : {}) };
  }
  throw new Error('Unsupported input type');
};
