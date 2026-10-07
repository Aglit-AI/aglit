import { fireEvent, render } from '@testing-library/react';
import { HoverScrollTitle } from './HoverScrollTitle';

function setup(overflow = 120, reduced = false) {
  const cancel = jest.fn();
  const animate = jest.fn(() => ({ cancel }));
  window.matchMedia = jest.fn(() => ({ matches: reduced })) as unknown as typeof window.matchMedia;
  const result = render(<HoverScrollTitle>Long chat title</HoverScrollTitle>);
  const viewport = result.getByTitle('Long chat title');
  const text = viewport.firstElementChild as HTMLElement;
  Object.defineProperty(viewport, 'clientWidth', { value: 100 });
  Object.defineProperty(text, 'scrollWidth', { value: 100 + overflow });
  text.animate = animate as unknown as typeof text.animate;
  return { ...result, viewport, animate, cancel };
}

it('loops overflowing text on hover and resets on leave', () => {
  const { viewport, animate, cancel } = setup();
  fireEvent.mouseEnter(viewport);
  expect(animate).toHaveBeenCalledWith(
    expect.arrayContaining([expect.objectContaining({ transform: 'translateX(-120px)' })]),
    expect.objectContaining({ iterations: Infinity }),
  );
  expect(viewport.style.textOverflow).toBe('clip');
  fireEvent.mouseLeave(viewport);
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(viewport.style.textOverflow).toBe('ellipsis');
});

it.each([
  [0, false],
  [120, true],
])('keeps fitting or reduced-motion text still', (overflow, reduced) => {
  const { viewport, animate } = setup(overflow as number, reduced as boolean);
  fireEvent.mouseEnter(viewport);
  expect(animate).not.toHaveBeenCalled();
});

it('cancels animation when the title changes and when unmounted', () => {
  const { viewport, animate, cancel, rerender, unmount } = setup();
  fireEvent.focus(viewport);
  expect(animate).toHaveBeenCalledTimes(1);
  rerender(<HoverScrollTitle>Renamed title</HoverScrollTitle>);
  expect(cancel).toHaveBeenCalled();
  fireEvent.mouseEnter(viewport);
  unmount();
  expect(cancel).toHaveBeenCalledTimes(3);
});
