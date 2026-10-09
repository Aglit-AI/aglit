import React from 'react';

import { act, render, screen } from '@testing-library/react';

import { EMPLOYEE_PREVIEW_REFRESH_INTERVAL_MS } from '../../hooks/useEmployeePreviewRefresh';
import { EmployeeDesktopPreviewPrefetch, EmployeeStreamThumbnail } from './EmployeeStreamThumbnail';

let mockDocumentVisible = true;
jest.mock('../../hooks/useDocumentVisibility', () => ({
  useDocumentVisibility: () => mockDocumentVisible,
}));
jest.mock('../shared/SecureMedia', () => ({
  SecureImage: ({ src, loading }: { src: string; loading?: 'eager' | 'lazy' }) => (
    <img data-testid="secure-preview" src={src} loading={loading} alt="" />
  ),
}));
jest.mock('../chat/live-stream/StreamPreviewThumbnailFrame', () => ({
  StreamPreviewThumbnailFrame: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));
jest.mock('../chat/shared/DesktopPlatformIcon', () => ({
  DesktopPlatformIcon: () => null,
  normalizeDesktopPlatform: (value: unknown) => value,
}));

const latestFrame =
  "/remote-access/api/session-assets/sessions/device-latest-frame/desktop/latest.png?agentId=root-agent&deviceId=employee-1&devicePreviewVersion=stored-frame";
const previewSources = () =>
  screen.queryAllByTestId('secure-preview').map(image => image.getAttribute('src'));
const devices = Array.from({ length: 10 }, (_, index) => ({
  deviceId: `employee-${index + 1}`,
  deviceName: `Employee ${index + 1}`,
  lastDesktopFrameUrl: latestFrame,
  lastDesktopFrameUpdatedAt: 'stored-frame',
  managedWorkspaces: [{ }],
}));

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-09-30T12:00:00Z'));
  mockDocumentVisible = true;
});
afterEach(() => jest.useRealTimers());

it('refreshes employee images together without changing the device and agent binding', () => {
  const view = render(
    <>
      <EmployeeStreamThumbnail src={latestFrame} />
      <EmployeeStreamThumbnail src={latestFrame} />
      <EmployeeDesktopPreviewPrefetch devices={devices.slice(0, 1)} />
    </>
  );
  const original = previewSources();
  expect(new Set(original).size).toBe(1);
  const images = screen.queryAllByTestId('secure-preview');
  expect(images.slice(0, 2).map(image => image.getAttribute('loading'))).toEqual(['eager', 'eager']);
  expect(images[2].getAttribute('loading')).toBeNull();
  act(() => jest.advanceTimersByTime(EMPLOYEE_PREVIEW_REFRESH_INTERVAL_MS));
  const refreshed = previewSources();
  expect(new Set(refreshed).size).toBe(1);
  expect(refreshed[0]).not.toBe(original[0]);
  const url = new URL(refreshed[0]!, 'http://localhost');
  expect(url.searchParams.get('deviceId')).toBe('employee-1');
  expect(url.searchParams.get('agentId')).toBe('root-agent');
  expect(url.searchParams.get('devicePreviewVersion')).toBe('stored-frame');
  view.unmount();
  expect(jest.getTimerCount()).toBe(0);
});

it('retains the frame URL while hidden, resumes fresh, and releases the clock on unmount', () => {
  const view = render(<EmployeeStreamThumbnail src={latestFrame} />);
  act(() => jest.advanceTimersByTime(EMPLOYEE_PREVIEW_REFRESH_INTERVAL_MS));
  const visibleSource = previewSources()[0];
  mockDocumentVisible = false;
  view.rerender(<EmployeeStreamThumbnail src={latestFrame} />);
  expect(jest.getTimerCount()).toBe(0);
  act(() => jest.advanceTimersByTime(3 * EMPLOYEE_PREVIEW_REFRESH_INTERVAL_MS));
  expect(previewSources()[0]).toBe(visibleSource);
  mockDocumentVisible = true;
  view.rerender(<EmployeeStreamThumbnail src={latestFrame} />);
  expect(previewSources()[0]).not.toBe(visibleSource);
  view.unmount();
  expect(jest.getTimerCount()).toBe(0);
});

it('keeps immutable session images unchanged and does not poll without a latest frame', () => {
  const immutable = '/session-assets/sessions/chat-1/desktop/frame-1.png?deviceId=employee-1';
  const view = render(<EmployeeStreamThumbnail src={immutable} />);
  expect(jest.getTimerCount()).toBe(0);
  act(() => jest.advanceTimersByTime(2 * EMPLOYEE_PREVIEW_REFRESH_INTERVAL_MS));
  expect(previewSources()).toEqual([immutable]);
  view.unmount();
});

it('bounds prefetch to eight employee frames and removes it while the app is hidden', () => {
  const view = render(<EmployeeDesktopPreviewPrefetch devices={devices} />);
  expect(previewSources()).toHaveLength(8);
  expect(jest.getTimerCount()).toBe(1);
  mockDocumentVisible = false;
  view.rerender(<EmployeeDesktopPreviewPrefetch devices={devices} />);
  expect(previewSources()).toEqual([]);
  expect(jest.getTimerCount()).toBe(0);
  view.unmount();
});

it('keeps active chat state and its session lifecycle mounted during frame refreshes', () => {
  const startSession = jest.fn();
  const stopSession = jest.fn();
  function ActiveChat() {
    React.useEffect(() => {
      startSession();
      return stopSession;
    }, []);
    return <textarea aria-label="Chat draft" defaultValue="Voice dictation in progress" />;
  }
  const view = render(
    <>
      <ActiveChat />
      <EmployeeStreamThumbnail src={latestFrame} />
    </>
  );
  const draft = screen.getByRole('textbox', { name: 'Chat draft' });
  const initialSource = previewSources()[0];
  act(() => jest.advanceTimersByTime(2 * EMPLOYEE_PREVIEW_REFRESH_INTERVAL_MS));
  expect(previewSources()[0]).not.toBe(initialSource);
  expect(screen.getByRole('textbox', { name: 'Chat draft' })).toBe(draft);
  expect(draft).toHaveValue('Voice dictation in progress');
  expect(startSession).toHaveBeenCalledTimes(1);
  expect(stopSession).not.toHaveBeenCalled();
  view.unmount();
  expect(stopSession).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});
