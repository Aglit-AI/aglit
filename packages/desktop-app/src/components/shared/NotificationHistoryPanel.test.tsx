import type { PushNotificationAuditRecord } from '@aglit-ai/types';
import { fireEvent, render, screen, within } from '@testing-library/react';

import { NotificationHistoryPanel } from './NotificationHistoryPanel';

const record = (
  overrides: Partial<PushNotificationAuditRecord> = {}
): PushNotificationAuditRecord => ({
  id: 'event-one',
  type: 'task_created',
  title: 'Review the release',
  body: 'The task is ready for review.',
  createdAt: '2026-10-04T12:00:00Z',
  outcome: 'delivered',
  deliveredCount: 1,
  attempts: [],
  ...overrides,
});

describe('NotificationHistoryPanel', () => {
  it('announces loading without claiming history is empty', () => {
    render(<NotificationHistoryPanel records={[]} loading />);
    expect(
      screen.getByRole('region', { name: 'Notification history' }).getAttribute('aria-busy')
    ).toBe('true');
    expect(screen.getByRole('status').textContent).toContain('Loading');
    expect(screen.queryByText('No notification activity yet.')).toBeNull();
  });

  it('announces the loaded empty state', () => {
    render(<NotificationHistoryPanel records={[]} />);
    expect(screen.getByRole('status').textContent).toBe('No notification activity yet.');
    expect(screen.queryByRole('list')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('announces failure and delegates retry without displaying a false empty state', () => {
    const onRetry = jest.fn();
    const { rerender } = render(
      <NotificationHistoryPanel
        records={[]}
        error="History could not be loaded."
        onRetry={onRetry}
      />
    );
    expect(screen.getByRole('alert').textContent).toBe('History could not be loaded.');
    expect(screen.queryByText('No notification activity yet.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry notification history' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    rerender(
      <NotificationHistoryPanel
        records={[]}
        error="History could not be loaded."
        onRetry={onRetry}
        loading
      />
    );
    expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true);
  });

  it('retains supplied history through refresh and errors, then returns to the loaded state', () => {
    const records = [record()];
    const { rerender } = render(<NotificationHistoryPanel records={records} />);
    rerender(<NotificationHistoryPanel records={records} loading error="Refresh failed." />);
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByRole('heading', { name: records[0].title }).textContent).toBe(
      records[0].title
    );
    expect(screen.getByRole('status').textContent).toContain('Loading');
    expect(screen.getByRole('alert').textContent).toBe('Refresh failed.');
    rerender(<NotificationHistoryPanel records={records} />);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('region').getAttribute('aria-busy')).toBe('false');
  });

  it('preserves canonical ordering and renders all delivery outcomes with full text and semantic times', () => {
    const outcomes: PushNotificationAuditRecord['outcome'][] = [
      'failed',
      'no_devices',
      'suppressed',
      'partially_delivered',
      'delivered',
    ];
    const records = outcomes.map((outcome, index) =>
      record({ id: String(index), title: 'LongTitle'.repeat(30) + index, outcome })
    );
    render(<NotificationHistoryPanel records={records} />);
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(5);
    items.forEach((item, index) => {
      expect(within(item).getByRole('heading').textContent).toBe(records[index].title);
      expect(item.querySelector('time')?.getAttribute('datetime')).toBe(records[index].createdAt);
    });
    for (const label of [
      'Failed',
      'No devices',
      'Suppressed',
      'Partially delivered',
      'Delivered',
    ]) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    expect(screen.getByText('5 notifications')).toBeTruthy();
  });

  it('delegates genuine source media unchanged, never synthesizing media for records without it', () => {
    const source = record({ imageUrl: '/session-assets/source-agent/source-session/proof.png' });
    const renderMedia = jest.fn((event: PushNotificationAuditRecord) => (
      <img src={event.imageUrl!} alt={event.title} />
    ));
    render(
      <NotificationHistoryPanel
        records={[source, record({ id: 'without-media', imageUrl: null })]}
        renderMedia={renderMedia}
      />
    );
    expect(renderMedia).toHaveBeenCalledTimes(1);
    expect(renderMedia).toHaveBeenCalledWith(source);
    expect(screen.getByRole('img').getAttribute('src')).toBe(source.imageUrl);
  });

  it('delegates opening the exact allowlisted target record and omits actions for records without a target', () => {
    const target = record({
      attention: {
        agentId: 'agent',
        sessionId: 'session',
        deviceId: 'device',
        workspaceId: 'workspace',
      },
    });
    const onOpen = jest.fn();
    render(
      <NotificationHistoryPanel
        records={[target, record({ id: 'without-target' })]}
        onOpen={onOpen}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open notification: Review the release' }));
    expect(onOpen).toHaveBeenCalledWith(target);
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('gives simultaneous panels distinct accessible headings and handles invalid dates honestly', () => {
    render(
      <>
        <NotificationHistoryPanel records={[record({ createdAt: 'invalid' })]} />
        <NotificationHistoryPanel records={[]} />
      </>
    );
    const panels = screen.getAllByRole('region', { name: 'Notification history' });
    expect(panels[0].getAttribute('aria-labelledby')).not.toBe(
      panels[1].getAttribute('aria-labelledby')
    );
    expect(screen.getByText('Time unavailable')).toBeTruthy();
    expect(screen.queryByText('Invalid Date')).toBeNull();
  });
});
