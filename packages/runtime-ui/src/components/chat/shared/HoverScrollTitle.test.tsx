import { act, fireEvent, render } from '@testing-library/react';
import { HoverScrollTitle } from './HoverScrollTitle';

let animate: jest.Mock;
let cancel: jest.Mock;
let reduced = false;
beforeEach(() => {
  jest.useFakeTimers();
  reduced = false;
  cancel = jest.fn();
  animate = jest.fn(() => ({ cancel }));
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: reduced }) });
  // jsdom does not provide PointerEvent; retain pointer type/identity in test events.
  Object.defineProperty(window, 'PointerEvent', { configurable: true, value: class extends MouseEvent {
    pointerId: number; pointerType: string; isPrimary: boolean;
    constructor(type: string, init: PointerEventInit) {
      super(type, init); this.pointerId = init.pointerId ?? 1;
      this.pointerType = init.pointerType ?? 'mouse'; this.isPrimary = init.isPrimary ?? true;
    }
  } });
});
afterEach(() => { jest.useRealTimers(); });

function row(autoScrollAfterMs?: number) {
  const select = jest.fn();
  const view = render(<button onClick={select}>
    <HoverScrollTitle autoScrollAfterMs={autoScrollAfterMs} holdToScroll pixelsPerSecond={18}>
      <span>MacBook Pro</span><span>iPhone 17</span><span>Bambu printer</span>
    </HoverScrollTitle>
  </button>);
  const viewport = view.container.querySelector('button > span') as HTMLSpanElement;
  Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 100 });
  Object.defineProperty(viewport.firstElementChild, 'scrollWidth', { configurable: true, value: 280 });
  return { ...view, viewport, select };
}
const touch = { pointerId: 4, pointerType: 'touch', isPrimary: true, clientX: 10, clientY: 10 };

it('slowly reveals the full row on mouse hover and resets on leave', () => {
  const { viewport } = row();
  fireEvent.pointerEnter(viewport, { pointerType: 'mouse' });
  expect(animate).toHaveBeenCalledWith(expect.arrayContaining([
    expect.objectContaining({ transform: 'translateX(-180px)' }),
  ]), { duration: 10000, iterations: Infinity });
  fireEvent.pointerLeave(viewport, { pointerType: 'mouse' });
  expect(cancel).toHaveBeenCalledTimes(1);
});
it('keeps an ordinary touch tap selecting the employee', () => {
  const { viewport, select } = row();
  fireEvent.pointerEnter(viewport, touch);
  fireEvent.pointerDown(viewport, touch);
  act(() => jest.advanceTimersByTime(200));
  fireEvent.pointerUp(viewport, touch);
  fireEvent.click(viewport);
  act(() => jest.advanceTimersByTime(1000));
  expect(select).toHaveBeenCalledTimes(1);
  expect(animate).not.toHaveBeenCalled();
});
it('scrolls only while held and consumes the release click', () => {
  const { viewport, select } = row();
  fireEvent.pointerDown(viewport, touch);
  act(() => jest.advanceTimersByTime(450));
  expect(animate).toHaveBeenCalledTimes(1);
  fireEvent.pointerUp(viewport, touch);
  expect(cancel).toHaveBeenCalledTimes(1);
  fireEvent.click(viewport);
  expect(select).not.toHaveBeenCalled();
  // A subsequent normal tap still selects.
  fireEvent.pointerDown(viewport, touch);
  fireEvent.pointerUp(viewport, touch);
  fireEvent.click(viewport);
  expect(select).toHaveBeenCalledTimes(1);
});
it('lets vertical menu scrolling cancel the hold and clears timers on unmount', () => {
  const { viewport, unmount } = row();
  fireEvent.pointerDown(viewport, touch);
  fireEvent.pointerMove(viewport, { ...touch, clientY: 35 });
  act(() => jest.advanceTimersByTime(700));
  expect(animate).not.toHaveBeenCalled();
  fireEvent.pointerDown(viewport, touch);
  unmount();
  act(() => jest.advanceTimersByTime(700));
  expect(animate).not.toHaveBeenCalled();
});
it('does not animate short rows or reduced-motion users', () => {
  const { viewport } = row();
  reduced = true;
  fireEvent.pointerEnter(viewport, { pointerType: 'mouse' });
  expect(animate).not.toHaveBeenCalled();
  reduced = false;
  Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 300 });
  fireEvent.pointerEnter(viewport, { pointerType: 'mouse' });
  expect(animate).not.toHaveBeenCalled();
});

it('starts automatically after three seconds without a hover or hold', () => {
  row(3000);
  act(() => jest.advanceTimersByTime(2999));
  expect(animate).not.toHaveBeenCalled();
  act(() => jest.advanceTimersByTime(1));
  expect(animate).toHaveBeenCalledTimes(1);
});
it('keeps an automatic animation running across equivalent inventory rerenders', () => {
  const { rerender } = row(3000);
  act(() => jest.advanceTimersByTime(3000));
  rerender(<button><HoverScrollTitle autoScrollAfterMs={3000} holdToScroll pixelsPerSecond={18}>
    <span>MacBook Pro</span><span>iPhone 17</span><span>Bambu printer</span>
  </HoverScrollTitle></button>);
  expect(animate).toHaveBeenCalledTimes(1);
  expect(cancel).not.toHaveBeenCalled();
});
it('does not keep an automatic timer after the menu row unmounts', () => {
  const { unmount } = row(3000);
  act(() => jest.advanceTimersByTime(1500));
  unmount();
  act(() => jest.advanceTimersByTime(3000));
  expect(animate).not.toHaveBeenCalled();
});
it('keeps ordinary employee taps working while automatically scrolling', () => {
  const { viewport, select } = row(3000);
  act(() => jest.advanceTimersByTime(3000));
  fireEvent.pointerDown(viewport, touch);
  fireEvent.pointerUp(viewport, touch);
  fireEvent.click(viewport);
  expect(select).toHaveBeenCalledTimes(1);
});
