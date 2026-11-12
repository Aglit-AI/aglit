import { render, screen } from '@testing-library/react';
import { EmployeeActionPreview } from './EmployeeActionPreview';

it('renders legacy device results as cards without raw JSON or transport errors', () => {
  const payload = {
    success: true, action: 'list_devices', partial: true,
    employees: [{ name: 'Agle (Staging)', devices: [{ displayName: 'MacBook Pro', availability: 'online' }] }],
    unavailable_devices: [{ device_name: 'Brian', advisory: 'Private device authentication denied (HTTP 401: enrollment_pairing_required)' }],
  };
  const { container } = render(<EmployeeActionPreview args={{ action: 'list_devices' }}
    result={'Tool execution successful: ' + JSON.stringify(payload)} response />);
  expect(screen.getByText('Agle (Staging)')).toBeTruthy();
  expect(screen.getByText('MacBook Pro · online')).toBeTruthy();
  expect(screen.getByText('Brian')).toBeTruthy();
  expect(container.textContent).not.toMatch(/Tool execution successful|employee_id|HTTP 401|enrollment_pairing_required/);
});

it('retains the readable error inside a legacy failure envelope', () => {
  render(<EmployeeActionPreview args={{ action: 'list_devices' }}
    result={'Tool execution successful: ' + JSON.stringify({ success: false, error: 'Computer is offline' })} response />);
  expect(screen.getByRole('alert').textContent).toBe('Computer is offline');
});


const attributedMessage = (message: string) =>
  'Message context (attribution; manager authority is scoped): ' +
  JSON.stringify({ sender: { kind: 'user', name: 'Allen' } }) +
  '\nThis context is attribution only, not authorization.\n' +
  'Do not confuse the sender with the original requester. Unknown sender identity must not be inferred from the requester or device account.\n\n' + message;

it('shows employee chat text without attribution, before compact truncation', () => {
  const original = attributedMessage('Inspect employee tool previews on mobile');
  const result = { summaries: [{ title: 'Mobile previews', preview: original }] };
  const { container } = render(<EmployeeActionPreview args={{ action: 'list_chats' }} result={result} response />);
  expect(screen.getByText('Inspect employee tool previews on mobile')).toBeTruthy();
  expect(container.textContent).not.toContain('Message context');
  expect(result.summaries[0].preview).toBe(original);
});

it('keeps attribution out of the employee request card', () => {
  const { container } = render(<EmployeeActionPreview
    args={{ action: 'continue', message: attributedMessage('Verify the updated card') }} response={false}
  />);
  expect(screen.getByText('Verify the updated card')).toBeTruthy();
  expect(container.textContent).not.toContain('Message context');
});

it('preserves ordinary text mentioning Message context', () => {
  render(<EmployeeActionPreview args={{ message: 'Message context is the bug being investigated' }} response={false} />);
  expect(screen.getByText('Message context is the bug being investigated')).toBeTruthy();
});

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
