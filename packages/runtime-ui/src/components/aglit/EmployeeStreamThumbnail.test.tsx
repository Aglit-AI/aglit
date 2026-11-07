import { act, fireEvent, render } from '@testing-library/react';
import { EmployeeStreamThumbnail, normalizeDevicePreviewSrc, resolveEmployeeDesktopPreview } from './EmployeeStreamThumbnail';

let mockVisible = true;
jest.mock('@/components/shared/SecureMedia', () => ({
  SecureImage: (props: React.ImgHTMLAttributes<HTMLImageElement>) => <img {...props} />,
}));
jest.mock('@/hooks/useDocumentVisibility', () => ({
  useDocumentVisibility: () => mockVisible,
}));

beforeEach(() => { jest.useFakeTimers(); mockVisible = true; });
afterEach(() => { jest.useRealTimers(); });
const preview = '/remote-access/api/session-assets/sessions/device-latest-frame/desktop/latest.png?deviceId=host';

it('loads the initial in-viewport thumbnail even in a background browser tab', () => {
  mockVisible = false;
  const view = render(<EmployeeStreamThumbnail src={preview} platform="mac" />);
  expect(view.container.querySelector('img')?.getAttribute('src')).toContain('deviceId=host');
});
it('refreshes a visible preview after an image error instead of permanently removing its source', () => {
  const error = jest.fn();
  const view = render(<EmployeeStreamThumbnail src={preview} onError={error} />);
  const before = view.container.querySelector('img')!.getAttribute('src');
  fireEvent.error(view.container.querySelector('img')!);
  act(() => jest.advanceTimersByTime(30_000));
  expect(error).toHaveBeenCalledTimes(1);
  const after = view.container.querySelector('img')?.getAttribute('src');
  expect(after).toContain('deviceId=host');
  expect(after).not.toBe(before);
});
it('requests an existing cached device frame when directory metadata omits the URL', () => {
  const result = resolveEmployeeDesktopPreview({deviceId:'host',deviceName:'Computer'});
  const url = new URL(result.src!, 'https://dev.aglit.ai');
  expect(url.pathname).toBe('/remote-access/api/session-assets/sessions/device-latest-frame/desktop/latest.png');
  expect(url.searchParams.get('deviceId')).toBe('host');
  expect(url.searchParams.get('captureMode')).toBe('cached');
});
it('normalizes the exact device legacy stream alias and removes synthetic chat ownership', () => {
  const result = normalizeDevicePreviewSrc('/session-assets/sessions/stream-only-host/desktop/display-1/frame.png?employeeId=retired', {deviceId:'host'});
  const url = new URL(result, 'https://dev.aglit.ai');
  expect(url.pathname).toBe('/remote-access/api/session-assets/sessions/device-latest-frame/desktop/latest.png');
  expect(url.searchParams.get('deviceId')).toBe('host');
  expect(url.searchParams.has('employeeId')).toBe(false);
});
it('does not reinterpret another device legacy stream as this device frame', () => {
  const result = normalizeDevicePreviewSrc('/session-assets/sessions/stream-only-other/desktop/display-1/frame.png', {deviceId:'host'});
  expect(result).toContain('/stream-only-other/');
});
