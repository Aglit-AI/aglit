import { render, screen } from '@testing-library/react';
import { EmployeeActionPreview } from './EmployeeActionPreview';

it('renders Codex history and pagination from a persisted mobile employee tool result', () => {
  render(
    <EmployeeActionPreview
      args={{ action: 'list_chats' }}
      result={{ text: JSON.stringify({
        success: true,
        summaries: [{ title: 'Investigate chat stops', executionStatus: 'running', preview: 'Checking employee tools' }],
        hasMore: true,
      }) }}
      response
    />
  );

  expect(screen.getByText('Investigate chat stops')).toBeTruthy();
  expect(screen.getByText('running · Checking employee tools')).toBeTruthy();
  expect(screen.getByText('More results are available on the next page.')).toBeTruthy();
});

it('renders a desktop employee task result from MCP content', () => {
  render(
    <EmployeeActionPreview
      args={{ action: 'list_tasks' }}
      result={{ content: [{ type: 'text', text: 'Tool execution successful:\n\n' +
        JSON.stringify({ tasks: [{ name: 'Fix mobile preview', status: 'active' }] }) }] }}
      response
    />
  );

  expect(screen.getByText('Fix mobile preview')).toBeTruthy();
  expect(screen.getByText('active')).toBeTruthy();
});

it('renders the employee tool error when the read fails', () => {
  render(
    <EmployeeActionPreview
      args={{ action: 'list_chats' }}
      result={{ error: 'Employee chat history unavailable' }}
      isError
      response
    />
  );

  expect(screen.getByRole('alert').textContent).toBe('Employee chat history unavailable');
});

it('shows the current employee when the roster has no other employees', () => {
  render(
    <EmployeeActionPreview
      args={{ action: 'list' }}
      result={{ _meta: { result: {
        success: true, action: 'list', self: { name: 'Agle (Dev)' }, employees: [], teammates: [],
      } } }}
      response
    />
  );

  expect(screen.getByText('Agle (Dev)')).toBeTruthy();
});
