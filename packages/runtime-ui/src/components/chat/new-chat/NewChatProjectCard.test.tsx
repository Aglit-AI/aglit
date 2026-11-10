import { act, fireEvent, render, screen } from '@testing-library/react';
import { NewChatProjectCard } from './NewChatProjectCard';
jest.mock('../../../generated/tool-client', () => ({ p1_systemTools: { system: async () => ({ success: false }) } }));
jest.mock('./useProjectEmployeeIdentity', () => ({ useProjectEmployeeIdentity: (id: string) => id }));
jest.mock('./ProjectDirectoryPicker', () => ({ ProjectDirectoryPicker: ({ onClose }: { onClose(): void }) =>
  <div role="dialog"><button onClick={onClose}>Close project</button><input aria-label="Directory" /></div> }));
jest.mock('./ProjectSyncDialog', () => ({ ProjectSyncDialog: ({ onClose }: { onClose(): void }) =>
  <div role="dialog"><button onClick={onClose}>Close sync</button></div> }));
it('Project and Sync controls and dialog buttons preserve existing typing focus', async () => {
  render(<><input aria-label="Composer" /><NewChatProjectCard employeeId="employee" value="/project"
    disabled={false} onSelect={() => {}} onOpenChange={() => {}} /></>);
  await act(async () => {});
  const input = screen.getByLabelText('Composer'); input.focus();
  for (const [name, close] of [['Select project folder', 'Close project'], ['Dev Swarm Review', 'Close sync']]) {
    const button = screen.getByRole('button', { name });
    expect(fireEvent.mouseDown(button)).toBe(false);
    fireEvent.click(button);
    expect(document.activeElement).toBe(input);
    expect(fireEvent.mouseDown(screen.getByRole('button', { name: close }))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: close }));
    expect(document.activeElement).toBe(input);
  }
});
it('new project text fields can take focus normally', async () => {
  render(<><input aria-label="Composer" /><NewChatProjectCard employeeId="employee" value="/project"
    disabled={false} onSelect={() => {}} onOpenChange={() => {}} /></>);
  await act(async () => {});
  screen.getByLabelText('Composer').focus();
  fireEvent.click(screen.getByRole('button', { name: 'Select project folder' }));
  expect(fireEvent.mouseDown(screen.getByLabelText('Directory'))).toBe(true);
  screen.getByLabelText('Directory').focus();
  expect(document.activeElement).toBe(screen.getByLabelText('Directory'));
});
