import { createElement } from 'react';
import { EmployeeActionPreview, readEmployeeActionResult } from './EmployeeActionPreview';
const { renderToStaticMarkup } =
  require('react-dom/server.node') as typeof import('react-dom/server');

const render = (result: unknown, extra = {}) =>
  renderToStaticMarkup(
    createElement(EmployeeActionPreview, {
      args: { action: 'get' },
      response: true,
      result,
      ...extra,
    })
  );

describe('EmployeeActionPreview', () => {
  it('prefers employee run evidence over the manager task projection', () => {
    const html = render(
      { action: 'get', task: { name: 'Route pause', status: 'active' } },
      {
        metadata: {
          employeeTask: {
            employee: {
              result: {
                action: 'get',
                task: {
                  name: 'Route pause',
                  status: 'paused',
                  latestRunExecution: { state: 'paused', reason: 'Dependency pause' },
                },
              },
            },
          },
        },
      }
    );
    expect(html).toContain('Dependency pause');
    expect(html).toContain('paused');
    expect(html).not.toContain('active');
  });
  it('uses the backend employee identity and audited approval display name', () => {
    expect(
      render({
        action: 'computer_load',
        employee: { name: 'Mike' },
        capacity: {
          status: 'available',
          active_count: 2,
          queued_count: 1,
          device: { cpu_percent: 25, memory_percent: 60 },
        },
      })
    ).toContain('Mike');
    const html = render({
      action: 'list_pending_approvals',
      approvals: [
        {
          display_name: 'Browser',
          tool_name: 'private-tool-routing-id',
          reason: 'Read website',
        },
      ],
    });
    expect(html).toContain('Browser');
    expect(html).toContain('Read website');
    expect(html).not.toContain('private-tool-routing-id');
  });
  it('renders a task read from the scoped employee result rather than routing fields', () => {
    const html = render({
      _meta: {
        employeeTask: {
          employee: {
            result: {
              action: 'get',
              success: true,
              task: {
                ticketId: 'AGLI-42',
                name: 'Route pause',
                status: 'paused',
                latestRunExecution: {
                  state: 'paused',
                  reason: 'Waiting for dependency',
                },
              },
            },
          },
          manager: { deviceId: 'private-device', taskId: 'private-task' },
        },
      },
    });
    expect(html).toContain('AGLI-42: Route pause');
    expect(html).toContain('Waiting for dependency');
    expect(html).not.toContain('private-device');
    expect(html).not.toContain('private-task');
  });
  it('decodes saved JSON and MCP text results and preserves bounded list semantics', () => {
    const result = {
      success: true,
      action: 'list_tasks',
      partial: true,
      has_more: true,
      tasks: [
        {
          ticket_id: 'AGLI-43',
          name: 'Fix previews',
          employee_name: 'Miki',
          status: 'active',
          run_state: 'unavailable',
          run_reason: 'Owner offline',
        },
      ],
    };
    const html = render({
      content: [{ type: 'text', text: JSON.stringify(result) }],
    });
    expect(html).toContain('AGLI-43: Fix previews');
    expect(html).toContain('Miki · active · unavailable · Owner offline');
    expect(html).toContain('Partial results');
    expect(html).toContain('More results');
    expect(readEmployeeActionResult(JSON.stringify({ structuredContent: result }))).toEqual(result);
  });
  it('shows real run states, empty approvals and errors', () => {
    expect(
      render({
        action: 'get_run',
        run: { state: 'waiting', waitReason: 'Capacity' },
      })
    ).toContain('Capacity');
    expect(
      render({
        action: 'list_pending_approvals',
        success: true,
        approvals: [],
      })
    ).toContain('No pending approvals');
    const error = render({
      success: false,
      action: 'get',
      error: 'Access denied',
    });
    expect(error).toContain('role="alert"');
    expect(error).toContain('Access denied');
    expect(error).not.toContain('operation completed');
  });
  it('keeps unavailable measurements unknown instead of reporting idle', () => {
    const html = render({
      action: 'computer_load',
      employees: [
        {
          name: 'Eglit',
          capacity: {
            status: 'unavailable',
            active_count: 0,
            device: { cpu_percent: 0, memory_percent: 0 },
          },
        },
      ],
    });
    expect(html).toContain('unknown running');
    expect(html).toContain('CPU unknown');
    expect(html).not.toContain('CPU 0%');
  });
  it('renders useful request scope without identifiers or duplicated reason labels', () => {
    const html = render(undefined, {
      response: false,
      args: {
        action: 'get',
        employee_id: 'private-id',
        task_id: 'private-task',
        x_aglit_ai_tool_reason: 'Reading route pause',
      },
    });
    expect(html).toContain('Read employee task details');
    expect(html).not.toContain('private-id');
    expect(html).not.toContain('Reading route pause');
  });
});
