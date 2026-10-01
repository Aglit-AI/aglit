import { createElement } from 'react';
import { projectEmployeeRosterPresentation } from '../../../../api/src/services/chat/employee-roster-presentation';
const { renderToStaticMarkup } =
  require('react-dom/server.node') as typeof import('react-dom/server');
import {
  EmployeeRosterPreview,
  readEmployeeRosterEntries,
  readEmployeeWorkloadSummary,
} from './EmployeeRosterPreview';

describe('EmployeeRosterPreview', () => {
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
              device: { cpu_percent: 10.3, memory_percent: 56.7, disk_free_bytes: 92754837504 },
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
    expect(JSON.stringify(metadata)).not.toContain('disk_free_bytes');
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
                active_count: 2,
                queued_count: 0,
                paused_count: 9,
                device: { cpu_percent: 22.6, memory_percent: 56.4 },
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
});
