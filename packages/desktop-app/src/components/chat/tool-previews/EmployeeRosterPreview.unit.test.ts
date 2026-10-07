import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { projectEmployeeRosterPresentation } from '../../../../api/src/services/chat/employee-roster-presentation';
const { renderToStaticMarkup } =
  require('react-dom/server.node') as typeof import('react-dom/server');
import {
  EmployeeRosterPreview,
  readEmployeeRosterEntries,
  readEmployeeWorkloadSummary,
} from './EmployeeRosterPreview';

describe('EmployeeRosterPreview', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-09-30T10:02:24.000Z'));
  });
  afterEach(() => jest.useRealTimers());
  it('renders audited metrics after backend presentation projection', () => {
    const metadata = projectEmployeeRosterPresentation({
      result: {
        action: 'list',
        success: true,
        employees: [
          {
            name: 'Agle',
            employee_id: 'private-routing-id',
            registered_devices: [
              { kind: 'laptop', platform: 'mac', displayName: 'MacBook' },
              { kind: 'phone', platform: 'ios', displayName: 'iPhone' },
              { kind: 'phone', platform: 'android', displayName: 'Pixel XL' },
            ],
            capacity: {
              status: 'available',
              incomplete: false,
              observed_at: '2026-09-30T10:02:23.942Z',
              active_count: 3,
              queued_count: 0,
              paused_count: 93,
              device: {
                metrics_captured_at: '2026-09-30T10:02:23.942Z',
                cpu_percent: 10.3,
                memory_percent: 56.7,
                disk_free_bytes: 92754837504,
              },
            },
          },
        ],
      },
    });
    const html = renderToStaticMarkup(
      createElement(EmployeeRosterPreview, {
        response: true,
        metadata,
      })
    );
    expect(html).toContain('3 running tasks');
    expect(html).toContain('has laptop, iPhone and Android');
    expect(html).toContain('CPU 10%');
    expect(html).toContain('memory 57%');
    expect(JSON.stringify(metadata)).not.toContain('private-routing-id');
    expect(html).toContain('86.4 GB free');
  });

  it('shows measured task counts and device load in compact rows', () => {
    const html = renderToStaticMarkup(
      createElement(EmployeeRosterPreview, {
        response: true,
        result: {
          action: 'list',
          success: true,
          employees: [
            {
              name: 'Agle',
              capacity: {
                status: 'available',
                observed_at: '2026-09-30T10:02:23.942Z',
                active_count: 2,
                queued_count: 0,
                paused_count: 9,
                device: {
                  metrics_captured_at: '2026-09-30T10:02:23.942Z',
                  cpu_percent: 22.6,
                  memory_percent: 56.4,
                },
              },
            },
          ],
        },
      })
    );
    expect(html).toContain('2 running tasks');
    expect(html).toContain('CPU 23%');
    expect(html).toContain('memory 56%');
    expect(html).not.toContain('<details');
    expect(html).not.toContain('text-sm');
  });

  it('does not present unavailable capacity as idle or measured load', () => {
    const html = renderToStaticMarkup(
      createElement(EmployeeRosterPreview, {
        response: true,
        result: {
          action: 'list',
          success: true,
          employees: [
            {
              name: 'Miki',
              capacity: {
                status: 'unavailable',
                active_count: 0,
                device: { cpu_percent: 0, memory_percent: 0 },
              },
            },
          ],
        },
      })
    );
    expect(html).toContain('workload unknown');
    expect(html).toContain('CPU unknown');
    expect(html).not.toContain('0 active');
  });

  it('derives manager-facing totals from the full workload counts', () => {
    expect(
      readEmployeeWorkloadSummary({
        capacity: {
          status: 'available',
          observed_at: '2026-09-30T10:02:23.942Z',
          active_count: 1,
          queued_count: 2,
          paused_count: 22,
          tasks: [{ name: 'Bounded task sample' }],
        },
      })
    ).toEqual({ active: 1, queued: 2, paused: 22, total: 25 });
  });

  it('includes teammate workload details in the roster entries', () => {
    const teammate = {
      name: 'Eglit',
      description: 'Implements delegated product work.',
      capacity: {
        status: 'available',
        active_count: 1,
        queued_count: 0,
        paused_count: 22,
        tasks: [{ name: 'Keep wait preview visible', runs: [{ state: 'running' }] }],
      },
    };

    expect(readEmployeeRosterEntries({ employees: [], teammates: [teammate] })).toEqual([
      { employee: teammate, relationship: 'Teammate' },
    ]);
  });

  it('preserves and renders current self resources through the audited projection', () => {
    const capacity = {
      status: 'available',
      observed_at: '2026-09-30T10:02:23.942Z',
      active_count: 2,
      queued_count: 0,
      paused_count: 1,
      device: {
        metrics_captured_at: '2026-09-30T10:02:23.942Z',
        cpu_percent: 31.2,
        memory_percent: 64,
        disk_percent: 72,
        disk_free_bytes: 10737418240,
        active_provider_count: 2,
        max_concurrent_providers: null,
        available_provider_slots: null,
        sockets_open: 7,
        sockets_max: 1024,
        proxy_sockets_open: null,
        proxy_sockets_max: 512,
      },
    };
    const metadata = projectEmployeeRosterPresentation({
      result: {
        success: true,
        action: 'list',
        self: { name: 'Mike', capacity },
        employees: [],
      },
    });
    const html = renderToStaticMarkup(
      createElement(EmployeeRosterPreview, { response: true, metadata })
    );
    for (const expected of [
      'Mike',
      'Self',
      'CPU 31%',
      'memory 64%',
      'disk 72%',
      '10.0 GB free',
      'providers 2/unknown',
      'slots unknown',
      'sockets 7/1024',
      'proxy sockets unknown/512',
      capacity.observed_at,
    ])
      expect(html).toContain(expected);
    expect(JSON.stringify(metadata)).toContain('"max_concurrent_providers":null');
  });

  it.each([undefined, 'invalid', '2026-09-30T10:01:00.000Z', '2026-09-30T10:02:40.000Z'])(
    'renders unknown for missing, invalid, stale or future snapshots (%s)',
    observed_at => {
      const html = renderToStaticMarkup(
        createElement(EmployeeRosterPreview, {
          response: true,
          result: {
            success: true,
            action: 'list',
            employees: [],
            self: {
              name: 'Mike',
              capacity: {
                status: 'available',
                observed_at,
                active_count: 0,
                queued_count: 0,
                paused_count: 0,
                device: {
                  metrics_captured_at: '2026-09-30T10:02:23.942Z',
                  cpu_percent: 0,
                  memory_percent: 0,
                  active_provider_count: 0,
                  sockets_open: 0,
                  disk_percent: 0,
                },
              },
            },
          },
        })
      );
      expect(html).toContain('workload unknown');
      for (const expected of [
        'CPU unknown',
        'memory unknown',
        'disk unknown',
        'providers unknown',
        'sockets unknown',
      ])
        expect(html).toContain(expected);
      expect(html).not.toContain('0 running tasks');
    }
  );

  it('keeps current task counts but hides stale device measurements', () => {
    const html = renderToStaticMarkup(
      createElement(EmployeeRosterPreview, {
        response: true,
        result: {
          success: true,
          action: 'list',
          employees: [],
          self: {
            name: 'Mike',
            capacity: {
              status: 'available',
              observed_at: '2026-09-30T10:02:23.942Z',
              active_count: 0,
              queued_count: 0,
              paused_count: 0,
              device: { metrics_captured_at: '2026-09-30T10:01:00.000Z', cpu_percent: 0 },
            },
          },
        },
      })
    );
    expect(html).toContain('0 running tasks');
    expect(html).toContain('CPU unknown');
  });

  it('expires a mounted snapshot without another roster read', async () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          createElement(EmployeeRosterPreview, {
            response: true,
            result: {
              success: true,
              action: 'list',
              employees: [],
              self: {
                name: 'Mike',
                capacity: {
                  status: 'available',
                  observed_at: '2026-09-30T10:02:24.000Z',
                  active_count: 0,
                  queued_count: 0,
                  paused_count: 0,
                  device: {
                    metrics_captured_at: '2026-09-30T10:02:24.000Z',
                    cpu_percent: 0,
                    memory_percent: 50,
                  },
                },
              },
            },
          })
        )
      );
      expect(host.textContent).toContain('CPU 0%');
      await act(async () => jest.advanceTimersByTime(30_001));
      expect(host.textContent).toContain('CPU unknown');
      expect(host.textContent).toContain('workload unknown');
    } finally {
      await act(async () => root.unmount());
    }
  });
});
