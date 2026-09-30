import { createElement } from 'react';
const { renderToStaticMarkup } =
  require('react-dom/server.node') as typeof import('react-dom/server');
import {
  EmployeeRosterPreview,
  readEmployeeRosterEntries,
  readEmployeeWorkloadSummary,
} from './EmployeeRosterPreview';

describe('EmployeeRosterPreview', () => {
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
    expect(html).toContain('2 active');
    expect(html).toContain('0 queued');
    expect(html).toContain('CPU 23%');
    expect(html).toContain('Memory 56%');
    expect(html).toContain('<details');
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
    expect(html).toContain('Workload unknown');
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
