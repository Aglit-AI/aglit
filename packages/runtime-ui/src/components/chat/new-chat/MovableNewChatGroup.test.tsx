import { act, fireEvent, render, screen } from '@testing-library/react';
import { MovableNewChatGroup } from './MovableNewChatGroup';

let width = 1440;
let height = 800;
let resize: () => void;
const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height } as DOMRect);
beforeEach(() => {
  localStorage.clear();
  width = 1440; height = 800;
  Object.defineProperty(window, 'innerWidth', { configurable: true, get: () => width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => height });
  global.ResizeObserver = class {
    constructor(callback: () => void) { resize = callback; }
    observe() {} disconnect() {} unobserve() {}
  } as unknown as typeof ResizeObserver;
  jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('aglit-new-chat-desktop-frame')
      ? rect(0, 80, width, height - 80)
      : rect((width - 960) / 2 + Number.parseFloat(this.style.left || '0'), height - 136 + Number.parseFloat(this.style.top || '0'), 960, 120);
  });
});
afterEach(() => jest.restoreAllMocks());
function mount() {
  return render(<section className="aglit-new-chat-desktop-frame"><MovableNewChatGroup><textarea aria-label="Message" /><button>Project</button></MovableNewChatGroup></section>);
}
it('moves the whole group, clamps all edges, and restores it on remount', () => {
  const view = mount();
  const handle = screen.getByRole('button', { name: 'Move chat input group' });
  for (let i = 0; i < 25; i++) fireEvent.keyDown(handle, { key: 'ArrowLeft', shiftKey: true });
  for (let i = 0; i < 25; i++) fireEvent.keyDown(handle, { key: 'ArrowUp', shiftKey: true });
  expect(screen.getByTestId('new-chat-movable-group').style.left).toBe('-224px');
  expect(screen.getByTestId('new-chat-movable-group').style.top).toBe('-568px');
  view.unmount(); mount();
  const group = screen.getByTestId('new-chat-movable-group');
  expect(group.style.left).toBe('-224px');
  expect(group.style.top).toBe('-568px');
  for (let i = 0; i < 30; i++) fireEvent.keyDown(screen.getByLabelText('Move chat input group'), { key: 'ArrowRight', shiftKey: true });
  for (let i = 0; i < 30; i++) fireEvent.keyDown(screen.getByLabelText('Move chat input group'), { key: 'ArrowDown', shiftKey: true });
  expect(group.style.left).toBe('224px');
  expect(group.style.top).toBe('0px');
});
it('reclamps on resize and uses the regular layout at phone width without losing the saved placement', () => {
  mount();
  fireEvent.keyDown(screen.getByLabelText('Move chat input group'), { key: 'ArrowUp', shiftKey: true });
  const saved = localStorage.getItem('aglit.new-chat-group-position.v1');
  act(() => { width = 390; resize(); });
  expect(screen.queryByLabelText('Move chat input group')).toBeNull();
  expect(screen.getByTestId('new-chat-movable-group').style.top).toBe('');
  expect(localStorage.getItem('aglit.new-chat-group-position.v1')).toBe(saved);
  act(() => { width = 1440; height = 600; resize(); });
  const group = screen.getByTestId('new-chat-movable-group').getBoundingClientRect();
  expect(group.top).toBeGreaterThanOrEqual(96);
  expect(group.bottom).toBeLessThanOrEqual(584);
});
it('drags with the pointer, saves on release, and restores a cancelled drag', () => {
  mount();
  const handle = screen.getByLabelText('Move chat input group');
  handle.setPointerCapture = jest.fn();
  handle.hasPointerCapture = () => false;
  const pointer = (type: string, x: number, y: number) => {
    const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y });
    Object.defineProperty(event, 'pointerId', { value: 1 });
    fireEvent(handle, event);
  };
  pointer('pointerdown', 1000, 700);
  pointer('pointermove', 1100, 500);
  expect(screen.getByTestId('new-chat-movable-group').style.left).toBe('100px');
  expect(screen.getByTestId('new-chat-movable-group').style.top).toBe('-200px');
  expect(localStorage.getItem('aglit.new-chat-group-position.v1')).toBeNull();
  pointer('pointerup', 1100, 500);
  const saved = localStorage.getItem('aglit.new-chat-group-position.v1');
  expect(saved).not.toBeNull();
  pointer('pointerdown', 1100, 500);
  pointer('pointermove', -1000, -1000);
  pointer('pointercancel', -1000, -1000);
  expect(screen.getByTestId('new-chat-movable-group').style.left).toBe('100px');
  expect(screen.getByTestId('new-chat-movable-group').style.top).toBe('-200px');
  expect(localStorage.getItem('aglit.new-chat-group-position.v1')).toBe(saved);
});
it('resets to the original dock position and ignores malformed storage', () => {
  localStorage.setItem('aglit.new-chat-group-position.v1', '{"x":"bad","y":null}');
  mount();
  fireEvent.keyDown(screen.getByLabelText('Move chat input group'), { key: 'ArrowUp' });
  fireEvent.keyDown(screen.getByLabelText('Move chat input group'), { key: 'Home' });
  expect(screen.getByTestId('new-chat-movable-group').style.top).toBe('0px');
  expect(localStorage.getItem('aglit.new-chat-group-position.v1')).toBeNull();
});
