/// <reference types="jest" />
import { act, render, screen } from '@testing-library/react';
import { ExpandableSecureImage } from './ExpandableSecureMedia';

jest.mock('../Dialog', () => ({ Dialog: () => null }));
jest.mock('./SecureMedia', () => ({
  SecureImage: ({ alt }: { alt: string }) => <img alt={alt} />,
  SecureVideo: () => null,
}));

const originalObserver = globalThis.IntersectionObserver;
let notifyIntersection: IntersectionObserverCallback;
const observe = jest.fn();
const disconnect = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  globalThis.IntersectionObserver = jest.fn((callback: IntersectionObserverCallback) => {
    notifyIntersection = callback;
    return { observe, disconnect };
  }) as unknown as typeof IntersectionObserver;
});

afterEach(() => {
  globalThis.IntersectionObserver = originalObserver;
});

it('mounts the secure image only after the thumbnail approaches the viewport', () => {
  render(<ExpandableSecureImage src="/api/session-assets/output.png" alt="Tool screenshot" />);
  expect(observe).toHaveBeenCalledWith(screen.getByRole('button', { name: 'Expand preview: Tool screenshot' }));
  expect(screen.queryByRole('img')).toBeNull();

  const notify = (isIntersecting: boolean) => act(() => {
    notifyIntersection([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
  });

  notify(false);
  expect(screen.queryByRole('img')).toBeNull();
  notify(true);
  expect(screen.getByRole('img', { name: 'Tool screenshot' })).toBeTruthy();
  expect(disconnect).toHaveBeenCalled();
});

it('loads explicitly eager previews immediately', () => {
  render(<ExpandableSecureImage src="/api/session-assets/output.png" alt="Tool screenshot" loading="eager" />);
  expect(screen.getByRole('img', { name: 'Tool screenshot' })).toBeTruthy();
  expect(observe).not.toHaveBeenCalled();
});
