import { act, fireEvent, render } from '@testing-library/react';
import { EmployeeStreamThumbnail, normalizeDevicePreviewSrc, resolveEmployeeDesktopPreview } from './EmployeeStreamThumbnail';

let mockVisible = true;
let mockEpoch = 0;
let mockPending = false;
let mockImage: string | undefined;
jest.mock('@/components/shared/SecureMedia', () => ({
  SecureImage: (props: React.ImgHTMLAttributes<HTMLImageElement>) => mockPending ? null : <img {...props} src={mockImage ?? props.src} />,
}));
jest.mock('@/hooks/useDocumentVisibility', () => ({
  useDocumentVisibility: () => mockVisible,
}));

jest.mock('@/stores/remoteScopeStore', () => ({
  useRemoteScopeStore: (read: (state: {cacheEpoch:number}) => unknown) => read({cacheEpoch:mockEpoch}),
}));
beforeEach(() => { jest.useFakeTimers(); mockVisible = true; mockEpoch++; mockPending=false; mockImage=undefined; });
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


it('keeps the last painted frame while the next authenticated refresh is pending', () => {
  mockImage='data:image/png;base64,cGFpbnRlZA==';
  const view=render(<EmployeeStreamThumbnail src={preview} />);
  fireEvent.load(view.container.querySelector('img')!);
  mockPending=true;
  act(()=>jest.advanceTimersByTime(30_000));
  expect(view.container.querySelector('[data-device-preview-cache]')?.getAttribute('src')).toBe(mockImage);
});
it('restores a painted thumbnail when the same menu closes and reopens', () => {
  mockImage='data:image/png;base64,cGFpbnRlZA==';
  const first=render(<EmployeeStreamThumbnail src={preview} />);
  fireEvent.load(first.container.querySelector('img')!);
  first.unmount();mockPending=true;
  const reopened=render(<EmployeeStreamThumbnail src={preview+'&devicePreviewVersion=new'} />);
  expect(reopened.container.querySelector('[data-device-preview-cache]')?.getAttribute('src')).toBe(mockImage);
});
it('never borrows a cached frame for another device or authorization epoch', () => {
  mockImage='data:image/png;base64,cGFpbnRlZA==';
  const view=render(<EmployeeStreamThumbnail src={preview} />);
  fireEvent.load(view.container.querySelector('img')!);
  mockPending=true;
  view.rerender(<EmployeeStreamThumbnail src={preview.replace('deviceId=host','deviceId=other')} />);
  expect(view.container.querySelector('[data-device-preview-cache]')).toBeNull();
  mockEpoch++;
  view.rerender(<EmployeeStreamThumbnail src={preview} />);
  expect(view.container.querySelector('[data-device-preview-cache]')).toBeNull();
});
