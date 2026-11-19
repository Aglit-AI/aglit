import { render, screen } from '@testing-library/react';
import { ApprovalRequestFallback } from './ApprovalRequestFallback';

jest.mock('./tools/browserPreviewUtils', () => ({
  KeyValueGrid: ({ rows }: { rows: Array<{ label: string; value: string }> }) => (
    <dl>{rows.map(row => <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}</dl>
  ),
}));
jest.mock('./tools/components/ToolPreviewHeader', () => ({
  ToolPreviewHeader: ({ title }: { title: string }) => <h3>{title}</h3>,
}));

it('summarizes native routing without rendering executable or protected payloads', () => {
  const { container } = render(<ApprovalRequestFallback nativeComputer
    actionLabel="Run computer automation" reason="literal-secret"
    args={{ action: 'execute', app_id: 'com.apple.Passwords', window_id: 'window-17',
      code: 'await app.typeText("literal-secret")', credential: 'literal-secret',
      payload: { value: 'literal-secret' } }} />);
  expect(screen.getByText('Run computer automation')).toBeTruthy();
  expect(screen.getByText('com.apple.Passwords')).toBeTruthy();
  expect(screen.getByText('window-17')).toBeTruthy();
  expect(container.textContent).not.toContain('literal-secret');
  expect(container.textContent).not.toContain('typeText');
});

it('shows the requested title rather than the generic automation label', () => {
  render(<ApprovalRequestFallback nativeComputer actionLabel="Run computer automation"
    args={{ action: 'execute', title: 'Approve the Dev phone sign-in', app_id: 'ai.aglit.desktop.dev', window_id: 'approval-17', code: 'await app.click(15)' }} />);
  expect(screen.getByText('Approve the Dev phone sign-in')).toBeTruthy();
  expect(screen.queryByText('Run computer automation')).toBeNull();
  expect(screen.queryByText('App or window not specified.')).toBeNull();
  expect(screen.getByText('ai.aglit.desktop.dev')).toBeTruthy();
  expect(screen.getByText('approval-17')).toBeTruthy();
});

it.each([undefined, 'device-17'])('does not infer a missing execution target from absent outer routing (%s)', deviceId => {
  render(<ApprovalRequestFallback nativeComputer args={{ action: 'execute', device_id: deviceId, code: 'opaque' }} />);
  if (deviceId) expect(screen.getByText(deviceId)).toBeTruthy();
  expect(screen.getByText('Computer automation')).toBeTruthy();
  expect(screen.queryByText('App or window not specified.')).toBeNull();
});
